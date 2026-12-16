import {
	ClientRegistrationInput,
	type ClientRegistrationResponse,
	ConsentDecisionInput,
	type ConsentDecisionResult,
	type ConsentRequestDTO,
	formatToken,
	MAX_TOKENS_PER_USER,
	OAUTH_ACCESS_TTL_MS,
	OAUTH_CODE_TTL_MS,
	OAUTH_MAX_CLIENTS,
	OAUTH_REFRESH_TTL_MS,
	OAUTH_REQUEST_TTL_MS,
	type OAuthErrorBody,
	OcicatError,
	parseToken,
	TOKEN_PREFIX_LENGTH,
	TOKEN_SECRET_LENGTH,
	type TokenRequest,
	type TokenResponse,
	tokensEqual,
} from "@ocicat/shared";
import {
	and,
	asc,
	count,
	eq,
	gt,
	inArray,
	isNotNull,
	isNull,
	lt,
	notInArray,
	or,
} from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { isUniqueViolation } from "../db/errors";
import {
	apiTokens,
	memberships,
	oauthClients,
	oauthCodes,
	oauthRefresh,
	users,
	workspaces,
} from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx, Tx } from "../db/types";
import { listProjects, readableProjectIds } from "./projects";
import { announceAccessOf } from "./realtime";
import { countsAgainstCap, loadTokenByPrefix } from "./tokenAccess";
import { material, requireSession } from "./tokens";
import { parseInput } from "./validate";

const DAY_MS = 86_400_000;
const PREFIX_TRIES = 5;
const CLIENT_UNUSED_MS = 30 * DAY_MS;
/** A registered client nobody ever used is dropped after a day (codes live 60 s, requests 10 min). */
const CLIENT_NEVER_USED_MS = DAY_MS;
/**
 * At the cap, a client that never got a code this long after registering makes
 * room for a new one. A pending authorization request lives 10 minutes from
 * its `/authorize`, so a client is never dropped in the middle of a sign-in
 * that starts within 50 minutes of its registration (MCP clients start it at
 * once); one that comes back later registers again.
 */
const CLIENT_EVICTABLE_MS = 60 * 60_000;
/**
 * A retry of the refresh token rotated a moment ago is a lost answer, not a
 * theft: within this window it gets a fresh pair instead of revoking the family.
 */
export const REFRESH_REUSE_GRACE_MS = 30_000;
const CODE_KEEP_MS = DAY_MS;
const CONSENT_PROJECTS_MAX = 200;

/**
 * An RFC 6749 error for the token, registration and revocation endpoints. The
 * HTTP layer renders `{ error, error_description }` with `status`. The
 * description is protocol text for the client's developer: English only.
 */
export class OAuthError extends Error {
	readonly code: OAuthErrorBody["error"];
	readonly status: number;

	constructor(
		code: OAuthErrorBody["error"],
		description: string,
		status?: number,
	) {
		super(description);
		this.name = "OAuthError";
		this.code = code;
		this.status =
			status ??
			(code === "invalid_client" ? 401 : code === "server_error" ? 503 : 400);
	}
}

const invalidGrant = (why: string) => new OAuthError("invalid_grant", why);

type Client = { id: string; name: string; redirectUris: string[] };

function parseUris(json: string): string[] {
	try {
		const v: unknown = JSON.parse(json);
		if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v;
	} catch {
		// falls through
	}
	return [];
}

async function loadClient(db: DbOrTx, id: string): Promise<Client | null> {
	const [row] = await db
		.select()
		.from(oauthClients)
		.where(eq(oauthClients.id, id))
		.limit(1);
	return row
		? { id: row.id, name: row.name, redirectUris: parseUris(row.redirectUris) }
		: null;
}

