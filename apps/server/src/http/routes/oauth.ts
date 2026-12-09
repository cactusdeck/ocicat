import { timingSafeEqual } from "node:crypto";
import { loginWithProvider, logout } from "@cactusdeck/pulso-core";
import { Locale, PulsoError } from "@cactusdeck/pulso-shared";
import type { Context } from "hono";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import {
	generateCodeVerifier,
	generateState,
	isProviderName,
	type ProviderClient,
	ProviderError,
	type ProviderName,
} from "../../oauth/providers";
import type { RouteDeps } from "../app";
import { clientIp } from "../clientIp";
import { type AppEnv, setSessionCookie } from "../session";

/**
 * The state cookie over plain http (`PULSO_PUBLIC_URL` on localhost, for
 * development), only sent to the OAuth routes.
 */
export const PLAIN_OAUTH_COOKIE = "ocicat_oauth";
/**
 * The state cookie over https. A `__Host-` cookie must be Secure, have
 * `Path=/` and no `Domain`, so a sibling subdomain cannot plant one for this
 * host: no other browser's flow can be finished in this one (review I1).
 */
export const HOST_OAUTH_COOKIE = "__Host-ocicat_oauth";
/** Every name the state cookie may have: neither ever reaches a module. */
export const OAUTH_COOKIE_NAMES = [
	HOST_OAUTH_COOKIE,
	PLAIN_OAUTH_COOKIE,
] as const;
const OAUTH_PATH = "/api/v1/auth/oauth";

/**
 * The state cookie's name and path, from the installation's configured public
 * URL only, never from what a request says. On https a plain `ocicat_oauth`
 * is nobody's flow.
 */
export function oauthCookie(publicUrl: string): {
	name: string;
	path: string;
	secure: boolean;
} {
	return publicUrl.startsWith("https://")
		? { name: HOST_OAUTH_COOKIE, path: "/", secure: true }
		: { name: PLAIN_OAUTH_COOKIE, path: OAUTH_PATH, secure: false };
}

const OAUTH_MAX_AGE_SECONDS = 600;
const NEXT_MAX = 2000;
const INVITE_RE = /^[A-Za-z0-9_-]{1,200}$/;

type LoginError = "forbidden" | "expired" | "conflict" | "unavailable";

/** The state cookie: plain JSON; integrity comes from comparing `state`. */
type OAuthCookie = {
	provider: ProviderName;
	state: string;
	verifier: string;
	invite?: string;
	/** The language of the screen that started the flow, for a new account. */
	locale?: Locale;
	next: string;
};

/**
 * Only an in-app path survives: one leading `/`, never `//` or `/\`, no
 * control characters or backslashes, no `scheme://`. Anything else is `/`.
 */
export function sanitizeNext(raw: string | undefined): string {
	if (
		!raw ||
		raw.length > NEXT_MAX ||
		!raw.startsWith("/") ||
		raw.startsWith("//") ||
		raw.includes("\\") ||
		raw.includes("://") ||
		// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting them is the point
		/[\u0000-\u001f\u007f]/.test(raw)
	)
		return "/";
	return raw;
}

function parseCookie(raw: string | undefined): OAuthCookie | null {
	if (!raw) return null;
	let v: unknown;
	try {
		v = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof v !== "object" || v === null) return null;
	const o = v as Record<string, unknown>;
	if (
		!isProviderName(String(o.provider)) ||
		typeof o.state !== "string" ||
		o.state === "" ||
		typeof o.verifier !== "string" ||
		typeof o.next !== "string" ||
		(o.invite !== undefined &&
			(typeof o.invite !== "string" || !INVITE_RE.test(o.invite)))
	)
		return null;
	const locale = Locale.safeParse(o.locale);
	return {
		provider: o.provider as ProviderName,
		state: o.state,
		verifier: o.verifier,
		next: sanitizeNext(o.next),
		...(typeof o.invite === "string" ? { invite: o.invite } : {}),
		...(locale.success ? { locale: locale.data } : {}),
	};
}

/** Constant-time equality of two strings of any length. */
async function safeEqual(a: string, b: string): Promise<boolean> {
	const [ha, hb] = await Promise.all(
		[a, b].map(async (s) =>
			Buffer.from(
				await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
			),
		),
	);
	return ha !== undefined && hb !== undefined && timingSafeEqual(ha, hb);
}

function errorCode(err: unknown): LoginError {
	if (err instanceof PulsoError) {
		if (err.code === "forbidden") return "forbidden";
		if (err.code === "expired") return "expired";
		if (err.code === "conflict") return "conflict";
	}
	return "unavailable";
}

