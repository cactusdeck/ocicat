import {
	CreateWebhookInput,
	formatTaskRef,
	PulsoError,
	UpdateWebhookInput,
	WEBHOOK_HISTORY,
	WEBHOOKS_PER_WORKSPACE,
	type WebhookDeliveryDTO,
	type WebhookDeliveryEvent,
	type WebhookDTO,
	type WebhookEvent,
} from "@cactusdeck/pulso-shared";
import { and, asc, count, desc, eq, inArray } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	comments,
	projects,
	statuses,
	taskAssignees,
	users,
	webhookEventDeliveries,
	webhooks,
	workspaces,
} from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { assertCan, assertNoToken, can } from "../policy";
import { recordAdminEvent } from "./adminEvents";
import { newWebhookSecret, type WebhookAddressCheck } from "./agents";
import { newOrderedId } from "./orderedId";
import { loadTaskFor } from "./taskReads";
import { parseInput } from "./validate";
import { WEBHOOK_RETRY_DELAYS_MS } from "./webhookQueue";
import { resolveWorkspace } from "./workspaces";

/**
 * Workspace webhooks (Integraciones → Webhooks): an admin of the workspace,
 * with a browser session, manages them. The secret is made here, stored only
 * encrypted and returned once (on creation and on `rotateSecret`). Sending is
 * the server's (`apps/server/src/webhooks.ts`); what to send is queued by
 * `webhookEvents.ts` and built here, at send time, by `buildWebhookBody`.
 */

type WebhookRow = typeof webhooks.$inferSelect;
type DeliveryRow = typeof webhookEventDeliveries.$inferSelect;

const webhookNotFound = () =>
	new PulsoError("not_found", {
		es: "No encontramos ese webhook",
		en: "We could not find that webhook",
	});
const deliveryNotFound = () =>
	new PulsoError("not_found", {
		es: "No encontramos esa entrega",
		en: "We could not find that delivery",
	});

function parseList(json: string | null): string[] | null {
	if (json === null) return null;
	try {
		const v: unknown = JSON.parse(json);
		return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
	} catch {
		return [];
	}
}

function toWebhookDTO(row: WebhookRow): WebhookDTO {
	return {
		id: row.id,
		url: row.url,
		events: (parseList(row.events) ?? []) as WebhookEvent[],
		projectIds: parseList(row.projectIds),
		active: row.active,
		pausedReason: row.pausedReason,
		allowPrivate: row.allowPrivate,
		lastStatus: row.lastStatus,
		lastAt: row.lastAt,
		createdBy: row.createdBy,
		createdAt: row.createdAt,
	};
}

export function toWebhookDeliveryDTO(row: DeliveryRow): WebhookDeliveryDTO {
	return {
		id: row.id,
		event: row.event as WebhookDeliveryEvent,
		state: row.state,
		attempt: row.attempt,
		status: row.status,
		durationMs: row.durationMs,
		createdAt: row.createdAt,
		lastAt: row.lastAt,
	};
}

/** Administering a workspace's webhooks: never with a token; a member is refused, an outsider learns nothing. */
async function assertManages(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	db: DbOrTx = ctx.db,
): Promise<void> {
	assertNoToken(actor);
	await assertCan(
		ctx,
		actor,
		"workspace.manage",
		{
			type: "workspace",
			workspaceId,
		},
		db,
	);
}

/** The webhook, once `actor` is known to administer its workspace; anyone else sees "not found" or "forbidden" as for the workspace. */
async function loadManaged(
	ctx: Ctx,
	actor: Actor,
	id: string,
	db: DbOrTx = ctx.db,
): Promise<WebhookRow> {
	assertNoToken(actor);
	const [row] = await db
		.select()
		.from(webhooks)
		.where(eq(webhooks.id, id))
		.limit(1);
	if (!row) throw webhookNotFound();
	try {
		await assertManages(ctx, actor, row.workspaceId, db);
	} catch (e) {
		if (e instanceof PulsoError && e.code === "not_found")
			throw webhookNotFound();
		throw e;
	}
	return row;
}

const runsInstance = (ctx: Ctx, actor: Actor, db: DbOrTx) =>
	can(ctx, actor, "instance.manage", { type: "instance" }, db);

/**
 * The "local network" mark opens the server's own network: only an
 * installation admin puts it on an address. Keeping the mark on the same
 * address, or taking it off, is anyone's who manages the webhook.
 */
