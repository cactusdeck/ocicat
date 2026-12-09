import { z } from "zod";

export const REDIRECT_URIS_MAX = 5;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);

/** Space, C0 controls (0x00-0x20) and DEL. */
function hasControlOrSpace(s: string): boolean {
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		if (c <= 0x20 || c === 0x7f) return true;
	}
	return false;
}

/**
 * https anywhere, or http on a loopback host with any port (native clients).
 * No fragments, no credentials, no wildcards.
 */
export function isValidRedirectUri(s: string): boolean {
	// Control characters, spaces, `#` and `*` are never valid.
	if (hasControlOrSpace(s) || /[*#]/.test(s)) return false;
	// shared has no DOM or Node types, so no `URL`: split the authority by hand.
	const m = /^(https?):\/\/([^/?@]+)([/?].*)?$/i.exec(s);
	if (!m?.[1] || !m[2]) return false;
	const hostPort =
		/^(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9.-]*[a-z0-9])?)(:(\d{1,5}))?$/i.exec(
			m[2],
		);
	if (!hostPort?.[1]) return false;
	if (hostPort[4] !== undefined && Number(hostPort[4]) > 65_535) return false;
	if (m[1].toLowerCase() === "https") return true;
	return LOOPBACK_HOSTS.has(hostPort[1].toLowerCase());
}

/**
 * Webhook target: http or https, any host, no userinfo, no fragment, no
 * whitespace or control characters. Whether the host is on a private network
 * is decided by the server, not here.
 */
export function isValidWebhookUrl(s: string): boolean {
	if (s.length > 2000 || hasControlOrSpace(s) || s.includes("#")) return false;
	const m = /^https?:\/\/([^/?@]+)([/?].*)?$/i.exec(s);
	if (!m?.[1]) return false;
	const hostPort =
		/^(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9._-]*[a-z0-9])?)(:(\d{1,5}))?$/i.exec(
			m[1],
		);
	if (!hostPort) return false;
	return hostPort[4] === undefined || Number(hostPort[4]) <= 65_535;
}

export const RedirectUri = z.string().max(2000).refine(isValidRedirectUri, {
	message:
		"Use https, or http on 127.0.0.1, [::1] or localhost; no fragment or wildcard",
});

/** RFC 7591 dynamic client registration (public clients only). */
export const ClientRegistrationInput = z.object({
	client_name: z.string().trim().min(1).max(100),
	redirect_uris: z.array(RedirectUri).min(1).max(REDIRECT_URIS_MAX),
	grant_types: z
		.array(z.enum(["authorization_code", "refresh_token"]))
		.max(2)
		.optional(),
	response_types: z.array(z.literal("code")).max(1).optional(),
	token_endpoint_auth_method: z.literal("none").optional(),
	scope: z.string().max(200).optional(),
});
export type ClientRegistrationInput = z.infer<typeof ClientRegistrationInput>;

export const ClientRegistrationResponse = z.object({
	client_id: z.string(),
	client_name: z.string(),
	redirect_uris: z.array(z.string()),
	grant_types: z.array(z.string()),
	response_types: z.array(z.string()),
	token_endpoint_auth_method: z.literal("none"),
	client_id_issued_at: z.number(),
});
export type ClientRegistrationResponse = z.infer<
	typeof ClientRegistrationResponse
>;

/** RFC 7636: 43..128 characters from the unreserved set. */
const PkceString = z
	.string()
	.min(43)
	.max(128)
	.regex(/^[A-Za-z0-9\-._~]+$/);
/** An S256 challenge is a SHA-256 digest in base64url: exactly 43 characters. */
const PkceChallenge = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const AuthorizeQuery = z.object({
	response_type: z.literal("code"),
	client_id: z.string().min(1).max(200),
	redirect_uri: RedirectUri,
	code_challenge: PkceChallenge,
	code_challenge_method: z.literal("S256"),
	scope: z.string().max(200).optional(),
	state: z.string().max(2000).optional(),
	/** RFC 8707 resource indicator: the MCP URL the token is for. */
	resource: z.string().max(2000).optional(),
});
export type AuthorizeQuery = z.infer<typeof AuthorizeQuery>;

