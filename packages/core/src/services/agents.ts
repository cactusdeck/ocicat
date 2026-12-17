import {
	type AdminEventData,
	type AgentDTO,
	type AgentWebhookDTO,
	COLOR_NAMES,
	type ColorName,
	CreateAgentInput,
	type CreatedTokenDTO,
	CreateTokenInput,
	OcicatError,
	SetAgentWebhookInput,
	stripToTokenAlphabet,
	type TokenDTO,
	type UnattributedAgentTokenDTO,
	UpdateAgentInput,
} from "@ocicat/shared";
import { and, asc, count, eq, gt, inArray, isNull, or } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	agentWebhooks,
	apiTokens,
	memberships,
	projectMembers,
	projects,
	users,
} from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { assertCan, can } from "../policy";
import { recordAdminEvent } from "./adminEvents";
import { revokeCredentials } from "./credentials";
import { NEW_USER_NOTIFY_PREFS } from "./notifyPrefs";
import {
	announce,
	announceAccessOf,
	announceMember,
	projectEvent,
} from "./realtime";
import { issueToken, requireSession, toTokenDTO } from "./tokens";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

const WEBHOOK_SECRET_LENGTH = 40;

const agentNotFound = () =>
	new OcicatError("not_found", {
		es: "No encontramos a ese agente",
		en: "We could not find that agent",
	});

type UserRow = typeof users.$inferSelect;

/** The palette colour an agent shows when none was chosen: stable per id, never gray. */
export function agentColor(id: string, stored: string | null): ColorName {
	if (stored !== null && (COLOR_NAMES as readonly string[]).includes(stored))
		return stored as ColorName;
	let sum = 0;
	for (const ch of id) sum = (sum + ch.charCodeAt(0)) % 997;
	const colors = COLOR_NAMES.filter((c) => c !== "gray");
	return colors[sum % colors.length] ?? "blue";
}

/** `whsec_` + letters and digits: shown once, then only readable through `ctx.secrets`. */
export function newWebhookSecret(ctx: Ctx): string {
	let out = "";
	while (out.length < WEBHOOK_SECRET_LENGTH)
		out += stripToTokenAlphabet(ctx.randomToken());
	return `whsec_${out.slice(0, WEBHOOK_SECRET_LENGTH)}`;
}

const liveToken = (now: number) =>
	and(
		isNull(apiTokens.revokedAt),
		or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, now)),
	);

function toAgentDTO(
	row: UserRow,
	webhook: typeof agentWebhooks.$inferSelect | undefined,
	tokens: number,
): AgentDTO {
	return {
		id: row.id,
		name: row.name,
		avatarUrl: row.avatarUrl,
		avatarColor: agentColor(row.id, row.avatarColor),
		createdAt: row.createdAt,
		disabled: row.disabledAt !== null,
		webhook: webhook ? toWebhookDTO(webhook) : null,
		tokens,
	};
}

function toWebhookDTO(row: typeof agentWebhooks.$inferSelect): AgentWebhookDTO {
	return {
		url: row.url,
		lastStatus: row.lastStatus,
		lastAt: row.lastAt,
		allowPrivate: row.allowPrivate,
		paused: row.pausedReason,
	};
}

/** The agent and the workspace it belongs to; anything else (a person, a ghost) is not an agent. */
async function loadAgent(db: DbOrTx, agentId: string) {
	const [row] = await db
		.select({ user: users, workspaceId: memberships.workspaceId })
		.from(users)
		.innerJoin(memberships, eq(memberships.userId, users.id))
		.where(and(eq(users.id, agentId), eq(users.kind, "agent")))
		.orderBy(asc(memberships.createdAt), asc(memberships.workspaceId))
		.limit(1);
	if (!row) throw agentNotFound();
	return row;
}

/** Loads the agent and checks that `actor` administers its workspace (permission decides existence for outsiders). */
async function manageAgent(
	ctx: Ctx,
	actor: Actor,
	agentId: string,
	db: DbOrTx = ctx.db,
) {
	const found = await loadAgent(db, agentId);
	await assertCan(
		ctx,
		actor,
		"member.manage",
		{ type: "workspace", workspaceId: found.workspaceId },
		db,
	);
	return found;
}

/** For an admin looking at an agent (e.g. its live connections): the agent's id and workspace, or the usual refusals. */
export async function getManagedAgent(
	ctx: Ctx,
	actor: Actor,
	agentId: string,
): Promise<{ id: string; workspaceId: string }> {
	const session = requireSession(actor);
	const { user, workspaceId } = await manageAgent(ctx, session, agentId);
	return { id: user.id, workspaceId };
}