async function assertMayMark(
	ctx: Ctx,
	actor: Actor,
	mark: boolean,
	kept: boolean,
	db: DbOrTx,
): Promise<void> {
	if (!mark || kept) return;
	if (await runsInstance(ctx, actor, db)) return;
	throw new PulsoError(
		"forbidden",
		{
			es: "Solo quien administra la instalación puede marcar una dirección como red local",
			en: "Only an installation administrator can mark an address as local network",
		},
		{ field: "allowPrivate" },
	);
}

async function assertProjectsOf(
	db: DbOrTx,
	workspaceId: string,
	projectIds: string[] | null | undefined,
): Promise<void> {
	if (!projectIds) return;
	const found = await db
		.select({ id: projects.id })
		.from(projects)
		.where(
			and(
				eq(projects.workspaceId, workspaceId),
				inArray(projects.id, projectIds),
			),
		);
	if (found.length !== projectIds.length)
		throw new PulsoError(
			"validation",
			{
				es: "Alguno de esos proyectos no es de este espacio",
				en: "One of those projects is not in this workspace",
			},
			{ field: "projectIds" },
		);
}

async function checkAddressOf(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	url: string,
	allowPrivate: boolean,
	checkAddress: WebhookAddressCheck | undefined,
): Promise<void> {
	if (!checkAddress) return;
	// Name resolution is slow I/O: done before the transaction, never inside.
	await checkAddress(url, allowPrivate, {
		subject: `espacio ${workspaceId}`,
		detailed: await runsInstance(ctx, actor, ctx.db),
	});
}

export async function listWebhooks(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
): Promise<WebhookDTO[]> {
	assertNoToken(actor);
	const ws = await resolveWorkspace(ctx.db, workspace);
	await assertManages(ctx, actor, ws.id);
	const rows = await ctx.db
		.select()
		.from(webhooks)
		.where(eq(webhooks.workspaceId, ws.id))
		.orderBy(asc(webhooks.createdAt), asc(webhooks.id));
	return rows.map(toWebhookDTO);
}

/**
 * Creates a webhook (at most `WEBHOOKS_PER_WORKSPACE` per workspace) and
 * returns it with its secret, the only time the secret is shown.
 * `checkAddress` (the server's) refuses before anything is written an address
 * the sender would refuse.
 */
export async function createWebhook(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
	input: CreateWebhookInput,
	checkAddress?: WebhookAddressCheck,
): Promise<{ webhook: WebhookDTO; secret: string }> {
	assertNoToken(actor);
	const ws = await resolveWorkspace(ctx.db, workspace);
	await assertManages(ctx, actor, ws.id);
	const data = parseInput(CreateWebhookInput, input);
	const allowPrivate = data.allowPrivate ?? false;
	await assertMayMark(ctx, actor, allowPrivate, false, ctx.db);
	await assertProjectsOf(ctx.db, ws.id, data.projectIds);
	await checkAddressOf(ctx, actor, ws.id, data.url, allowPrivate, checkAddress);
	// Encryption is slow and may touch disk: done before the transaction.
	const secret = newWebhookSecret(ctx);
	const secretEnc = await ctx.secrets.encrypt(secret);
	return runTx(ctx, async (tx) => {
		await assertManages(ctx, actor, ws.id, tx);
		await assertMayMark(ctx, actor, allowPrivate, false, tx);
		await assertProjectsOf(tx, ws.id, data.projectIds);
		const [n] = await tx
			.select({ n: count() })
			.from(webhooks)
			.where(eq(webhooks.workspaceId, ws.id));
		if ((n?.n ?? 0) >= WEBHOOKS_PER_WORKSPACE)
			throw new PulsoError(
				"validation",
				{
					es: `Un espacio puede tener como máximo ${WEBHOOKS_PER_WORKSPACE} webhooks`,
					en: `A workspace can have at most ${WEBHOOKS_PER_WORKSPACE} webhooks`,
				},
				{ field: "url", max: WEBHOOKS_PER_WORKSPACE },
			);
		const row: WebhookRow = {
			id: ctx.newId(),
			workspaceId: ws.id,
			url: data.url,
			events: JSON.stringify(data.events),
			projectIds: data.projectIds ? JSON.stringify(data.projectIds) : null,
			active: true,
			allowPrivate,
			secretEnc,
			failures: 0,
			pausedReason: null,
			lastStatus: null,
			lastAt: null,
			createdBy: actor.kind === "user" ? actor.userId : null,
			createdAt: ctx.now(),
		};
		await tx.insert(webhooks).values(row);
		// Never the address: it may carry a key of the receiver's.
		await recordAdminEvent(ctx, tx, actor, {
			kind: "integration.changed",
			workspaceId: ws.id,
			projectId: null,
			targetId: row.id,
			data: { integration: "webhook", change: "created" },
		});
		return { webhook: toWebhookDTO(row), secret };
	});
}

