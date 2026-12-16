import {
	AGENT_SESSION_VALUE,
	type CreatedTokenDTO,
	CreateTokenInput,
	cleanClientName,
	formatToken,
	MAX_TOKENS_PER_USER,
	OcicatError,
	parseToken,
	stripToTokenAlphabet,
	TOKEN_PREFIX_LENGTH,
	TOKEN_SECRET_LENGTH,
	type TokenDTO,
	tokensEqual,
	unauthenticated,
} from "@ocicat/shared";
import { and, count, desc, eq, isNull, lte, or } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { isUniqueViolation } from "../db/errors";
import { apiTokens, memberships, oauthClients } from "../db/schema";
import { runTx } from "../db/tx";
import type { Tx } from "../db/types";
import { assertCan } from "../policy";
import { recordAdminEvent } from "./adminEvents";
import { readableProjectIds } from "./projects";
import { announceAccessOf } from "./realtime";
import {
	countsAgainstCap,
	isLive,
	loadTokenById,
	loadTokenByPrefix,
	type TokenRecord,
	tokenStillValid,
} from "./tokenAccess";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

export { tokenStillValid };

const DAY_MS = 86_400_000;
/** `last_used_at` is refreshed at most this often. */
export const TOUCH_INTERVAL_MS = 60_000;
const PREFIX_TRIES = 5;

const tokenNotFound = () =>
	new OcicatError("not_found", {
		es: "No encontramos ese token",
		en: "We could not find that token",
	});

/** A session of a person (cookie), never a token or the system: the only way to manage tokens. */
export function requireSession(
	actor: Actor | null,
): Extract<Actor, { kind: "user" }> {
	if (!actor) throw unauthenticated();
	if (
		actor.kind !== "user" ||
		actor.token ||
		actor.via !== "web" ||
		!actor.sessionId
	)
		throw new OcicatError("forbidden", {
			es: "Los tokens solo se gestionan desde una sesión del navegador",
			en: "Tokens can only be managed from a browser session",
		});
	return actor;
}

/** Letters and digits only, from the process' randomness. */
export function material(ctx: Ctx, length: number): string {
	let out = "";
	while (out.length < length) out += stripToTokenAlphabet(ctx.randomToken());
	return out.slice(0, length);
}

/** Parses the stored project list; anything unreadable means "no project" (fail closed). */
function parseProjectIds(json: string | null): string[] | null {
	if (json === null) return null;
	try {
		const parsed: unknown = JSON.parse(json);
		if (Array.isArray(parsed) && parsed.every((v) => typeof v === "string"))
			return parsed;
	} catch {
		// falls through
	}
	return [];
}

export function toTokenDTO(
	row: typeof apiTokens.$inferSelect,
	clientName: string | null,
): TokenDTO {
	return {
		id: row.id,
		workspaceId: row.workspaceId,
		name: row.name,
		prefix: row.prefix,
		scope: row.scope,
		projectIds: parseProjectIds(row.projectIds),
		createdAt: row.createdAt,
		lastUsedAt: row.lastUsedAt,
		expiresAt: row.expiresAt,
		revokedAt: row.revokedAt,
		clientName,
		kind: row.kind,
	};
}