async function describe(
	db: DbOrTx,
	ctx: Pick<Ctx, "now">,
	rows: UserRow[],
): Promise<AgentDTO[]> {
	if (rows.length === 0) return [];
	const ids = rows.map((r) => r.id);
	const hooks = await db
		.select()
		.from(agentWebhooks)
		.where(inArray(agentWebhooks.userId, ids));
	const counts = await db
		.select({ userId: apiTokens.userId, n: count() })
		.from(apiTokens)
		.where(and(inArray(apiTokens.userId, ids), liveToken(ctx.now())))
		.groupBy(apiTokens.userId);
	return rows.map((r) =>
		toAgentDTO(
			r,
			hooks.find((h) => h.userId === r.id),
			counts.find((c) => c.userId === r.id)?.n ?? 0,
		),
	);
}

async function describeOne(
	db: DbOrTx,
	ctx: Pick<Ctx, "now">,
	row: UserRow,
): Promise<AgentDTO> {
	const [dto] = await describe(db, ctx, [row]);
	return dto as AgentDTO;
}

export async function createAgent(
	ctx: Ctx,
	actor: Actor,
	input: CreateAgentInput,
): Promise<AgentDTO> {
	const ws = await resolveWorkspace(ctx.db, input.workspaceId);
	await assertCan(ctx, actor, "member.manage", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const data = parseInput(CreateAgentInput, input);
	const projectIds = [...new Set(data.projectIds ?? [])];
	return runTx(ctx, async (tx) => {
		await assertCan(
			ctx,
			actor,
			"member.manage",
			{ type: "workspace", workspaceId: ws.id },
			tx,
		);
		const granted =
			projectIds.length === 0
				? []
				: await tx
						.select({ id: projects.id, workspaceId: projects.workspaceId })
						.from(projects)
						.where(
							and(
								inArray(projects.id, projectIds),
								eq(projects.workspaceId, ws.id),
							),
						);
		if (granted.length !== projectIds.length)
			throw new OcicatError(
				"validation",
				{
					es: "Alguno de los proyectos no existe en este espacio",
					en: "One of the projects does not exist in this workspace",
				},
				{ field: "projectIds" },
			);
		// Its errors and mails are written in the language of whoever set it up.
		const [admin] =
			actor.kind === "user"
				? await tx
						.select({ locale: users.locale, theme: users.theme })
						.from(users)
						.where(eq(users.id, actor.userId))
						.limit(1)
				: [];
		const now = ctx.now();
		const row = {
			id: ctx.newId(),
			kind: "agent" as const,
			email: null,
			name: data.name,
			passwordHash: null,
			avatarUrl: null,
			locale: admin?.locale ?? "en",
			theme: admin?.theme ?? "system",
			density: "comfortable",
			contentWidth: "contained",
			taskView: "drawer",
			isInstanceAdmin: false,
			createdAt: now,
			disabledAt: null,
			emailVerifiedAt: null,
			avatarColor: data.avatarColor ?? null,
			...NEW_USER_NOTIFY_PREFS,
		};
		await tx.insert(users).values(row);
		await tx.insert(memberships).values({
			workspaceId: ws.id,
			userId: row.id,
			role: "member",
			createdAt: now,
		});
		if (granted.length > 0)
			await tx.insert(projectMembers).values(
				granted.map((p) => ({
					projectId: p.id,
					userId: row.id,
					createdAt: now,
				})),
			);
		announceMember(tx, ctx, actor, ws.id, row.id);
		for (const p of granted)
			announce(tx, projectEvent("access", p, actor, ctx));
		await recordAdminEvent(ctx, tx, actor, {
			kind: "agent.created",
			workspaceId: ws.id,
			projectId: null,
			targetId: row.id,
			data: { name: row.name, projects: granted.length },
		});
		return toAgentDTO(row, undefined, 0);
	});
}

export async function listAgents(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
): Promise<AgentDTO[]> {
	const ws = await resolveWorkspace(ctx.db, workspace);
	await assertCan(ctx, actor, "member.manage", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const rows = await ctx.db
		.select({ user: users })
		.from(users)
		.innerJoin(memberships, eq(memberships.userId, users.id))
		.where(and(eq(memberships.workspaceId, ws.id), eq(users.kind, "agent")))
		.orderBy(asc(users.name), asc(users.id));
	return describe(
		ctx.db,
		ctx,
		rows.map((r) => r.user),
	);
}

export async function updateAgent(
	ctx: Ctx,
	actor: Actor,
	agentId: string,
	input: UpdateAgentInput,
): Promise<AgentDTO> {
	await manageAgent(ctx, actor, agentId);
	const data = parseInput(UpdateAgentInput, input);
	return runTx(ctx, async (tx) => {
		const { user, workspaceId } = await manageAgent(ctx, actor, agentId, tx);
		const patch = {
			...(data.name !== undefined ? { name: data.name } : {}),
			...(data.avatarColor !== undefined
				? { avatarColor: data.avatarColor }
				: {}),
		};
		await tx.update(users).set(patch).where(eq(users.id, user.id));
		announceMember(tx, ctx, actor, workspaceId, null);
		await recordAdminEvent(ctx, tx, actor, {
			kind: "agent.updated",
			workspaceId,
			projectId: null,
			targetId: user.id,
			data: { change: "profile", name: patch.name ?? user.name },
		});
		return describeOne(tx, ctx, { ...user, ...patch });
	});
}

/** Disables the agent and revokes every token it has; its open connections are told to look again. Idempotent. */
export async function disableAgent(
	ctx: Ctx,
	actor: Actor,
	agentId: string,
): Promise<AgentDTO> {
	await manageAgent(ctx, actor, agentId);
	return runTx(ctx, async (tx) => {
		const { user, workspaceId } = await manageAgent(ctx, actor, agentId, tx);
		const now = ctx.now();
		if (user.disabledAt !== null) return describeOne(tx, ctx, user);
		await tx
			.update(users)
			.set({ disabledAt: now })
			.where(eq(users.id, user.id));
		await tx
			.update(apiTokens)
			.set({ revokedAt: now })
			.where(and(eq(apiTokens.userId, user.id), isNull(apiTokens.revokedAt)));
		announceMember(tx, ctx, actor, workspaceId, null);
		announceAccessOf(tx, ctx, actor, [workspaceId], user.id);
		await recordAdminEvent(ctx, tx, actor, {
			kind: "agent.disabled",
			workspaceId,
			projectId: null,
			targetId: user.id,
			data: { name: user.name },
		});
		return describeOne(tx, ctx, { ...user, disabledAt: now });
	});
}

/** Re-enables a disabled agent of the workspace. Its old tokens stay revoked: new ones must be issued. Idempotent. */
export async function enableAgent(
	ctx: Ctx,
	actor: Actor,
	agentId: string,
): Promise<AgentDTO> {
	const session = requireSession(actor);
	await manageAgent(ctx, session, agentId);
	return runTx(ctx, async (tx) => {
		const { user, workspaceId } = await manageAgent(ctx, session, agentId, tx);
		if (user.disabledAt === null) return describeOne(tx, ctx, user);
		await tx
			.update(users)
			.set({ disabledAt: null })
			.where(eq(users.id, user.id));
		// Whoever disabled it (here or from the installation's people list),
		// nothing it held before comes back.
		await revokeCredentials(ctx, tx, user.id, { actor: session });
		announceMember(tx, ctx, session, workspaceId, null);
		announceAccessOf(tx, ctx, session, [workspaceId], user.id);
		await recordAdminEvent(ctx, tx, session, {
			kind: "agent.enabled",
			workspaceId,
			projectId: null,
			targetId: user.id,
			data: { name: user.name },
		});
		return describeOne(tx, ctx, { ...user, disabledAt: null });
	});
}

/** An admin, signed in with the browser, creates a token whose person is the agent. Same rules as a person's token. */
export async function createAgentToken(
	ctx: Ctx,
	actor: Actor,
	agentId: string,
	input: CreateTokenInput,
): Promise<CreatedTokenDTO> {
	const session = requireSession(actor);
	const { user, workspaceId } = await manageAgent(ctx, session, agentId);
	const data = parseInput(CreateTokenInput, input);
	const disabled = () =>
		new OcicatError(
			"validation",
			{
				es: "El agente está desactivado y no puede tener tokens nuevos",
				en: "The agent is disabled and cannot get new tokens",
			},
			{ field: "agentId" },
		);
	if (user.disabledAt !== null) throw disabled();
	return issueToken(
		ctx,
		{ kind: "user", userId: user.id, via: "web" },
		{ id: workspaceId },
		data,
		// Re-checked inside the writing transaction: a concurrent disable of
		// the agent, or of the admin (or a loss of their right), wins.
		async (tx) => {
			const { user: now } = await manageAgent(ctx, session, agentId, tx);
			if (now.disabledAt !== null) throw disabled();
		},
		session,
	);
}

export async function listAgentTokens(
	ctx: Ctx,
	actor: Actor,
	agentId: string,
): Promise<TokenDTO[]> {
	const session = requireSession(actor);
	const { user, workspaceId } = await manageAgent(ctx, session, agentId);
	const rows = await ctx.db
		.select()
		.from(apiTokens)
		.where(
			and(
				eq(apiTokens.userId, user.id),
				eq(apiTokens.workspaceId, workspaceId),
			),
		)
		.orderBy(asc(apiTokens.createdAt), asc(apiTokens.id));
	return rows.reverse().map((r) => toTokenDTO(r, null));
}

/**
 * The live tokens of the workspace's agents whose creator was never recorded
 * (made with 1.0.0), oldest first: disabling their creator cannot revoke them,
 * so the workspace's admins review them. Same access as an agent's tokens.
 */
export async function listUnattributedAgentTokens(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
): Promise<UnattributedAgentTokenDTO[]> {
	const session = requireSession(actor);
	const ws = await resolveWorkspace(ctx.db, workspace);
	await assertCan(ctx, session, "member.manage", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const rows = await ctx.db
		.select({ token: apiTokens, agentName: users.name })
		.from(apiTokens)
		.innerJoin(users, eq(users.id, apiTokens.userId))
		.where(
			and(
				eq(apiTokens.workspaceId, ws.id),
				eq(users.kind, "agent"),
				isNull(apiTokens.createdBy),
				liveToken(ctx.now()),
			),
		)
		.orderBy(asc(apiTokens.createdAt), asc(apiTokens.id));
	return rows.map((r) => ({
		...toTokenDTO(r.token, null),
		agentId: r.token.userId,
		agentName: r.agentName,
	}));
}

export async function revokeAgentToken(
	ctx: Ctx,
	actor: Actor,
	agentId: string,
	tokenId: string,
): Promise<void> {
	const session = requireSession(actor);
	await manageAgent(ctx, session, agentId);
	await runTx(ctx, async (tx) => {
		const { user, workspaceId } = await manageAgent(ctx, session, agentId, tx);
		const [row] = await tx
			.select()
			.from(apiTokens)
			.where(and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, user.id)))
			.limit(1);
		if (!row)
			throw new OcicatError("not_found", {
				es: "No encontramos ese token",
				en: "We could not find that token",
			});
		if (row.revokedAt !== null) return;
		await tx
			.update(apiTokens)
			.set({ revokedAt: ctx.now() })
			.where(eq(apiTokens.id, row.id));
		announceAccessOf(tx, ctx, session, [workspaceId], user.id);
		await recordAdminEvent(ctx, tx, session, {
			kind: "token.revoked",
			workspaceId,
			projectId: null,
			targetId: row.id,
			data: { name: row.name, kind: row.kind, ownerId: user.id },
		});
	});
}

/**
 * Checks a webhook address before it is saved, with the "local network" mark
 * the save would leave (the server resolves the name and applies the same
 * rules as at delivery). Throws an `OcicatError` to refuse. `who.detailed`:
 * the person saving runs the installation, so a refusal may say what it
 * learned about the server's network (how a name resolves, whether it is
 * private); anyone else gets one generic reason.
 */
export type WebhookAddressCheck = (
	url: string,
	allowPrivate: boolean,
	who: {
		/** Whose webhook, for the server log only ("agente <id>", "espacio <id>"). */
		subject: string;
		detailed: boolean;
	},
) => Promise<void>;

type WebhookRow = typeof agentWebhooks.$inferSelect;
type WebhookData = ReturnType<typeof SetAgentWebhookInput.parse>;

/** The mark a save leaves: a new address takes it from the input only; the same address keeps it unless told. */
function markAfter(
	current: WebhookRow | undefined,
	data: WebhookData,
): boolean {
	const moved = !current || current.url !== data.url;
	return moved
		? (data.allowPrivate ?? false)
		: (data.allowPrivate ?? current.allowPrivate);
}

/**
 * The mark opens the server's own network (loopback, internal APIs): only an
 * installation admin may put it on an address. A workspace admin may keep a
 * mark already there (same address) or clear it, never set it.
 */
async function assertMayMark(
	ctx: Ctx,
	actor: Actor,
	current: WebhookRow | undefined,
	data: WebhookData,
	db: DbOrTx,
): Promise<void> {
	if (data.url === null || !markAfter(current, data)) return;
	const kept = !!current && current.url === data.url && current.allowPrivate;
	if (kept) return;
	if (await can(ctx, actor, "instance.manage", { type: "instance" }, db))
		return;
	throw new OcicatError(
		"forbidden",
		{
			es: "Solo quien administra la instalación puede marcar una dirección como red local",
			en: "Only an installation admin can mark an address as local network",
		},
		{ field: "allowPrivate" },
	);
}

async function webhookOf(db: DbOrTx, userId: string) {
	const [row] = await db
		.select()
		.from(agentWebhooks)
		.where(eq(agentWebhooks.userId, userId))
		.limit(1);
	return row;
}

/**
 * Sets, moves or removes the agent's wake-up webhook. The secret is made here,
 * stored only encrypted (`ctx.secrets`) and returned in this answer alone:
 * when the webhook is first created or `rotateSecret` is true. Changing the
 * address keeps the secret and forgets the old delivery status. `allowPrivate`
 * ("local network") is stored here and only an installation admin may set it
 * (see `assertMayMark`); a new address without it is a public-only address.
 * `checkAddress` (the server's) refuses, before anything is written, an
 * address the delivery loop would refuse; the loop checks again at each send.
 * Moving, rotating, `resume` or changing the mark ends a pause.
 */
export async function setAgentWebhook(
	ctx: Ctx,
	actor: Actor,
	agentId: string,
	input: SetAgentWebhookInput,
	checkAddress?: WebhookAddressCheck,
): Promise<{ webhook: AgentWebhookDTO | null; secret: string | null }> {
	const { user: target } = await manageAgent(ctx, actor, agentId);
	const data = parseInput(SetAgentWebhookInput, input);
	if (data.url !== null) {
		const before = await webhookOf(ctx.db, target.id);
		await assertMayMark(ctx, actor, before, data, ctx.db);
		// Name resolution is slow I/O: done here, never inside the transaction.
		if (checkAddress)
			await checkAddress(data.url, markAfter(before, data), {
				subject: `agent ${target.id}`,
				detailed: await can(
					ctx,
					actor,
					"instance.manage",
					{ type: "instance" },
					ctx.db,
				),
			});
	}
	// Encryption is slow and may touch disk: done before the transaction, used only if needed.
	const fresh = data.url === null ? null : newWebhookSecret(ctx);
	const freshEnc = fresh === null ? null : await ctx.secrets.encrypt(fresh);
	return runTx(ctx, async (tx) => {
		const { user, workspaceId } = await manageAgent(ctx, actor, agentId, tx);
		const current = await webhookOf(tx, user.id);
		await assertMayMark(ctx, actor, current, data, tx);
		// Never the address: it may carry a key of the receiver's.
		const changed = (facts: AdminEventData) =>
			recordAdminEvent(ctx, tx, actor, {
				kind: "agent.updated",
				workspaceId,
				projectId: null,
				targetId: user.id,
				data: facts,
			});
		if (data.url === null) {
			if (current) {
				await tx.delete(agentWebhooks).where(eq(agentWebhooks.userId, user.id));
				await changed({ change: "webhook_removed" });
			}
			return { webhook: null, secret: null };
		}
		if (fresh === null || freshEnc === null) throw agentNotFound();
		if (!current) {
			const row = {
				userId: user.id,
				url: data.url,
				allowPrivate: data.allowPrivate ?? false,
				secretEnc: freshEnc,
				lastStatus: null,
				lastAt: null,
				failures: 0,
				pausedReason: null,
			};
			await tx.insert(agentWebhooks).values(row);
			await changed({ change: "webhook_set", allowPrivate: row.allowPrivate });
			return { webhook: toWebhookDTO(row), secret: fresh };
		}
		const moved = current.url !== data.url;
		const rotate = data.rotateSecret === true;
		const allowPrivate = markAfter(current, data);
		// Anything the admin changes on purpose starts deliveries again.
		const restart =
			moved ||
			rotate ||
			data.resume === true ||
			allowPrivate !== current.allowPrivate;
		const next = {
			...current,
			url: data.url,
			secretEnc: rotate ? freshEnc : current.secretEnc,
			allowPrivate,
			// A new address forgets its history.
			...(moved ? { lastStatus: null, lastAt: null } : {}),
			...(restart ? { failures: 0, pausedReason: null } : {}),
		};
		await tx
			.update(agentWebhooks)
			.set({
				url: next.url,
				secretEnc: next.secretEnc,
				lastStatus: next.lastStatus,
				lastAt: next.lastAt,
				failures: next.failures,
				allowPrivate: next.allowPrivate,
				pausedReason: next.pausedReason,
			})
			.where(eq(agentWebhooks.userId, user.id));
		await changed({
			change: "webhook_updated",
			moved,
			rotated: rotate,
			allowPrivate,
		});
		return { webhook: toWebhookDTO(next), secret: rotate ? fresh : null };
	});
}