export function oauthRoutes({
	ctx,
	config,
	limits,
	providers,
}: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();
	const cookie = oauthCookie(config.publicUrl);
	const cookieOptions = {
		path: cookie.path,
		httpOnly: true,
		sameSite: "Lax",
		secure: cookie.secure,
	} as const;

	function provider(c: Context): {
		name: ProviderName;
		client: ProviderClient;
	} {
		const name = c.req.param("provider") ?? "";
		const client = isProviderName(name) ? providers[name] : undefined;
		if (!isProviderName(name) || !client)
			throw new PulsoError("not_found", {
				es: "Ese proveedor no está configurado",
				en: "That provider is not configured",
			});
		return { name, client };
	}

	const clearState = (c: Context) =>
		deleteCookie(c, cookie.name, cookieOptions);
	const fail = (c: Context, code: LoginError) =>
		c.redirect(`${config.publicUrl}/login?error=${code}`, 302);

	routes.get("/auth/oauth/:provider/start", (c) => {
		const { name, client } = provider(c);
		limits.oauth.hit(clientIp(c, config.trustProxy));
		const state = generateState();
		const verifier = generateCodeVerifier();
		const invite = c.req.query("invite");
		const locale = Locale.safeParse(c.req.query("locale"));
		const value: OAuthCookie = {
			provider: name,
			state,
			verifier,
			next: sanitizeNext(c.req.query("next")),
			...(invite && INVITE_RE.test(invite) ? { invite } : {}),
			...(locale.success ? { locale: locale.data } : {}),
		};
		setCookie(c, cookie.name, JSON.stringify(value), {
			...cookieOptions,
			maxAge: OAUTH_MAX_AGE_SECONDS,
		});
		return c.redirect(
			client.createAuthorizationUrl(state, verifier).toString(),
			302,
		);
	});

	routes.get("/auth/oauth/:provider/callback", async (c) => {
		const { name, client } = provider(c);
		// Single use: the cookie is gone whatever happens next.
		const stored = parseCookie(getCookie(c, cookie.name));
		clearState(c);
		try {
			limits.oauth.hit(clientIp(c, config.trustProxy));
		} catch {
			return fail(c, "unavailable");
		}
		if (!stored || stored.provider !== name) return fail(c, "expired");
		const state = c.req.query("state") ?? "";
		// A state that does not match is a stale or forged attempt, not a verdict on the person.
		if (!(await safeEqual(stored.state, state))) return fail(c, "expired");

		const code = c.req.query("code");
		if (c.req.query("error") !== undefined || !code)
			return fail(c, "unavailable");

		let identity: Awaited<ReturnType<ProviderClient["exchange"]>>;
		try {
			identity = await client.exchange(code, stored.verifier);
		} catch (err) {
			// Class and status only: provider bodies can carry codes and secrets.
			console.error(
				`[pulso] ${name} sign-in: code exchange failed (${err instanceof Error ? err.name : "error"}${err instanceof ProviderError && err.status ? ` ${err.status}` : ""})`,
			);
			return fail(c, "unavailable");
		}

		try {
			const { sessionToken, invitation } = await loginWithProvider(
				ctx,
				{
					provider: name,
					providerUserId: identity.providerUserId,
					email: identity.email,
					emailVerified: identity.emailVerified,
					name: identity.name,
					...(identity.avatarUrl ? { avatarUrl: identity.avatarUrl } : {}),
					...(stored.invite ? { inviteToken: stored.invite } : {}),
					...(stored.locale ? { locale: stored.locale } : {}),
				},
				{ userAgent: c.req.header("user-agent") ?? "" },
			);
			// The cookie is about to be replaced: the session it pointed at must not outlive it.
			if (c.var.actor) await logout(ctx, c.var.actor);
			setSessionCookie(c, config, sessionToken);
			// A pending invitation that could not be used: the invite page explains why.
			if (stored.invite && invitation === "not_applied")
				return c.redirect(
					`${config.publicUrl}/invite/${encodeURIComponent(stored.invite)}`,
					302,
				);
			return c.redirect(`${config.publicUrl}${stored.next}`, 302);
		} catch (err) {
			const code = errorCode(err);
			if (code === "unavailable")
				console.error(
					`[pulso] ${name} sign-in failed unexpectedly (${err instanceof Error ? err.name : "error"})`,
				);
			return fail(c, code);
		}
	});

	return routes;
}