export async function createToken(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
	input: CreateTokenInput,
): Promise<CreatedTokenDTO> {
	const session = requireSession(actor);
	const data = parseInput(CreateTokenInput, input);
	const ws = await resolveWorkspace(ctx.db, workspace);
	await assertCan(ctx, session, "workspace.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	return issueToken(ctx, session, ws, data, undefined, session);
}

/**
 * Mints a personal token for `owner` (the person, or an agent whose token an
 * admin is creating); the caller already checked who may ask. Rules about the
 * owner: workspace member, project list readable by the owner, guest cannot
 * write, at most MAX_TOKENS_PER_USER live ones.
 */
export async function issueToken(
	ctx: Ctx,
	owner: Extract<Actor, { kind: "user" }>,
	ws: { id: string },
	data: CreateTokenInput,
	/** Extra precondition checked inside the writing transaction. */
	recheck?: (tx: Tx) => Promise<void>,
	/** Who asked for it (an admin, for an agent's token); the owner by default. */
	by: Actor = owner,
): Promise<CreatedTokenDTO> {
	if (data.workspaceId !== ws.id)
		throw new OcicatError(
			"validation",
			{
				es: "El token debe pertenecer al espacio de trabajo indicado",
				en: "The token must belong to the given workspace",
			},
			{ field: "workspaceId" },
		);
	const [member] = await ctx.db
		.select({ role: memberships.role })
		.from(memberships)
		.where(
			and(
				eq(memberships.workspaceId, ws.id),
				eq(memberships.userId, owner.userId),
			),
		)
		.limit(1);
	if (!member)
		throw new OcicatError("not_found", {
			es: "No encontramos ese espacio de trabajo",
			en: "We could not find that workspace",
		});
	if (member.role === "guest" && data.scope === "write")
		throw new OcicatError("forbidden", {
			es: "Un invitado solo puede crear tokens de lectura",
			en: "A guest can only create read tokens",
		});
	const projectIds =
		data.projectIds === null ? null : [...new Set(data.projectIds)];
	if (projectIds !== null) {
		const readable = new Set(await readableProjectIds(ctx, owner, ws.id));
		const bad =
			projectIds.length === 0 || projectIds.some((id) => !readable.has(id));
		if (bad)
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

	const secret = material(ctx, TOKEN_SECRET_LENGTH);
	for (let attempt = 0; attempt < PREFIX_TRIES; attempt++) {
		const prefix = material(ctx, TOKEN_PREFIX_LENGTH);
		const raw = formatToken("pat", prefix, secret);
		const hash = await ctx.sha256(raw);
		try {
			const row = await runTx(ctx, async (tx) => {
				await recheck?.(tx);
				const now = ctx.now();
				const [active] = await tx
					.select({ n: count() })
					.from(apiTokens)
					.where(
						and(
							eq(apiTokens.userId, owner.userId),
							// OAuth authorizations count while they can be refreshed.
							countsAgainstCap(tx, now),
						),
					);
				if ((active?.n ?? 0) >= MAX_TOKENS_PER_USER)
					throw new OcicatError("conflict", {
						es: `Ya tienes ${MAX_TOKENS_PER_USER} tokens activos; revoca alguno`,
						en: `You already have ${MAX_TOKENS_PER_USER} active tokens; revoke one`,
					});
				// The person may have left the workspace while we hashed.
				const [still] = await tx
					.select({ role: memberships.role })
					.from(memberships)
					.where(
						and(
							eq(memberships.workspaceId, ws.id),
							eq(memberships.userId, owner.userId),
						),
					)
					.limit(1);
				if (!still)
					throw new OcicatError("not_found", {
						es: "No encontramos ese espacio de trabajo",
						en: "We could not find that workspace",
					});
				const values = {
					id: ctx.newId(),
					userId: owner.userId,
					workspaceId: ws.id,
					name: data.name,
					kind: "pat" as const,
					prefix,
					hash,
					scope: data.scope,
					projectIds: projectIds === null ? null : JSON.stringify(projectIds),
					clientId: null,
					createdAt: now,
					lastUsedAt: null,
					expiresAt:
						data.expiresInDays === null
							? null
							: now + data.expiresInDays * DAY_MS,
					revokedAt: null,
					// Whoever saw the secret: disabling them revokes it.
					createdBy: by.kind === "user" ? by.userId : null,
				};
				await tx.insert(apiTokens).values(values);
				await recordAdminEvent(ctx, tx, by, {
					kind: "token.created",
					workspaceId: ws.id,
					projectId: null,
					targetId: values.id,
					data: {
						name: values.name,
						scope: values.scope,
						ownerId: owner.userId,
						projects: projectIds === null ? null : projectIds.length,
					},
				});
				return values;
			});
			return { ...toTokenDTO(row, null), token: raw };
		} catch (e) {
			if (!isUniqueViolation(e)) throw e;
		}
	}
	throw new OcicatError("conflict", {
		es: "No se pudo crear el token; inténtalo de nuevo",
		en: "The token could not be created; try again",
	});
}

export async function listTokens(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
): Promise<TokenDTO[]> {
	const session = requireSession(actor);
	const ws = await resolveWorkspace(ctx.db, workspace);
	await assertCan(ctx, session, "workspace.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const rows = await ctx.db
		.select({ token: apiTokens, clientName: oauthClients.name })
		.from(apiTokens)
		.leftJoin(oauthClients, eq(oauthClients.id, apiTokens.clientId))
		.where(
			and(
				eq(apiTokens.userId, session.userId),
				eq(apiTokens.workspaceId, ws.id),
			),
		)
		.orderBy(desc(apiTokens.createdAt), desc(apiTokens.id));
	return rows.map((r) => toTokenDTO(r.token, r.clientName));
}

export async function revokeToken(
	ctx: Ctx,
	actor: Actor,
	id: string,
): Promise<void> {
	const session = requireSession(actor);
	await runTx(ctx, async (tx) => {
		const [row] = await tx
			.select()
			.from(apiTokens)
			.where(and(eq(apiTokens.id, id), eq(apiTokens.userId, session.userId)))
			.limit(1);
		if (!row) throw tokenNotFound();
		if (row.revokedAt !== null) return;
		await tx
			.update(apiTokens)
			.set({ revokedAt: ctx.now() })
			.where(eq(apiTokens.id, row.id));
		// Tells the owner's open connections to look again; the hub closes the ones using this token.
		announceAccessOf(tx, ctx, session, [row.workspaceId], row.userId);
		await recordAdminEvent(ctx, tx, session, {
			kind: "token.revoked",
			workspaceId: row.workspaceId,
			projectId: null,
			targetId: row.id,
			data: { name: row.name, kind: row.kind, ownerId: row.userId },
		});
	});
}

/** Marks a token as used now, unless it was already marked in the last minute. */
export async function touchToken(ctx: Ctx, id: string): Promise<void> {
	const now = ctx.now();
	await runTx(ctx, async (tx) => {
		await tx
			.update(apiTokens)
			.set({ lastUsedAt: now })
			.where(
				and(
					eq(apiTokens.id, id),
					or(
						isNull(apiTokens.lastUsedAt),
						lte(apiTokens.lastUsedAt, now - TOUCH_INTERVAL_MS),
					),
				),
			);
	});
}

function actorOf(
	record: TokenRecord,
	origin: { via?: "api" | "mcp"; agentSessionId?: string },
): Actor {
	const { token } = record;
	return {
		kind: "user",
		userId: token.userId,
		via: origin.via ?? "api",
		...(origin.agentSessionId ? { agentSessionId: origin.agentSessionId } : {}),
		token: {
			id: token.id,
			workspaceId: token.workspaceId,
			scope: token.scope,
			projectIds: parseProjectIds(token.projectIds),
			clientName: record.clientName,
			name: token.name,
		},
	};
}

/**
 * Turns a bearer string into the actor it stands for, or `null` (malformed,
 * unknown, wrong secret, revoked, expired, person disabled or out of the
 * workspace). One indexed query by the visible prefix; the hash is compared in
 * constant time. Cheap enough for every request and every MCP call; it writes
 * (`last_used_at`) at most once a minute per token. Never logs the token.
 */
export async function authenticateToken(
	ctx: Ctx,
	raw: string,
	now: number,
	origin: { via?: "api" | "mcp"; agentSessionId?: string } = {},
): Promise<{ actor: Actor; workspaceId: string } | null> {
	const parsed = parseToken(raw);
	// Refresh tokens are not credentials for the API.
	if (!parsed || parsed.kind === "ort") return null;
	const record = await loadTokenByPrefix(ctx.db, parsed.prefix);
	if (!record) return null;
	const wanted = parsed.kind === "pat" ? "pat" : "oauth";
	const same = tokensEqual(record.token.hash, await ctx.sha256(raw));
	if (!same || record.token.kind !== wanted || !isLive(record, now))
		return null;
	const { token } = record;
	if (
		token.lastUsedAt === null ||
		ctx.now() - token.lastUsedAt >= TOUCH_INTERVAL_MS
	) {
		try {
			await touchToken(ctx, token.id);
		} catch {
			ctx.log.warn("could not mark a token as used");
		}
	}
	return { actor: actorOf(record, origin), workspaceId: token.workspaceId };
}

/**
 * An actor that once arrived with a token, as the database has it now: for
 * work done long after the request (a call held for approval). `null` unless
 * that token still opens the door (not revoked, not expired, person enabled
 * and still in the workspace) and is what `given` claims: same person,
 * workspace, scope and project list, and an agent session of that token, in
 * the shape REST and MCP give one.
 * What comes back is built from the row, never copied from `given`, except
 * the session and the name a client reported for itself, cleaned like a
 * direct call's. It reads only.
 */
export async function currentTokenActor(
	ctx: Ctx,
	given: Actor,
): Promise<Actor | null> {
	if (given?.kind !== "user") return null;
	const { userId, token, agentSessionId } = given;
	if (typeof token?.id !== "string") return null;
	const record = await loadTokenById(ctx.db, token.id);
	if (!record || !isLive(record, ctx.now())) return null;
	const row = record.token;
	if (
		row.userId !== userId ||
		row.workspaceId !== token.workspaceId ||
		row.scope !== token.scope ||
		JSON.stringify(parseProjectIds(row.projectIds)) !==
			JSON.stringify(token.projectIds)
	)
		return null;
	if (agentSessionId !== undefined) {
		if (typeof agentSessionId !== "string") return null;
		// This input comes back from a store: it is written on every event.
		const own = `${row.prefix}.`;
		if (
			!agentSessionId.startsWith(own) ||
			!AGENT_SESSION_VALUE.test(agentSessionId.slice(own.length))
		)
			return null;
	}
	const reported =
		typeof token.clientName === "string"
			? cleanClientName(token.clientName)
			: null;
	return actorOf(
		{ ...record, clientName: record.clientName ?? reported },
		{ via: "mcp", ...(agentSessionId ? { agentSessionId } : {}) },
	);
}
