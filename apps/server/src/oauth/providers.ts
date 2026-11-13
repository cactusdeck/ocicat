import {
	decodeIdToken,
	GitHub,
	Google,
	generateCodeVerifier,
	generateState,
} from "arctic";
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

export { generateCodeVerifier, generateState };

/** The URL an admin registers with Google and GitHub for `provider`. */
export function redirectUri(publicUrl: string, provider: ProviderName): string {
	return `${publicUrl}/api/v1/auth/oauth/${provider}/callback`;
}

const GOOGLE_ISSUERS = new Set([
	"https://accounts.google.com",
	"accounts.google.com",
]);

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined =>
	typeof v === "string" && v !== "" ? v : undefined;

/**
 * Identity from the claims of the ID token Google returns from its token
 * endpoint (documented claims: iss, aud, sub, email, email_verified, name,
 * picture). The token arrives over TLS from Google itself, so its signature is
 * not re-verified (OIDC Core 3.1.3.7), but issuer and audience are checked.
 */
export function identityFromGoogleClaims(
	claims: unknown,
	clientId: string,
): ProviderIdentity {
	if (!isRecord(claims)) throw new Error("google: unreadable ID token");
	const aud = claims.aud;
	const audOk = Array.isArray(aud) ? aud.includes(clientId) : aud === clientId;
	if (!audOk) throw new Error("google: ID token for another client");
	if (typeof claims.iss !== "string" || !GOOGLE_ISSUERS.has(claims.iss))
		throw new Error("google: unexpected issuer");
	const sub = str(claims.sub);
	const email = str(claims.email);
	if (!sub || !email) throw new Error("google: ID token without sub or email");
	const picture = str(claims.picture);
	return {
		providerUserId: sub,
		email,
		// Google documents a boolean; the string form has been seen in the wild.
		emailVerified:
			claims.email_verified === true || claims.email_verified === "true",
		name: str(claims.name) ?? email,
		...(picture ? { avatarUrl: picture } : {}),
	};
}

/**
 * Identity from GitHub's `GET /user` and `GET /user/emails` responses. The
 * profile's own `email` is ignored (it is public and unverified); the primary
 * entry of `/user/emails` decides, and its `verified` flag is passed on.
 */
export function identityFromGitHub(
	user: unknown,
	emails: unknown,
): ProviderIdentity {
	if (!isRecord(user) || typeof user.id !== "number")
		throw new Error("github: unreadable user");
	if (!Array.isArray(emails)) throw new Error("github: unreadable emails");
	const primary = emails.find(
		(e): e is Record<string, unknown> =>
			isRecord(e) && e.primary === true && typeof e.email === "string",
	);
	if (!primary) throw new Error("github: no primary email");
	const avatar = str(user.avatar_url);
	return {
		providerUserId: String(user.id),
		email: primary.email as string,
		emailVerified: primary.verified === true,
		name: str(user.name) ?? str(user.login) ?? (primary.email as string),
		...(avatar ? { avatarUrl: avatar } : {}),
	};
}

const TIMEOUT_MS = 10_000;

export function createGoogleClient(
	{ clientId, clientSecret }: OAuthConfig,
	uri: string,
): ProviderClient {
	const google = new Google(clientId, clientSecret, uri);
	return {
		createAuthorizationUrl: (state, verifier) =>
			google.createAuthorizationURL(state, verifier, [
				"openid",
				"email",
				"profile",
			]),
		async exchange(code, verifier) {
			const tokens = await google.validateAuthorizationCode(code, verifier);
			return identityFromGoogleClaims(
				decodeIdToken(tokens.idToken()),
				clientId,
			);
		},
	};
}

async function githubJson(path: string, accessToken: string): Promise<unknown> {
	const res = await fetch(`https://api.github.com${path}`, {
		headers: {
			Authorization: `Bearer ${accessToken}`,
			Accept: "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
			"User-Agent": "Pulso",
		},
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!res.ok) throw new Error(`github: ${path} answered ${res.status}`);
	return res.json();
}

export function createGitHubClient(
	{ clientId, clientSecret }: OAuthConfig,
	uri: string,
): ProviderClient {
	const github = new GitHub(clientId, clientSecret, uri);
	return {
		// arctic's GitHub client has no PKCE: the verifier is carried but unused.
		createAuthorizationUrl: (state) =>
			github.createAuthorizationURL(state, ["read:user", "user:email"]),
		async exchange(code) {
			const tokens = await github.validateAuthorizationCode(code);
			const token = tokens.accessToken();
			const [user, emails] = await Promise.all([
				githubJson("/user", token),
				githubJson("/user/emails", token),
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