/**
 * Changes a webhook. A new address keeps the secret, forgets the last status
 * and takes the "local network" mark from the input only. `active: false`
 * pauses; `active: true` (or a new address, or a change of the mark) starts
 * it again and clears a pause Pulso made. `rotateSecret` returns the new
 * secret (once) and ends a pause for an unreadable secret. Pending deliveries
 * are signed with whatever secret is current when they go out.
 */
export async function updateWebhook(
	ctx: Ctx,
	actor: Actor,
	id: string,
	input: UpdateWebhookInput,
	checkAddress?: WebhookAddressCheck,
): Promise<{ webhook: WebhookDTO; secret?: string }> {
	const before = await loadManaged(ctx, actor, id);
	const data = parseInput(UpdateWebhookInput, input);
	const markAfter = (current: WebhookRow) => {
		const moved = data.url !== undefined && data.url !== current.url;
		return moved
			? (data.allowPrivate ?? false)
			: (data.allowPrivate ?? current.allowPrivate);
	};
	const keptMark = (current: WebhookRow) =>
		(data.url === undefined || data.url === current.url) &&
		current.allowPrivate;
	await assertMayMark(ctx, actor, markAfter(before), keptMark(before), ctx.db);
	if (data.projectIds !== undefined)
		await assertProjectsOf(ctx.db, before.workspaceId, data.projectIds);
	if (
		(data.url !== undefined && data.url !== before.url) ||
		markAfter(before) !== before.allowPrivate
	)
		await checkAddressOf(
			ctx,
			actor,
			before.workspaceId,
			data.url ?? before.url,
			markAfter(before),
			checkAddress,
		);
	const fresh = data.rotateSecret ? newWebhookSecret(ctx) : null;
	const freshEnc = fresh === null ? null : await ctx.secrets.encrypt(fresh);
	return runTx(ctx, async (tx) => {
		const current = await loadManaged(ctx, actor, id, tx);
		const allowPrivate = markAfter(current);
		await assertMayMark(ctx, actor, allowPrivate, keptMark(current), tx);
		if (data.projectIds !== undefined)
			await assertProjectsOf(tx, current.workspaceId, data.projectIds);
		const moved = data.url !== undefined && data.url !== current.url;
		const restart =
			moved || data.active === true || allowPrivate !== current.allowPrivate;
		const next: WebhookRow = {
			...current,
			url: data.url ?? current.url,
			events:
				data.events !== undefined
					? JSON.stringify(data.events)
					: current.events,
			projectIds:
				data.projectIds !== undefined
					? data.projectIds === null
						? null
						: JSON.stringify(data.projectIds)
					: current.projectIds,
			active: data.active ?? current.active,
			allowPrivate,
			secretEnc: freshEnc ?? current.secretEnc,
			...(moved ? { lastStatus: null, lastAt: null } : {}),
			...(restart ? { failures: 0, pausedReason: null } : {}),
			...(freshEnc !== null && current.pausedReason === "secret"
				? { pausedReason: null }
				: {}),
		};
		await tx
			.update(webhooks)
			.set({
				url: next.url,
				events: next.events,
				projectIds: next.projectIds,
				active: next.active,
				allowPrivate: next.allowPrivate,
				secretEnc: next.secretEnc,
				lastStatus: next.lastStatus,
				lastAt: next.lastAt,
				failures: next.failures,
				pausedReason: next.pausedReason,
			})
			.where(eq(webhooks.id, current.id));
		await recordAdminEvent(ctx, tx, actor, {
			kind: "integration.changed",
			workspaceId: current.workspaceId,
			projectId: null,
			targetId: current.id,
			data: {
				integration: "webhook",
				change: "updated",
				moved,
				rotated: freshEnc !== null,
				active: next.active,
			},
		});
		return {
			webhook: toWebhookDTO(next),
			...(fresh !== null ? { secret: fresh } : {}),
		};
	});
}

