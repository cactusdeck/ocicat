import {
	appNameOf,
	checkClientRedirect,
	createAuthorizeRequest,
	decideAuthorization,
	escapeHtml,
	exchangeAuthorizationCode,
	OAuthError,
	readAuthorizeRequest,
	refreshAccessToken,
	registerClient,
	revokeOAuthToken,
} from "@ocicat/core";
import { OcicatError, type Text, TokenRequest } from "@ocicat/shared";
import type { Context } from "hono";
import { Hono } from "hono";
import { cors } from "hono/cors";
import type { RouteDeps } from "../app";
import { readBytes, readJson } from "../body";
import { clientIp } from "../clientIp";
import { languageOf } from "../errors";
import { networkOf } from "../limits";
import { type AppEnv, requireActor, sessionMiddleware } from "../session";
import { resourceUrl } from "../wellKnown";

const FORM_BODY_MAX = 16 * 1024;
const PKCE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const STATE_MAX = 2000;

const COULD_NOT_CONNECT: Text = {
	es: "No se pudo conectar",
	en: "Could not connect",
};

/**
 * Server-rendered, nothing reflected: shown when we cannot trust the
 * redirect_uri. A person reaches it by navigation, so it is in the browser's
 * language (`Accept-Language`), English without one.
 */
function errorPage(c: Context, message: Text, app: string): Response {
	const lang = languageOf(c);
	c.header("Cache-Control", "no-store");
	c.header(
		"Content-Security-Policy",
		"default-src 'none'; style-src 'unsafe-inline'",
	);
	return c.html(
		`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(app)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#1c1b19}h1{font-size:1.25rem}</style></head><body><h1>${escapeHtml(COULD_NOT_CONNECT[lang])}</h1><p>${escapeHtml(message[lang])}</p></body></html>`,
		400,
	);
}

function redirectError(
	c: Context,
	redirectUri: string,
	error: string,
	description: string,
	state: string | undefined,
): Response {
	const parts = [
		`error=${error}`,
		`error_description=${encodeURIComponent(description)}`,
		...(state !== undefined ? [`state=${encodeURIComponent(state)}`] : []),
	];
	c.header("Cache-Control", "no-store");
	return c.redirect(
		`${redirectUri}${redirectUri.includes("?") ? "&" : "?"}${parts.join("&")}`,
		302,
	);
}

/** Form or JSON body of the token and revocation endpoints. */
async function readParams(c: Context): Promise<Record<string, unknown>> {
	const type = (c.req.header("content-type") ?? "")
		.split(";")[0]
		?.trim()
		.toLowerCase();
	if (
		type !== "application/x-www-form-urlencoded" &&
		type !== "application/json"
	)
		throw new OAuthError(
			"invalid_request",
			"Use application/x-www-form-urlencoded",
		);
	const bytes = await readBytes(c, FORM_BODY_MAX);
	const text = new TextDecoder().decode(bytes);
	if (type === "application/json") {
		try {
			const v: unknown = text.trim() === "" ? {} : JSON.parse(text);
			if (typeof v === "object" && v !== null && !Array.isArray(v))
				return v as Record<string, unknown>;
		} catch {
			// falls through
		}
		throw new OAuthError("invalid_request", "The body is not valid JSON");
	}
	const out: Record<string, unknown> = {};
	for (const [k, v] of new URLSearchParams(text)) {
		if (k in out)
			throw new OAuthError("invalid_request", `Repeated parameter: ${k}`);
		out[k] = v;
	}
	return out;
}

/**
 * Renders an `OAuthError` as RFC 6749 JSON; token responses are never cached.
 * `error_description` is for the client's developer (RFC 6749): English only.
 */
async function oauthResponse(
	c: Context,
	run: () => Promise<Response>,
): Promise<Response> {
	c.header("Cache-Control", "no-store");
	c.header("Pragma", "no-cache");
	try {
		return await run();
	} catch (e) {
		if (!(e instanceof OAuthError)) throw e;
		return c.json(
			{ error: e.code, error_description: e.message },
			e.status as 400 | 401 | 503,
		);
	}
}

const publicCors = () =>
	cors({
		origin: "*",
		allowMethods: ["POST", "OPTIONS"],
		allowHeaders: ["Content-Type", "Authorization", "MCP-Protocol-Version"],
		maxAge: 600,
	});

/**
 * The OAuth 2.1 endpoints, outside `/api/*` (no session, no Origin check) except
 * `authorize`, which reads the cookie session itself. `token`, `register` and
 * `revoke` answer any origin (web clients call them from the browser) and never
 * read cookies.
 */
