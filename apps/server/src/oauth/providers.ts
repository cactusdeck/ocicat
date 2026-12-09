import { createHash, randomBytes } from "node:crypto";
import type { Config, OAuthConfig } from "../config";

export type ProviderName = "google" | "github";

export function isProviderName(value: string): value is ProviderName {
	return value === "google" || value === "github";
}

/** What a provider vouches for about the person who just signed in. */
export type ProviderIdentity = {
	providerUserId: string;
	email: string;
	emailVerified: boolean;
	name: string;
	avatarUrl?: string;
};

/** One configured provider. Tests inject fakes; no network outside the real ones. */
export interface ProviderClient {
	createAuthorizationUrl(state: string, codeVerifier: string): URL;
	exchange(code: string, codeVerifier: string): Promise<ProviderIdentity>;
}

export type Providers = Partial<Record<ProviderName, ProviderClient>>;

/** Any failure talking to a provider. Carries no response body, token or secret. */
export class ProviderError extends Error {
	constructor(
		message: string,
		readonly status?: number,
	) {
		super(message);
		this.name = "ProviderError";
	}
}

export const generateState = (): string =>
	randomBytes(32).toString("base64url");
export const generateCodeVerifier = (): string =>
	randomBytes(32).toString("base64url");
/** PKCE S256: base64url(sha256(verifier)). */
export const codeChallenge = (verifier: string): string =>
	createHash("sha256").update(verifier).digest("base64url");

/** The URL an admin registers with Google and GitHub for `provider`. */
export function redirectUri(publicUrl: string, provider: ProviderName): string {
	return `${publicUrl}/api/v1/auth/oauth/${provider}/callback`;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined =>
	typeof v === "string" && v !== "" ? v : undefined;

/**
 * Identity from Google's OIDC userinfo response (documented fields: sub,
 * email, email_verified, name, picture). Only a boolean `true` counts as verified.
 */
export function identityFromGoogleUserinfo(info: unknown): ProviderIdentity {
	if (!isRecord(info)) throw new ProviderError("google: unreadable userinfo");
	const sub = str(info.sub);
	const email = str(info.email);
	if (!sub || !email)
		throw new ProviderError("google: userinfo without sub or email");
	const picture = str(info.picture);
	return {
		providerUserId: sub,
		email,
		emailVerified: info.email_verified === true,
		name: str(info.name) ?? email,
		...(picture ? { avatarUrl: picture } : {}),
	};
}

/**
 * Identity from GitHub's `GET /user` and `GET /user/emails` responses. The
 * profile's own `email` is ignored (public and unverified); the primary entry
 * of `/user/emails` decides and its `verified` flag is passed on.
 */
export function identityFromGitHub(
	user: unknown,
	emails: unknown,
): ProviderIdentity {
	if (!isRecord(user) || typeof user.id !== "number")
		throw new ProviderError("github: unreadable user");
	if (!Array.isArray(emails))
		throw new ProviderError("github: unreadable emails");
	const primary = emails.find(
		(e): e is Record<string, unknown> =>
			isRecord(e) && e.primary === true && typeof e.email === "string",
	);
	if (!primary) throw new ProviderError("github: no primary email");
	const email = primary.email as string;
	const avatar = str(user.avatar_url);
	return {
		providerUserId: String(user.id),
		email,
		emailVerified: primary.verified === true,
		name: str(user.name) ?? str(user.login) ?? email,
		...(avatar ? { avatarUrl: avatar } : {}),
	};
}

const TIMEOUT_MS = 10_000;

/** One HTTP call: 10 s timeout, 2xx and JSON required; errors carry no body. */
async function requestJson(
	fetchFn: typeof fetch,
	url: string,
	init: RequestInit,
): Promise<unknown> {
	let res: Response;
	try {
		res = await fetchFn(url, {
			...init,
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
	} catch (err) {
		throw new ProviderError(
			`request failed (${err instanceof Error ? err.name : "error"})`,
		);
	}
	if (!res.ok) {
		await res.body?.cancel().catch(() => {});
		throw new ProviderError(`unexpected status ${res.status}`, res.status);
	}
	try {
		return await res.json();
	} catch {
		throw new ProviderError("malformed response", res.status);
	}
}

const formPost = (
	fields: Record<string, string>,
	accept?: string,
): RequestInit => ({
	method: "POST",
	headers: {
		"Content-Type": "application/x-www-form-urlencoded",
		...(accept ? { Accept: accept } : {}),
	},
	body: new URLSearchParams(fields).toString(),
});

function accessTokenOf(body: unknown): string {
	const token = isRecord(body) ? str(body.access_token) : undefined;
	if (!token) throw new ProviderError("no access token in the response");
	return token;
}

export function createGoogleClient(
	{ clientId, clientSecret }: OAuthConfig,
	uri: string,
	fetchFn: typeof fetch = fetch,
): ProviderClient {
	return {
		createAuthorizationUrl(state, verifier) {
			const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
			url.searchParams.set("response_type", "code");
			url.searchParams.set("client_id", clientId);
			url.searchParams.set("redirect_uri", uri);
			url.searchParams.set("scope", "openid email profile");
			url.searchParams.set("state", state);
			url.searchParams.set("code_challenge", codeChallenge(verifier));
			url.searchParams.set("code_challenge_method", "S256");
			return url;
		},
		async exchange(code, verifier) {
			const token = accessTokenOf(
				await requestJson(
					fetchFn,
					"https://oauth2.googleapis.com/token",
					formPost({
						grant_type: "authorization_code",
						code,
						code_verifier: verifier,
						client_id: clientId,
						client_secret: clientSecret,
						redirect_uri: uri,
					}),
				),
			);
			return identityFromGoogleUserinfo(
				await requestJson(
					fetchFn,
					"https://openidconnect.googleapis.com/v1/userinfo",
					{ headers: { Authorization: `Bearer ${token}` } },
				),
			);
		},
	};
}

export function createGitHubClient(
	{ clientId, clientSecret }: OAuthConfig,
	uri: string,
	fetchFn: typeof fetch = fetch,
): ProviderClient {
	const api = (path: string, token: string) =>
		requestJson(fetchFn, `https://api.github.com${path}`, {
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/vnd.github+json",
				"User-Agent": "Ocicat",
			},
		});
	return {
		// GitHub sign-in here uses state only; the PKCE verifier is unused.
		createAuthorizationUrl(state) {
			const url = new URL("https://github.com/login/oauth/authorize");
			url.searchParams.set("client_id", clientId);
			url.searchParams.set("redirect_uri", uri);
			url.searchParams.set("scope", "read:user user:email");
			url.searchParams.set("state", state);
			return url;
		},
		async exchange(code) {
			const token = accessTokenOf(
				await requestJson(
					fetchFn,
					"https://github.com/login/oauth/access_token",
					formPost(
						{
							client_id: clientId,
							client_secret: clientSecret,
							code,
							redirect_uri: uri,
						},
						"application/json",
					),
				),
			);
			const [user, emails] = await Promise.all([
				api("/user", token),
				api("/user/emails", token),
			]);
			return identityFromGitHub(user, emails);
		},
	};
}

/** Providers whose keys are configured, plus test overrides. */
export function createProviders(
	config: Config,
	overrides: Providers = {},
): Providers {
	const out: Providers = {};
	if (config.google)
		out.google = createGoogleClient(
			config.google,
			redirectUri(config.publicUrl, "google"),
		);
	if (config.github)
		out.github = createGitHubClient(
			config.github,
			redirectUri(config.publicUrl, "github"),
		);
	return { ...out, ...overrides };
}