const LOOPBACK_URI =
	/^(https?):\/\/(127\.0\.0\.1|\[::1\]|localhost)(?::\d{1,5})?(\/[^?#]*)?(\?.*)?$/i;

/**
 * Registered redirect URIs match character for character, except loopback ones
 * (`127.0.0.1`, `[::1]`, `localhost`), which match on any port (RFC 8252 7.3):
 * same scheme, host, path and query.
 */
function redirectAllowed(registered: string[], uri: string): boolean {
	if (registered.includes(uri)) return true;
	const want = LOOPBACK_URI.exec(uri);
	if (!want) return false;
	return registered.some((r) => {
		const have = LOOPBACK_URI.exec(r);
		return (
			!!have &&
			have[1]?.toLowerCase() === want[1]?.toLowerCase() &&
			have[2]?.toLowerCase() === want[2]?.toLowerCase() &&
			(have[3] ?? "") === (want[3] ?? "") &&
			(have[4] ?? "") === (want[4] ?? "")
		);
	});
}

/** The client, but only when `redirectUri` is one of its registered ones (see `redirectAllowed`). */
export async function checkClientRedirect(
	ctx: Ctx,
	clientId: string,
	redirectUri: string,
): Promise<{ id: string; name: string } | null> {
	const client = await loadClient(ctx.db, clientId);
	if (!client || !redirectAllowed(client.redirectUris, redirectUri))
		return null;
	return { id: client.id, name: client.name };
}

// -- registration ------------------------------------------------------------

/**
 * RFC 7591 dynamic registration of a public client. At most OAUTH_MAX_CLIENTS
 * exist: at the cap, the oldest client that never got a code and registered
 * more than CLIENT_EVICTABLE_MS ago gives way, so registrations nobody follows
 * up cannot hold the cap; with none such, the registration is refused.
 */
export async function registerClient(
	ctx: Ctx,
	input: unknown,
): Promise<ClientRegistrationResponse> {
	const parsed = ClientRegistrationInput.safeParse(input);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		throw new OAuthError(
			issue?.path[0] === "redirect_uris"
				? "invalid_redirect_uri"
				: "invalid_client_metadata",
			issue?.message ?? "Invalid registration",
		);
	}
	const data = parsed.data;
	const grants = data.grant_types ?? ["authorization_code", "refresh_token"];
	if (!grants.includes("authorization_code"))
		throw new OAuthError(
			"invalid_client_metadata",
			"grant_types must include authorization_code",
		);
	const id = ctx.newId();
	const createdAt = ctx.now();
	await runTx(ctx, async (tx) => {
		const [n] = await tx.select({ n: count() }).from(oauthClients);
		if ((n?.n ?? 0) >= OAUTH_MAX_CLIENTS) {
			// Never used means it never got a code, so no code or token points at it.
			const [stale] = await tx
				.select({ id: oauthClients.id })
				.from(oauthClients)
				.where(
					and(
						isNull(oauthClients.lastUsedAt),
						lt(oauthClients.createdAt, createdAt - CLIENT_EVICTABLE_MS),
					),
				)
				.orderBy(asc(oauthClients.createdAt))
				.limit(1);
			if (!stale)
				throw new OAuthError(
					"server_error",
					"Too many clients are registered; try again later",
				);
			await tx
				.delete(oauthClients)
				.where(
					and(eq(oauthClients.id, stale.id), isNull(oauthClients.lastUsedAt)),
				);
		}
		await tx.insert(oauthClients).values({
			id,
			name: data.client_name,
			redirectUris: JSON.stringify(data.redirect_uris),
			createdAt,
			lastUsedAt: null,
		});
	});
	return {
		client_id: id,
		client_name: data.client_name,
		redirect_uris: data.redirect_uris,
		grant_types: grants,
		response_types: ["code"],
		token_endpoint_auth_method: "none",
		client_id_issued_at: createdAt,
	};
}

// -- authorization request (signed `request_id`) and consent -----------------

type Scope = "read" | "write";

/** What a grant's transaction decided (it must commit even when it refuses). */
type Outcome = { ok: TokenResponse } | { fail: string } | { scopeError: true };

/** What `/authorize` validated, sealed so the browser can carry it without being able to change it. */
type Pending = {
	v: 1;
	c: string;
	r: string;
	h: string;
	s: Scope;
	st?: string;
	sid: string;
	/** The person: a session id alone is not enough to bind the request. */
	uid: string;
	exp: number;
};

const badRequest = () =>
	new OcicatError("validation", {
		es: "La solicitud de autorización no es válida. Vuelve a empezar desde la aplicación que quiere conectarse.",
		en: "The authorization request is not valid. Start again from the app that wants to connect.",
	});

/** The most a client asked for: `write` when it asked for write or said nothing, else `read`. */
function requestedMax(scope: string | undefined): Scope {
	const known = (scope ?? "")
		.split(/\s+/)
		.filter((p) => p === "read" || p === "write");
	return known.length === 0 || known.includes("write") ? "write" : "read";
}

function isPending(v: unknown): v is Pending {
	if (typeof v !== "object" || v === null) return false;
	const o = v as Record<string, unknown>;
	return (
		o.v === 1 &&
		typeof o.c === "string" &&
		typeof o.r === "string" &&
		typeof o.h === "string" &&
		(o.s === "read" || o.s === "write") &&
		(o.st === undefined || typeof o.st === "string") &&
		typeof o.sid === "string" &&
		typeof o.uid === "string" &&
		typeof o.exp === "number"
	);
}

async function openRequest(
	ctx: Ctx,
	session: { sessionId?: string; userId: string },
	requestId: string,
): Promise<Pending> {
	let pending: unknown;
	try {
		// Authenticated encryption: any change to the id makes this throw.
		pending = JSON.parse(await ctx.secrets.decrypt(requestId));
	} catch {
		throw badRequest();
	}
	if (
		!isPending(pending) ||
		pending.sid !== (session.sessionId ?? "") ||
		pending.uid !== session.userId
	)
		throw badRequest();
	if (pending.exp <= ctx.now())
		throw new OcicatError("expired", {
			es: "La solicitud caducó. Vuelve a empezar desde la aplicación que quiere conectarse.",
			en: "The request expired. Start again from the app that wants to connect.",
		});
	return pending;
}

/**
 * Seals a validated authorization request for the person's current session:
 * the opaque `request_id` the consent screen carries (10 minutes). The caller
 * (`GET /oauth/authorize`) has already checked the PKCE parameters.
 */
export async function createAuthorizeRequest(
	ctx: Ctx,
	actor: Actor | null,
	p: {
		clientId: string;
		redirectUri: string;
		codeChallenge: string;
		scope?: string | undefined;
		state?: string | undefined;
	},
): Promise<string> {
	const session = requireSession(actor);
	if (!(await checkClientRedirect(ctx, p.clientId, p.redirectUri)))
		throw badRequest();
	const pending: Pending = {
		v: 1,
		c: p.clientId,
		r: p.redirectUri,
		h: p.codeChallenge,
		s: requestedMax(p.scope),
		...(p.state !== undefined ? { st: p.state } : {}),
		sid: session.sessionId ?? "",
		uid: session.userId,
		exp: ctx.now() + OAUTH_REQUEST_TTL_MS,
	};
	return ctx.secrets.encrypt(JSON.stringify(pending));
}

function hostOf(uri: string): string {
	return /^https?:\/\/([^/?#]+)/i.exec(uri)?.[1]?.toLowerCase() ?? "";
}

/** Data for the consent screen: who asks, where they go back to, and where the person may let them in. */
export async function readAuthorizeRequest(
	ctx: Ctx,
	actor: Actor | null,
	requestId: string,
): Promise<ConsentRequestDTO> {
	const session = requireSession(actor);
	const pending = await openRequest(ctx, session, requestId);
	const client = await loadClient(ctx.db, pending.c);
	if (!client || !redirectAllowed(client.redirectUris, pending.r))
		throw badRequest();
	const rows = await ctx.db
		.select({
			id: workspaces.id,
			name: workspaces.name,
			slug: workspaces.slug,
			role: memberships.role,
		})
		.from(memberships)
		.innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
		.where(eq(memberships.userId, session.userId))
		.orderBy(asc(workspaces.name), asc(workspaces.id));
	const list: ConsentRequestDTO["workspaces"] = [];
	for (const w of rows) {
		const projects = await listProjects(ctx, session, w.id);
		list.push({
			...w,
			canWrite: w.role !== "guest",
			projects: projects
				.slice(0, CONSENT_PROJECTS_MAX)
				.map((p) => ({ id: p.id, name: p.name, key: p.key })),
		});
	}
	return {
		client: { name: client.name },
		redirectHost: hostOf(pending.r),
		maxScope: pending.s,
		workspaces: list,
		expiresAt: pending.exp,
	};
}

function redirectWith(
	base: string,
	params: Record<string, string | undefined>,
): string {
	const query = Object.entries(params)
		.filter((e): e is [string, string] => e[1] !== undefined)
		.map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
		.join("&");
	return `${base}${base.includes("?") ? "&" : "?"}${query}`;
}

/**
 * The person's decision. `deny` goes back with `access_denied`; `allow` checks
 * the choice (member of that workspace, scope within what was asked, guests
 * read only, projects the person can read) and issues a 60 s single-use code.
 */
export async function decideAuthorization(
	ctx: Ctx,
	actor: Actor | null,
	rawInput: unknown,
): Promise<ConsentDecisionResult> {
	const session = requireSession(actor);
	const input = parseInput(ConsentDecisionInput, rawInput);
	const pending = await openRequest(ctx, session, input.request_id);
	const client = await loadClient(ctx.db, pending.c);
	if (!client || !redirectAllowed(client.redirectUris, pending.r))
		throw badRequest();
	if (input.decision === "deny")
		return {
			redirect: redirectWith(pending.r, {
				error: "access_denied",
				state: pending.st,
			}),
		};

	const workspaceId = input.workspaceId ?? "";
	const scope = input.scope ?? "read";
	const [member] = await ctx.db
		.select({ role: memberships.role })
		.from(memberships)
		.where(
			and(
				eq(memberships.workspaceId, workspaceId),
				eq(memberships.userId, session.userId),
			),
		)
		.limit(1);
	if (!member)
		throw new OcicatError("not_found", {
			es: "No encontramos ese espacio de trabajo",
			en: "We could not find that workspace",
		});
	if (scope === "write" && pending.s === "read")
		throw new OcicatError(
			"validation",
			{
				es: "La aplicación solo pidió lectura",
				en: "The app only asked for read access",
			},
			{
				field: "scope",
				valid: ["read"],
			},
		);
	if (member.role === "guest" && scope === "write")
		throw new OcicatError("forbidden", {
			es: "Un invitado solo puede dar acceso de lectura",
			en: "A guest can only give read access",
		});
	const projectIds =
		input.projectIds == null ? null : [...new Set(input.projectIds)];
	if (projectIds !== null) {
		const readable = new Set(
			await readableProjectIds(ctx, session, workspaceId),
		);
		if (projectIds.length === 0 || projectIds.some((id) => !readable.has(id)))
			throw new OcicatError(
				"validation",
				projectIds.length === 0
					? {
							es: "Elige al menos un proyecto, o deja todos",
							en: "Choose at least one project, or leave all",
						}
					: {
							es: "Alguno de los proyectos no existe o no puedes leerlo",
							en: "One of the projects does not exist or you cannot read it",
						},
				{ field: "projectIds" },
			);
	}

	const code = ctx.randomToken();
	const hash = await ctx.sha256(code);
	await runTx(ctx, async (tx) => {
		const [still] = await tx
			.select({ role: memberships.role })
			.from(memberships)
			.where(
				and(
					eq(memberships.workspaceId, workspaceId),
					eq(memberships.userId, session.userId),
				),
			)
			.limit(1);
		if (!still)
			throw new OcicatError("not_found", {
				es: "No encontramos ese espacio de trabajo",
				en: "We could not find that workspace",
			});
		await tx.insert(oauthCodes).values({
			hash,
			clientId: client.id,
			userId: session.userId,
			workspaceId,
			redirectUri: pending.r,
			codeChallenge: pending.h,
			scope,
			projectIds: projectIds === null ? null : JSON.stringify(projectIds),
			expiresAt: ctx.now() + OAUTH_CODE_TTL_MS,
			usedAt: null,
		});
		await tx
			.update(oauthClients)
			.set({ lastUsedAt: ctx.now() })
			.where(eq(oauthClients.id, client.id));
	});
	return { redirect: redirectWith(pending.r, { code, state: pending.st }) };
}

// -- token endpoint ----------------------------------------------------------

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Hex digest -> base64url of the same bytes, no padding (RFC 7636 S256 form). */
function hexToBase64Url(hex: string): string {
	const bytes: number[] = [];
	for (let i = 0; i + 1 < hex.length; i += 2)
		bytes.push(Number.parseInt(hex.slice(i, i + 2), 16));
	let out = "";
	for (let i = 0; i < bytes.length; i += 3) {
		const n =
			((bytes[i] ?? 0) << 16) |
			((bytes[i + 1] ?? 0) << 8) |
			(bytes[i + 2] ?? 0);
		out += B64[(n >> 18) & 63] ?? "";
		out += B64[(n >> 12) & 63] ?? "";
		if (i + 1 < bytes.length) out += B64[(n >> 6) & 63] ?? "";
		if (i + 2 < bytes.length) out += B64[n & 63] ?? "";
	}
	return out;
}

/** S256: base64url(sha256(verifier)). */
async function challengeOf(ctx: Ctx, verifier: string): Promise<string> {
	return hexToBase64Url(await ctx.sha256(verifier));
}

/** Sets `revoked_at` on live tokens and tells open connections to look again. */
async function markRevoked(
	tx: Tx,
	ctx: Ctx,
	tokenIds: string[],
	now: number,
): Promise<void> {
	const revoked = await tx
		.update(apiTokens)
		.set({ revokedAt: now })
		.where(and(inArray(apiTokens.id, tokenIds), isNull(apiTokens.revokedAt)))
		.returning({
			userId: apiTokens.userId,
			workspaceId: apiTokens.workspaceId,
		});
	for (const t of revoked)
		announceAccessOf(tx, ctx, { kind: "system" }, [t.workspaceId], t.userId);
}

/** Revokes the authorization of a refresh family (or of the code that began it). */
async function revokeFamily(
	tx: Tx,
	ctx: Ctx,
	familyId: string,
	now: number,
): Promise<void> {
	const members = await tx
		.select({ tokenId: oauthRefresh.tokenId })
		.from(oauthRefresh)
		.where(eq(oauthRefresh.familyId, familyId));
	const ids = [...new Set(members.map((m) => m.tokenId))];
	if (ids.length === 0) return;
	await markRevoked(tx, ctx, ids, now);
	await tx
		.update(oauthRefresh)
		.set({ usedAt: now })
		.where(
			and(eq(oauthRefresh.familyId, familyId), isNull(oauthRefresh.usedAt)),
		);
}

function toResponse(
	access: string,
	refresh: string,
	scope: Scope,
): TokenResponse {
	return {
		access_token: access,
		token_type: "Bearer",
		expires_in: OAUTH_ACCESS_TTL_MS / 1000,
		refresh_token: refresh,
		scope,
	};
}

/** The person still opens the workspace, is enabled, and a guest never holds write. */
async function holderAllowed(
	tx: Tx,
	userId: string,
	workspaceId: string,
	scope: Scope,
): Promise<boolean> {
	const [row] = await tx
		.select({ role: memberships.role, disabledAt: users.disabledAt })
		.from(memberships)
		.innerJoin(users, eq(users.id, memberships.userId))
		.where(
			and(
				eq(memberships.workspaceId, workspaceId),
				eq(memberships.userId, userId),
			),
		)
		.limit(1);
	return (
		!!row &&
		row.disabledAt === null &&
		!(row.role === "guest" && scope === "write")
	);
}

/**
 * `authorization_code` grant: single-use code + S256 verifier + the same
 * `redirect_uri`. Any failure after the code is found burns it; presenting a
 * used code again revokes what it issued. Creates the authorization: one
 * `api_tokens` row (kind `oauth`) plus its first refresh token.
 */
export async function exchangeAuthorizationCode(
	ctx: Ctx,
	req: Extract<TokenRequest, { grant_type: "authorization_code" }>,
): Promise<TokenResponse> {
	const client = await loadClient(ctx.db, req.client_id);
	if (!client) throw new OAuthError("invalid_client", "Unknown client");
	const codeHash = await ctx.sha256(req.code);
	const challenge = await challengeOf(ctx, req.code_verifier);

	for (let attempt = 0; attempt < PREFIX_TRIES; attempt++) {
		const prefix = material(ctx, TOKEN_PREFIX_LENGTH);
		const access = formatToken(
			"oat",
			prefix,
			material(ctx, TOKEN_SECRET_LENGTH),
		);
		const refresh = formatToken(
			"ort",
			material(ctx, TOKEN_PREFIX_LENGTH),
			material(ctx, TOKEN_SECRET_LENGTH),
		);
		const accessHash = await ctx.sha256(access);
		const refreshHash = await ctx.sha256(refresh);
		try {
			const result = await runTx(ctx, async (tx): Promise<Outcome> => {
				const now = ctx.now();
				const [code] = await tx
					.select()
					.from(oauthCodes)
					.where(eq(oauthCodes.hash, codeHash))
					.limit(1);
				if (!code || code.clientId !== client.id)
					return { fail: "The code is not valid" };
				if (code.usedAt !== null) {
					await revokeFamily(tx, ctx, codeHash, now);
					return { fail: "The code was already used" };
				}
				// Whatever happens next, this code is spent.
				await tx
					.update(oauthCodes)
					.set({ usedAt: now })
					.where(eq(oauthCodes.hash, codeHash));
				if (code.expiresAt <= now) return { fail: "The code expired" };
				if (code.redirectUri !== req.redirect_uri)
					return { fail: "redirect_uri does not match the request" };
				if (code.codeChallenge !== challenge)
					return { fail: "code_verifier does not match" };
				if (
					!(await holderAllowed(tx, code.userId, code.workspaceId, code.scope))
				)
					return { fail: "The person no longer has access to that workspace" };
				const [active] = await tx
					.select({ n: count() })
					.from(apiTokens)
					.where(
						and(
							eq(apiTokens.userId, code.userId),
							// An authorization lives as long as its refresh token.
							countsAgainstCap(tx, now),
						),
					);
				if ((active?.n ?? 0) >= MAX_TOKENS_PER_USER)
					return {
						fail: `There are ${MAX_TOKENS_PER_USER} active tokens; revoke one`,
					};
				const tokenId = ctx.newId();
				await tx.insert(apiTokens).values({
					id: tokenId,
					userId: code.userId,
					workspaceId: code.workspaceId,
					name: client.name,
					kind: "oauth",
					prefix,
					hash: accessHash,
					scope: code.scope,
					projectIds: code.projectIds,
					clientId: client.id,
					createdAt: now,
					lastUsedAt: null,
					expiresAt: now + OAUTH_ACCESS_TTL_MS,
					revokedAt: null,
					// The person who approved the sign-in (always the token's own).
					createdBy: code.userId,
				});
				await tx.insert(oauthRefresh).values({
					hash: refreshHash,
					tokenId,
					// The family is named after the code: a replayed code finds it.
					familyId: codeHash,
					expiresAt: now + OAUTH_REFRESH_TTL_MS,
					usedAt: null,
				});
				await tx
					.update(oauthClients)
					.set({ lastUsedAt: now })
					.where(eq(oauthClients.id, client.id));
				return { ok: toResponse(access, refresh, code.scope) };
			});
			if ("fail" in result) throw invalidGrant(result.fail);
			if ("scopeError" in result)
				throw new OAuthError("invalid_scope", "scope is not valid");
			return result.ok;
		} catch (e) {
			if (!isUniqueViolation(e)) throw e;
		}
	}
	throw new OAuthError(
		"server_error",
		"The token could not be issued; try again",
	);
}

/**
 * `refresh_token` grant with rotation: each refresh token works once and gives
 * a new access token (same `api_tokens` row, new secret and expiry) and a new
 * refresh token of the same family. Presenting a used one revokes the family,
 * except the immediately previous one retried within `REFRESH_REUSE_GRACE_MS`
 * while its successor is unused: that gets a fresh pair (only hashes are
 * stored, so the lost pair cannot be sent again) and the lost successor is spent.
 */
export async function refreshAccessToken(
	ctx: Ctx,
	req: Extract<TokenRequest, { grant_type: "refresh_token" }>,
): Promise<TokenResponse> {
	const client = await loadClient(ctx.db, req.client_id);
	if (!client) throw new OAuthError("invalid_client", "Unknown client");
	if (parseToken(req.refresh_token)?.kind !== "ort")
		throw invalidGrant("Invalid refresh token");
	const oldHash = await ctx.sha256(req.refresh_token);
	const [known] = await ctx.db
		.select({ prefix: apiTokens.prefix })
		.from(oauthRefresh)
		.innerJoin(apiTokens, eq(apiTokens.id, oauthRefresh.tokenId))
		.where(eq(oauthRefresh.hash, oldHash))
		.limit(1);
	if (!known) throw invalidGrant("Invalid refresh token");
	const access = formatToken(
		"oat",
		known.prefix,
		material(ctx, TOKEN_SECRET_LENGTH),
	);
	const refresh = formatToken(
		"ort",
		material(ctx, TOKEN_PREFIX_LENGTH),
		material(ctx, TOKEN_SECRET_LENGTH),
	);
	const accessHash = await ctx.sha256(access);
	const refreshHash = await ctx.sha256(refresh);
	// Only the word "write" can widen a read grant; unknown words are ignored.
	const askedWrite = (req.scope ?? "").split(/\s+/).includes("write");

	const result = await runTx(ctx, async (tx): Promise<Outcome> => {
		const now = ctx.now();
		const [row] = await tx
			.select({ refresh: oauthRefresh, token: apiTokens })
			.from(oauthRefresh)
			.innerJoin(apiTokens, eq(apiTokens.id, oauthRefresh.tokenId))
			.where(eq(oauthRefresh.hash, oldHash))
			.limit(1);
		if (row?.token.kind !== "oauth" || row.token.clientId !== client.id)
			return { fail: "Invalid refresh token" };
		// A used token is a replay, unless it is the immediately previous one,
		// retried within the grace window while its successor was never used:
		// the answer that carried the successor got lost on the way.
		let lostSuccessor: string | null = null;
		if (row.refresh.usedAt !== null) {
			const successor =
				row.refresh.replacedBy !== null &&
				now - row.refresh.usedAt <= REFRESH_REUSE_GRACE_MS
					? (
							await tx
								.select({ usedAt: oauthRefresh.usedAt })
								.from(oauthRefresh)
								.where(eq(oauthRefresh.hash, row.refresh.replacedBy))
								.limit(1)
						)[0]
					: undefined;
			if (!successor || successor.usedAt !== null) {
				await revokeFamily(tx, ctx, row.refresh.familyId, now);
				return { fail: "Refresh token already used" };
			}
			lostSuccessor = row.refresh.replacedBy;
		}
		if (row.refresh.expiresAt <= now)
			return { fail: "The refresh token expired" };
		if (row.token.revokedAt !== null)
			return { fail: "The authorization was revoked" };
		if (
			!(await holderAllowed(
				tx,
				row.token.userId,
				row.token.workspaceId,
				row.token.scope,
			))
		)
			return { fail: "The person no longer has access to that workspace" };
		if (askedWrite && row.token.scope === "read") return { scopeError: true };
		if (lostSuccessor !== null) {
			// The successor nobody received is spent without a successor of its
			// own: presenting it later is a replay and revokes the family. The
			// window keeps counting from the first rotation.
			await tx
				.update(oauthRefresh)
				.set({ usedAt: now })
				.where(eq(oauthRefresh.hash, lostSuccessor));
			await tx
				.update(oauthRefresh)
				.set({ replacedBy: refreshHash })
				.where(eq(oauthRefresh.hash, oldHash));
		} else
			await tx
				.update(oauthRefresh)
				.set({ usedAt: now, replacedBy: refreshHash })
				.where(eq(oauthRefresh.hash, oldHash));
		await tx.insert(oauthRefresh).values({
			hash: refreshHash,
			tokenId: row.token.id,
			familyId: row.refresh.familyId,
			expiresAt: now + OAUTH_REFRESH_TTL_MS,
			usedAt: null,
		});
		await tx
			.update(apiTokens)
			.set({ hash: accessHash, expiresAt: now + OAUTH_ACCESS_TTL_MS })
			.where(eq(apiTokens.id, row.token.id));
		await tx
			.update(oauthClients)
			.set({ lastUsedAt: now })
			.where(eq(oauthClients.id, client.id));
		return { ok: toResponse(access, refresh, row.token.scope) };
	});
	if ("scopeError" in result)
		throw new OAuthError(
			"invalid_scope",
			"The scope of an authorization cannot be widened",
		);
	if ("fail" in result) throw invalidGrant(result.fail);
	return result.ok;
}

/**
 * RFC 7009: revokes the authorization an access or refresh token belongs to.
 * Unknown, malformed or personal tokens are ignored (no error, nothing learned
 * by the caller). An already-rotated refresh token still revokes the whole
 * authorization: presenting one is a sign it leaked.
 */
export async function revokeOAuthToken(ctx: Ctx, raw: string): Promise<void> {
	const parsed = parseToken(raw);
	if (!parsed || parsed.kind === "pat") return;
	const hash = await ctx.sha256(raw);
	let tokenId: string | null = null;
	if (parsed.kind === "oat") {
		const record = await loadTokenByPrefix(ctx.db, parsed.prefix);
		if (
			record &&
			record.token.kind === "oauth" &&
			tokensEqual(record.token.hash, hash)
		)
			tokenId = record.token.id;
	} else {
		const [row] = await ctx.db
			.select({ tokenId: oauthRefresh.tokenId })
			.from(oauthRefresh)
			.where(eq(oauthRefresh.hash, hash))
			.limit(1);
		tokenId = row?.tokenId ?? null;
	}
	if (tokenId === null) return;
	const id = tokenId;
	await runTx(ctx, async (tx) => {
		const now = ctx.now();
		await markRevoked(tx, ctx, [id], now);
		await tx
			.update(oauthRefresh)
			.set({ usedAt: now })
			.where(and(eq(oauthRefresh.tokenId, id), isNull(oauthRefresh.usedAt)));
	});
}

// -- maintenance -------------------------------------------------------------

/**
 * Sweeps the OAuth tables: codes expired more than a day ago, expired refresh
 * tokens, registered clients never used within a day of registering, and
 * clients nobody used for 30 days (never one that still holds a live
 * authorization). Anonymous registration makes the last one matter.
 */
export async function purgeOAuth(
	ctx: Ctx,
): Promise<{ codes: number; refresh: number; clients: number }> {
	const now = ctx.now();
	const unusedBefore = now - CLIENT_UNUSED_MS;
	const neverUsedBefore = now - CLIENT_NEVER_USED_MS;
	return runTx(ctx, async (tx) => {
		const codes = await tx
			.delete(oauthCodes)
			.where(lt(oauthCodes.expiresAt, now - CODE_KEEP_MS))
			.returning({ hash: oauthCodes.hash });
		const refresh = await tx
			.delete(oauthRefresh)
			.where(lt(oauthRefresh.expiresAt, now))
			.returning({ hash: oauthRefresh.hash });
		const clients = await tx
			.delete(oauthClients)
			.where(
				and(
					or(
						and(
							isNull(oauthClients.lastUsedAt),
							lt(oauthClients.createdAt, neverUsedBefore),
						),
						lt(oauthClients.lastUsedAt, unusedBefore),
					),
					notInArray(
						oauthClients.id,
						tx
							.select({ id: apiTokens.clientId })
							.from(apiTokens)
							.where(
								and(
									isNotNull(apiTokens.clientId),
									isNull(apiTokens.revokedAt),
									or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, now)),
								),
							),
					),
					// Whatever the unused window, a client with an unexpired refresh token stays.
					notInArray(
						oauthClients.id,
						tx
							.select({ id: apiTokens.clientId })
							.from(oauthRefresh)
							.innerJoin(apiTokens, eq(apiTokens.id, oauthRefresh.tokenId))
							.where(
								and(
									isNotNull(apiTokens.clientId),
									gt(oauthRefresh.expiresAt, now),
								),
							),
					),
				),
			)
			.returning({ id: oauthClients.id });
		return {
			codes: codes.length,
			refresh: refresh.length,
			clients: clients.length,
		};
	});
}