export function oauth2Routes(deps: RouteDeps): Hono<AppEnv> {
	const { ctx, config, limits } = deps;
	const routes = new Hono<AppEnv>();

	for (const path of ["/oauth/register", "/oauth/token", "/oauth/revoke"])
		routes.use(path, publicCors());

	routes.post("/oauth/register", (c) =>
		oauthResponse(c, async () => {
			const ip = clientIp(c, config.trustProxy);
			// The network first: a network already refused leaves no key per address.
			// A registration the address limit refuses gives the network its count back.
			const network = networkOf(ip);
			limits.registerNetwork.hit(network);
			try {
				limits.register.hit(ip);
			} catch (e) {
				limits.registerNetwork.forgive(network);
				throw e;
			}
			let body: unknown;
			try {
				body = await readJson(c);
			} catch (e) {
				if (e instanceof OcicatError)
					throw new OAuthError(
						"invalid_client_metadata",
						"The body must be JSON",
					);
				throw e;
			}
			return c.json(await registerClient(ctx, body), 201);
		}),
	);

	routes.post("/oauth/token", (c) =>
		oauthResponse(c, async () => {
			const raw = await readParams(c);
			const grant = raw.grant_type;
			if (grant === undefined)
				throw new OAuthError("invalid_request", "grant_type is missing");
			if (grant !== "authorization_code" && grant !== "refresh_token")
				throw new OAuthError(
					"unsupported_grant_type",
					"Only authorization_code and refresh_token",
				);
			const parsed = TokenRequest.safeParse(raw);
			if (!parsed.success) {
				const field = String(parsed.error.issues[0]?.path[0] ?? "");
				throw new OAuthError(
					field === "code_verifier" ? "invalid_grant" : "invalid_request",
					`Invalid or missing parameter: ${field}`,
				);
			}
			const req = parsed.data;
			if (
				req.resource !== undefined &&
				req.resource !== resourceUrl(config.publicUrl)
			)
				throw new OAuthError(
					"invalid_target",
					"resource is not this server's MCP URL",
				);
			if (req.grant_type === "refresh_token")
				return c.json(await refreshAccessToken(ctx, req));
			return c.json(await exchangeAuthorizationCode(ctx, req));
		}),
	);

	routes.post("/oauth/revoke", (c) =>
		oauthResponse(c, async () => {
			const raw = await readParams(c);
			if (typeof raw.token !== "string" || raw.token === "")
				throw new OAuthError("invalid_request", "token is missing");
			await revokeOAuthToken(ctx, raw.token);
			return c.body(null, 200);
		}),
	);

	routes.use("/oauth/authorize", sessionMiddleware(deps));
	routes.get("/oauth/authorize", async (c) => {
		const q = c.req.query();
		const clientId = q.client_id ?? "";
		const redirectUri = q.redirect_uri ?? "";
		// Until the client and its redirect are known-good, errors are ours to show.
		const client =
			clientId && redirectUri
				? await checkClientRedirect(ctx, clientId, redirectUri)
				: null;
		if (!client)
			return errorPage(
				c,
				{
					es: "La aplicación que te trajo aquí no está registrada o su dirección de regreso no es válida. Vuelve a ella e inténtalo de nuevo.",
					en: "The app that brought you here is not registered or its return address is not valid. Go back to it and try again.",
				},
				appNameOf(ctx),
			);
		const state = q.state;
		const fail = (error: string, description: string) =>
			redirectError(c, redirectUri, error, description, state);
		if (state !== undefined && state.length > STATE_MAX)
			return fail("invalid_request", "state is too long");
		if (q.response_type !== "code")
			return fail("unsupported_response_type", "Only response_type=code");
		if (q.code_challenge_method !== "S256")
			return fail("invalid_request", "PKCE with S256 is required");
		if (!q.code_challenge || !PKCE_CHALLENGE.test(q.code_challenge))
			return fail("invalid_request", "code_challenge is not valid");
		if (
			q.resource !== undefined &&
			q.resource !== resourceUrl(config.publicUrl)
		)
			return fail("invalid_target", "resource is not this server's MCP URL");
		if (q.scope !== undefined && q.scope.length > 200)
			return fail("invalid_scope", "scope is too long");

		c.header("Cache-Control", "no-store");
		const actor = c.var.actor;
		if (actor?.kind !== "user" || !actor.sessionId) {
			// Rebuilt from the validated values, so the whole thing is percent-encoded.
			const back = new URLSearchParams();
			for (const key of [
				"response_type",
				"client_id",
				"redirect_uri",
				"code_challenge",
				"code_challenge_method",
				"scope",
				"state",
				"resource",
			])
				if (q[key] !== undefined) back.set(key, q[key]);
			const next = `/oauth/authorize?${back.toString()}`;
			return c.redirect(`/login?next=${encodeURIComponent(next)}`, 302);
		}
		const requestId = await createAuthorizeRequest(ctx, actor, {
			clientId: client.id,
			redirectUri,
			codeChallenge: q.code_challenge,
			scope: q.scope,
			state,
		});
		return c.redirect(
			`/oauth/consent?request_id=${encodeURIComponent(requestId)}`,
			302,
		);
	});

	return routes;
}

/**
 * What the consent screen of the web app needs. These live under `/api/v1`, so
 * they get the cookie session and the Origin check (the CSRF defence); a Bearer
 * token never reaches them (not in the token allow-list).
 */
export function consentRoutes({ ctx }: RouteDeps): Hono<AppEnv> {
	const routes = new Hono<AppEnv>();

	routes.get("/oauth2/consent", async (c) =>
		c.json(
			await readAuthorizeRequest(
				ctx,
				requireActor(c.var.actor),
				c.req.query("request_id") ?? "",
			),
		),
	);

	routes.post("/oauth2/consent/decision", async (c) =>
		c.json(
			await decideAuthorization(
				ctx,
				requireActor(c.var.actor),
				await readJson(c),
			),
		),
	);

	return routes;
}