/** Deletes a webhook and, with it, its history and what was waiting to go out. */
export async function deleteWebhook(
	ctx: Ctx,
	actor: Actor,
	id: string,
): Promise<void> {
	await loadManaged(ctx, actor, id);
	await runTx(ctx, async (tx) => {
		const row = await loadManaged(ctx, actor, id, tx);
		await tx.delete(webhooks).where(eq(webhooks.id, row.id));
		await recordAdminEvent(ctx, tx, actor, {
			kind: "integration.changed",
			workspaceId: row.workspaceId,
			projectId: null,
			targetId: row.id,
			data: { integration: "webhook", change: "deleted" },
		});
	});
}

/**
 * A manual delivery ("Probar", "Reenviar"): the server sends it at once
 * (`deliverNow`). It is due a minute from now so the delivery loop does not
 * send it at the same moment; if the server stops before sending, the loop
 * sends it then.
 */
async function insertManual(
	ctx: Ctx,
	actor: Actor,
	row: Omit<
		DeliveryRow,
		| "id"
		| "attempt"
		| "nextAt"
		| "state"
		| "status"
		| "durationMs"
		| "createdAt"
		| "lastAt"
		| "actorId"
	>,
): Promise<string> {
	const now = ctx.now();
	const id = newOrderedId(ctx);
	await runTx(ctx, async (tx) => {
		await loadManaged(ctx, actor, row.webhookId, tx);
		await tx.insert(webhookEventDeliveries).values({
			...row,
			id,
			actorId: actor.kind === "user" ? actor.userId : null,
			attempt: 0,
			nextAt: now + (WEBHOOK_RETRY_DELAYS_MS[0] ?? 60_000),
			state: "pending",
			createdAt: now,
		});
	});
	return id;
}

/** Queues a `ping` for "Probar" (also on a paused webhook) and returns the delivery's id; the server sends it at once. */
export async function pingWebhook(
	ctx: Ctx,
	actor: Actor,
	id: string,
): Promise<string> {
	const hook = await loadManaged(ctx, actor, id);
	return insertManual(ctx, actor, {
		webhookId: hook.id,
		eventId: ctx.newId(),
		event: "ping",
		workspaceId: hook.workspaceId,
		projectId: null,
		taskId: null,
		commentId: null,
		changes: null,
		at: ctx.now(),
	});
}

/** The last `WEBHOOK_HISTORY` deliveries, newest first: state, status and duration, never a body. */
export async function listWebhookDeliveries(
	ctx: Ctx,
	actor: Actor,
	id: string,
): Promise<WebhookDeliveryDTO[]> {
	const hook = await loadManaged(ctx, actor, id);
	const rows = await ctx.db
		.select()
		.from(webhookEventDeliveries)
		.where(eq(webhookEventDeliveries.webhookId, hook.id))
		.orderBy(
			desc(webhookEventDeliveries.createdAt),
			desc(webhookEventDeliveries.id),
		)
		.limit(WEBHOOK_HISTORY);
	return rows.map(toWebhookDeliveryDTO);
}

/**
 * "Reenviar": a new delivery of the same event (same body `id`, same
 * references; the body is built again when it goes out). Returns its id; the
 * server sends it at once. One still waiting cannot be sent twice.
 */
export async function redeliver(
	ctx: Ctx,
	actor: Actor,
	deliveryId: string,
): Promise<string> {
	assertNoToken(actor);
	const [row] = await ctx.db
		.select()
		.from(webhookEventDeliveries)
		.where(eq(webhookEventDeliveries.id, deliveryId))
		.limit(1);
	if (!row) throw deliveryNotFound();
	try {
		await loadManaged(ctx, actor, row.webhookId);
	} catch (e) {
		if (e instanceof PulsoError && e.code === "not_found")
			throw deliveryNotFound();
		throw e;
	}
	if (row.state === "pending")
		throw new PulsoError("conflict", {
			es: "Esa entrega todavía está pendiente; espera a que termine",
			en: "That delivery is still pending; wait for it to finish",
		});
	return insertManual(ctx, actor, {
		webhookId: row.webhookId,
		eventId: row.eventId,
		event: row.event,
		workspaceId: row.workspaceId,
		projectId: row.projectId,
		taskId: row.taskId,
		commentId: row.commentId,
		changes: row.changes,
		at: row.at,
	});
}

/** A delivery as its history row shows it (`null` when gone). */
export async function webhookDeliveryById(
	ctx: Ctx,
	deliveryId: string,
): Promise<WebhookDeliveryDTO | null> {
	const [row] = await ctx.db
		.select()
		.from(webhookEventDeliveries)
		.where(eq(webhookEventDeliveries.id, deliveryId))
		.limit(1);
	return row ? toWebhookDeliveryDTO(row) : null;
}