export const TokenRequest = z.discriminatedUnion("grant_type", [
	z.object({
		grant_type: z.literal("authorization_code"),
		code: z.string().min(1).max(500),
		code_verifier: PkceString,
		redirect_uri: z.string().max(2000),
		client_id: z.string().min(1).max(200),
		resource: z.string().max(2000).optional(),
	}),
	z.object({
		grant_type: z.literal("refresh_token"),
		refresh_token: z.string().min(1).max(500),
		client_id: z.string().min(1).max(200),
		scope: z.string().max(200).optional(),
		resource: z.string().max(2000).optional(),
	}),
]);
export type TokenRequest = z.infer<typeof TokenRequest>;

export const TokenResponse = z.object({
	access_token: z.string(),
	token_type: z.literal("Bearer"),
	expires_in: z.number(),
	refresh_token: z.string().optional(),
	scope: z.string().optional(),
});
export type TokenResponse = z.infer<typeof TokenResponse>;

/** RFC 6749 section 5.2 error body. */
export const OAuthErrorBody = z.object({
	error: z.enum([
		"invalid_request",
		"invalid_client",
		"invalid_grant",
		"unauthorized_client",
		"unsupported_grant_type",
		"unsupported_response_type",
		"invalid_scope",
		"invalid_redirect_uri",
		"invalid_client_metadata",
		"invalid_target",
		"access_denied",
		"server_error",
	]),
	error_description: z.string().optional(),
});
export type OAuthErrorBody = z.infer<typeof OAuthErrorBody>;

/** RFC 8414 authorization server metadata (what Ocicat publishes). */
export const AuthorizationServerMetadata = z.object({
	issuer: z.string(),
	authorization_endpoint: z.string(),
	token_endpoint: z.string(),
	registration_endpoint: z.string(),
	revocation_endpoint: z.string(),
	response_types_supported: z.array(z.string()),
	grant_types_supported: z.array(z.string()),
	code_challenge_methods_supported: z.array(z.string()),
	token_endpoint_auth_methods_supported: z.array(z.string()),
	scopes_supported: z.array(z.string()),
});
export type AuthorizationServerMetadata = z.infer<
	typeof AuthorizationServerMetadata
>;

/** RFC 9728 protected resource metadata. */
export const ProtectedResourceMetadata = z.object({
	resource: z.string(),
	authorization_servers: z.array(z.string()).min(1),
	scopes_supported: z.array(z.string()),
	bearer_methods_supported: z.array(z.string()),
});
export type ProtectedResourceMetadata = z.infer<
	typeof ProtectedResourceMetadata
>;

/** Authorization codes live this long and work once. */
export const OAUTH_CODE_TTL_MS = 60_000;
export const OAUTH_ACCESS_TTL_MS = 60 * 60_000;
export const OAUTH_REFRESH_TTL_MS = 30 * 24 * 60 * 60_000;
/** A pending authorization (the signed `request_id`) can be decided for this long. */
export const OAUTH_REQUEST_TTL_MS = 10 * 60_000;
export const OAUTH_MAX_CLIENTS = 1000;

/** The person's answer on the consent screen: `POST /api/v1/oauth2/consent/decision`. */
export const ConsentDecisionInput = z
	.object({
		request_id: z.string().min(1).max(20_000),
		decision: z.enum(["allow", "deny"]),
		workspaceId: z.string().min(1).max(100).optional(),
		scope: z.enum(["read", "write"]).optional(),
		/** `null` or absent = every project the person can read there. */
		projectIds: z.array(z.string().min(1).max(100)).max(200).nullish(),
	})
	.refine((v) => v.decision === "deny" || (v.workspaceId && v.scope), {
		message: "Choose a workspace and a scope",
		params: { es: "Elige un espacio de trabajo y un alcance" },
	});
export type ConsentDecisionInput = z.infer<typeof ConsentDecisionInput>;

/** What the consent screen needs, read with the signed `request_id`. */
export type ConsentRequestDTO = {
	client: { name: string };
	/** Host (and port) the person is sent back to: show it next to the client's name. */
	redirectHost: string;
	/** The most the client asked for; the person may grant less. `write` when it did not say. */
	maxScope: "read" | "write";
	/** Only workspaces where the person is a member. A guest cannot grant `write`. */
	workspaces: {
		id: string;
		name: string;
		slug: string;
		role: string;
		canWrite: boolean;
		projects: { id: string; name: string; key: string }[];
	}[];
	expiresAt: number;
};

export type ConsentDecisionResult = { redirect: string };
