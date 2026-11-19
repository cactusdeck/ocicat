import type {
	TaskEventKind,
	WebhookChange,
	WebhookEvent,
} from "@cactusdeck/pulso-shared";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	projects,
	tasks,
	webhookEventDeliveries,
	webhooks,
} from "../db/schema";
import type { Tx } from "../db/types";
import type { EventInput } from "./events";
import { newOrderedId } from "./orderedId";

/**
 * The emitting side of workspace webhooks: history written in a transaction
 * becomes rows of `webhook_event_deliveries` in that same transaction (so a
 * rollback, also a savepoint's, takes them back). Only references are stored;
 * the body is built when it is sent (`buildWebhookBody`).
 */

export interface WebhookEmit {
	event: WebhookEvent;
	projectId: string;
	taskId?: string;
	commentId?: string;
	/** `task.updated` only: the fields that changed. */
	changes?: string[];
}

/** What `task.updated` names for each history kind; kinds missing here name nothing. */
const CHANGE_OF: Partial<Record<TaskEventKind, WebhookChange>> = {
	title: "title",
	description: "description",
	status: "status",
	priority: "priority",
	estimate: "estimate",
	start_date: "start_date",
	due_date: "due_date",
	parent: "parent",
	type: "type",
	epic: "epic",
	cycle: "cycle",
	milestone: "milestone",
	field: "fields",
	assignee_added: "assignees",
	assignee_removed: "assignees",
	primary_assignee: "assignees",
	label_added: "labels",
	label_removed: "labels",
	relation_added: "relations",
	relation_removed: "relations",
	attachment_added: "attachments",
	attachment_removed: "attachments",
	link_added: "links",
	link_state: "links",
};

type TaskEmit = Omit<WebhookEmit, "projectId" | "taskId">;

/**
 * The webhook events one task's history means: `created` → `task.created`
 * (and no `task.updated` beside it), `deleted`, `restored`, a new comment →
 * `comment.created`, `status` → `task.status_changed` plus `task.updated`,
 * every other change → one `task.updated` naming all the fields. A removed
 * comment (an undo) means nothing.
 */
export function webhookEventsOf(events: EventInput[]): TaskEmit[] {
	const out: TaskEmit[] = [];
	const changes: string[] = [];
	let created = false;
	let statusChanged = false;
	for (const e of events) {
		switch (e.kind) {
			case "created":
				created = true;
				out.push({ event: "task.created" });
				break;
			case "deleted":
				out.push({ event: "task.deleted" });
				break;
			case "restored":
				out.push({ event: "task.restored" });
				break;
			case "comment_added":
				if (typeof e.data.commentId === "string" && !("undoOf" in e.data))
					out.push({ event: "comment.created", commentId: e.data.commentId });
				break;
			case "comment_removed":
				break;
			default: {
				if (e.kind === "status" && !statusChanged) {
					statusChanged = true;
					out.push({ event: "task.status_changed" });
				}
				const name = CHANGE_OF[e.kind];
				if (name && !changes.includes(name)) changes.push(name);
			}
		}
	}
	if (!created && changes.length > 0)
		out.push({ event: "task.updated", changes });
	return out;
}

type HookRow = Pick<
	typeof webhooks.$inferSelect,
	"id" | "workspaceId" | "events" | "projectIds"
>;

const HOOK_COLUMNS = {
	id: webhooks.id,
	workspaceId: webhooks.workspaceId,
	events: webhooks.events,
	projectIds: webhooks.projectIds,
};

/** Only webhooks that send: on, and not stopped by Pulso. */
const sending = and(eq(webhooks.active, true), isNull(webhooks.pausedReason));

function parseList(json: string | null): string[] | null {
	if (json === null) return null;
	try {
		const v: unknown = JSON.parse(json);
		return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
	} catch {
		return [];
	}
}

function wants(hook: HookRow, emit: WebhookEmit): boolean {
	if (!(parseList(hook.events) ?? []).includes(emit.event)) return false;
	const only = parseList(hook.projectIds);
	return only === null || only.includes(emit.projectId);
}

/**
 * What this transaction already queued, so a task gets at most one
 * `task.updated` per webhook and transaction (and none after its
 * `task.created`). Keyed by the transaction object: it dies with it, and a
 * savepoint has its own (its rows may be rolled back on their own).
 */
type Queued = {
	updated: Map<string, { id: string; changes: string[] }>;
	created: Set<string>;
};
const queuedIn = new WeakMap<object, Queued>();

function queuedOf(tx: Tx): Queued {
	let q = queuedIn.get(tx);
	if (!q) {
		q = { updated: new Map(), created: new Set() };
		queuedIn.set(tx, q);
	}
	return q;
}

const CHUNK = 500;