type BodyActor = { id: string; name: string; kind: "person" | "agent" } | null;

async function actorOf(db: DbOrTx, actorId: string | null): Promise<BodyActor> {
	if (actorId === null) return null;
	const [u] = await db
		.select({ id: users.id, name: users.name, kind: users.kind })
		.from(users)
		.where(eq(users.id, actorId))
		.limit(1);
	return u ? { id: u.id, name: u.name, kind: u.kind } : null;
}

/**
 * The JSON body of a delivery, built now with the permissions of the person
 * who created the webhook: `{ id, event, at, workspaceId, projectId, actor,
 * task?, changes?, comment? }`, never a description or a comment's text.
 * `null` (the delivery is skipped) when that person is gone, disabled or can
 * no longer read the task, when the task or comment no longer exists (a task
 * in the trash only for `task.deleted`), or when the task's project is no
 * longer among the webhook's projects.
 */
export async function buildWebhookBody(
	ctx: Ctx,
	delivery: DeliveryRow,
): Promise<Record<string, unknown> | null> {
	const db = ctx.db;
	const [hook] = await db
		.select()
		.from(webhooks)
		.where(eq(webhooks.id, delivery.webhookId))
		.limit(1);
	if (!hook?.createdBy) return null;
	const [creator] = await db
		.select({ id: users.id, disabledAt: users.disabledAt })
		.from(users)
		.where(eq(users.id, hook.createdBy))
		.limit(1);
	if (!creator || creator.disabledAt !== null) return null;
	const reader: Actor = { kind: "user", userId: creator.id, via: "web" };
	const base = {
		id: delivery.eventId,
		event: delivery.event,
		at: delivery.at,
		workspaceId: hook.workspaceId,
	};
	if (delivery.event === "ping") {
		if (
			!(await can(ctx, reader, "workspace.read", {
				type: "workspace",
				workspaceId: hook.workspaceId,
			}))
		)
			return null;
		return {
			...base,
			projectId: null,
			actor: await actorOf(db, delivery.actorId),
		};
	}
	if (delivery.taskId === null) return null;
	let loaded: Awaited<ReturnType<typeof loadTaskFor>>;
	try {
		loaded = await loadTaskFor(
			ctx,
			reader,
			delivery.taskId,
			"project.read",
			db,
			{ includeDeleted: delivery.event === "task.deleted" },
		);
	} catch (e) {
		if (e instanceof PulsoError) return null;
		throw e;
	}
	const { task, project } = loaded;
	if (project.workspaceId !== hook.workspaceId) return null;
	const only = parseList(hook.projectIds);
	if (only !== null && !only.includes(project.id)) return null;
	const [ws] = await db
		.select({ slug: workspaces.slug })
		.from(workspaces)
		.where(eq(workspaces.id, hook.workspaceId))
		.limit(1);
	const [status] = await db
		.select({
			id: statuses.id,
			name: statuses.name,
			category: statuses.category,
		})
		.from(statuses)
		.where(eq(statuses.id, task.statusId))
		.limit(1);
	const assignees = await db
		.select({ userId: taskAssignees.userId })
		.from(taskAssignees)
		.where(eq(taskAssignees.taskId, task.id))
		.orderBy(asc(taskAssignees.createdAt), asc(taskAssignees.userId));
	const ref = formatTaskRef(project.key, task.number);
	const url = `${ctx.publicUrl}/w/${encodeURIComponent(ws?.slug ?? "")}/t/${encodeURIComponent(ref)}`;
	const body: Record<string, unknown> = {
		...base,
		projectId: project.id,
		actor: await actorOf(db, delivery.actorId),
		task: {
			id: task.id,
			ref,
			title: task.title,
			url,
			status: status ?? null,
			priority: task.priority,
			assigneeIds: assignees.map((a) => a.userId),
		},
	};
	if (delivery.event === "task.updated")
		body.changes = parseList(delivery.changes) ?? [];
	if (delivery.event === "comment.created") {
		if (delivery.commentId === null) return null;
		const [comment] = await db
			.select({ id: comments.id })
			.from(comments)
			.where(
				and(eq(comments.id, delivery.commentId), eq(comments.taskId, task.id)),
			)
			.limit(1);
		if (!comment) return null;
		body.comment = {
			id: comment.id,
			url: `${url}#comment-${comment.id}`,
		};
	}
	return body;
}
