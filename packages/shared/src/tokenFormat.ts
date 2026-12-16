// Zod-free: token format and limits of the agent API, safe for the web's initial chunk.
export const TOKEN_KINDS = ["pat", "oat", "ort"] as const;
export type TokenKind = (typeof TOKEN_KINDS)[number];

export const TOKEN_SCOPES = ["read", "write"] as const;
export type TokenScopeName = (typeof TOKEN_SCOPES)[number];

export const MAX_TOKENS_PER_USER = 50;
export const MCP_LIST_MAX = 50;
/** Long text in an MCP reply is cut to this many code points. */
export const MCP_TEXT_MAX = 2000;
export const CLAIM_TTL_MS = 30 * 60_000;
/** MCP tool calls a minute per session. */
export const TOOL_CALLS_PER_MIN = 60;
/** MCP tool calls a minute per token, all its sessions together. */
export const TOOL_CALLS_PER_TOKEN_PER_MIN = 120;
export const TOKEN_REQUESTS_PER_MIN = 600;

/** Visible, unique part used to look a token up; the secret is only ever hashed. */
export const TOKEN_PREFIX_LENGTH = 8;
export const TOKEN_SECRET_LENGTH = 32;

const PREFIX_RE = new RegExp(`^[A-Za-z0-9]{${TOKEN_PREFIX_LENGTH}}$`);
const SECRET_RE = new RegExp(`^[A-Za-z0-9]{${TOKEN_SECRET_LENGTH}}$`);
const TOKEN_RE = new RegExp(
	`^ocicat_(pat|oat|ort)_([A-Za-z0-9]{${TOKEN_PREFIX_LENGTH}})_([A-Za-z0-9]{${TOKEN_SECRET_LENGTH}})$`,
);

/** `ocicat_<kind>_<prefix8>_<secret32>`; both parts use `[A-Za-z0-9]` only, so `_` always splits. */
export function formatToken(
	kind: TokenKind,
	prefix: string,
	secret: string,
): string {
	if (!PREFIX_RE.test(prefix))
		throw new Error(
			`Token prefix must be ${TOKEN_PREFIX_LENGTH} letters or digits`,
		);
	if (!SECRET_RE.test(secret))
		throw new Error(
			`Token secret must be ${TOKEN_SECRET_LENGTH} letters or digits`,
		);
	return `ocicat_${kind}_${prefix}_${secret}`;
}

export function parseToken(
	s: string,
): { kind: TokenKind; prefix: string; secret: string } | null {
	const m = TOKEN_RE.exec(s);
	if (!m) return null;
	return {
		kind: m[1] as TokenKind,
		prefix: m[2] as string,
		secret: m[3] as string,
	};
}

/**
 * What follows `<token prefix>.` in an agent session: what REST takes in
 * `Ocicat-Session`, and what MCP makes (`mcp-<16 characters>`) fits it.
 */
export const AGENT_SESSION_VALUE = /^[A-Za-z0-9_.-]{1,40}$/;

/** Keeps only `[A-Za-z0-9]`: turns base64url randomness into token material. */
export function stripToTokenAlphabet(s: string): string {
	return s.replace(/[^A-Za-z0-9]/g, "");
}

/**
 * Compares two hashes without returning early on the first difference. Meant
 * for equal-length hex digests; a length difference is simply "not equal".
 */
export function tokensEqual(a: string, b: string): boolean {
	let diff = a.length ^ b.length;
	const n = Math.max(a.length, b.length);
	for (let i = 0; i < n; i++)
		diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
	return diff === 0;
}