async function enqueue(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	workspaceId: string,
	hooks: HookRow[],
	emits: WebhookEmit[],
): Promise<void> {
	const now = ctx.now();
	const actorId = actor.kind === "user" ? actor.userId : null;
	const queued = queuedOf(tx);
	const rows: (typeof webhookEventDeliveries.$inferInsert)[] = [];
	for (const emit of emits)
		for (const hook of hooks) {
			if (hook.workspaceId !== workspaceId || !wants(hook, emit)) continue;
			const key = `${hook.id}\u0000${emit.taskId ?? ""}`;
			if (emit.event === "task.updated" && emit.taskId) {
				if (queued.created.has(key)) continue;
				const before = queued.updated.get(key);
				if (before) {
					const changes = [...before.changes];
					for (const c of emit.changes ?? [])
						if (!changes.includes(c)) changes.push(c);
					const merged = await tx
						.update(webhookEventDeliveries)
						.set({ changes: JSON.stringify(changes), at: now })
						.where(
							and(
								eq(webhookEventDeliveries.id, before.id),
								eq(webhookEventDeliveries.state, "pending"),
								eq(webhookEventDeliveries.attempt, 0),
							),
						)
						.returning({ id: webhookEventDeliveries.id });
					if (merged.length > 0) {
						before.changes = changes;
						continue;
					}
				}
			}
			const id = newOrderedId(ctx);
			if (emit.event === "task.created") queued.created.add(key);
			if (emit.event === "task.updated" && emit.taskId)
				queued.updated.set(key, { id, changes: [...(emit.changes ?? [])] });
			rows.push({
				id,
				webhookId: hook.id,
				eventId: ctx.newId(),
				event: emit.event,
				workspaceId,
				projectId: emit.projectId,
				taskId: emit.taskId ?? null,
				commentId: emit.commentId ?? null,
				actorId,
				changes:
					emit.event === "task.updated"
						? JSON.stringify(emit.changes ?? [])
						: null,
				at: now,
				attempt: 0,
				nextAt: now,
				state: "pending",
				createdAt: now,
			});
		}
	for (let i = 0; i < rows.length; i += CHUNK)
		await tx.insert(webhookEventDeliveries).values(rows.slice(i, i + CHUNK));
}

/**
 * Queues `events` of one workspace for its webhooks that are on and want them
 * (event and project filters), inside `tx`. Several `task.updated` of one task
 * in one transaction join one delivery (their `changes` are merged).
 */
export async function emitWebhookEvents(
	ctx: Ctx,
	tx: Tx,
	workspaceId: string,
	events: WebhookEmit[],
	actor: Actor,
): Promise<void> {
	if (events.length === 0) return;
	const hooks = await tx
		.select(HOOK_COLUMNS)
		.from(webhooks)
		.where(and(eq(webhooks.workspaceId, workspaceId), sending));
	if (hooks.length === 0) return;
	await enqueue(ctx, tx, actor, workspaceId, hooks, events);
}

/**
 * Called by `recordTaskEvents` for the history it just wrote: one query finds
 * the tasks' projects and the sending webhooks of their workspaces; with none
 * (the usual case) nothing else happens.
 */
export async function queueTaskWebhooks(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	entries: { taskId: string; events: EventInput[] }[],
): Promise<void> {
	const byTask = new Map<string, EventInput[]>();
	for (const entry of entries) {
		if (entry.events.length === 0) continue;
		const list = byTask.get(entry.taskId) ?? [];
		list.push(...entry.events);
		byTask.set(entry.taskId, list);
	}
	const meaning = new Map<string, TaskEmit[]>();
	for (const [taskId, events] of byTask) {
		const emits = webhookEventsOf(events);
		if (emits.length > 0) meaning.set(taskId, emits);
	}
	if (meaning.size === 0) return;
	const ids = [...meaning.keys()];
	const found: {
		taskId: string;
		projectId: string;
		hook: HookRow;
	}[] = [];
	for (let i = 0; i < ids.length; i += CHUNK)
		found.push(
			...(await tx
				.select({
					taskId: tasks.id,
					projectId: tasks.projectId,
					hook: HOOK_COLUMNS,
				})
				.from(tasks)
				.innerJoin(projects, eq(projects.id, tasks.projectId))
				.innerJoin(webhooks, eq(webhooks.workspaceId, projects.workspaceId))
				.where(and(inArray(tasks.id, ids.slice(i, i + CHUNK)), sending))),
		);
	if (found.length === 0) return;
	type Group = {
		hooks: Map<string, HookRow>;
		emits: WebhookEmit[];
		tasks: Set<string>;
	};
	const byWorkspace = new Map<string, Group>();
	for (const f of found) {
		const ws: Group = byWorkspace.get(f.hook.workspaceId) ?? {
			hooks: new Map(),
			emits: [],
			tasks: new Set(),
		};
		ws.hooks.set(f.hook.id, f.hook);
		if (!ws.tasks.has(f.taskId)) {
			ws.tasks.add(f.taskId);
			for (const e of meaning.get(f.taskId) ?? [])
				ws.emits.push({ ...e, projectId: f.projectId, taskId: f.taskId });
		}
		byWorkspace.set(f.hook.workspaceId, ws);
	}
	for (const [workspaceId, ws] of byWorkspace)
		await enqueue(
			ctx,
			tx,
			actor,
			workspaceId,
			[...ws.hooks.values()],
			ws.emits,
		);
}
