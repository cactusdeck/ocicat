import {
	Priority,
	PulsoError,
	RELATION_TYPES,
	TASK_TYPES,
	UNDOABLE_EVENT_KINDS,
	WEBHOOK_EVENTS,
} from "@cactusdeck/pulso-shared";
import { and, asc, desc, eq, isNotNull, isNull, notLike } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	commentReactions,
	comments,
	customFieldOptions,
	statuses,
	taskAssignees,
	taskClaims,
	taskEvents,
	taskFieldValues,
	taskLabels,
	taskRelations,
	tasks,
	webhookDeliveries,
	webhookEventDeliveries,
} from "../db/schema";
import { afterCommitIdle } from "../db/tx";
import type { AfterCommitEvent } from "../extensions";
import { createAgent } from "../services/agents";
import { claimTask } from "../services/agentWork";
import {
	createComment,
	setReaction,
	updateComment,
} from "../services/comments";
import {
	createCustomField,
	deleteCustomField,
	updateCustomField,
} from "../services/customFields";
import { closeCycle, createCycle } from "../services/cycles";
import type { TaskEventsEntry } from "../services/events";
import { createLabel, deleteLabel } from "../services/labels";
import { updateMember } from "../services/members";
import { createMilestone, updateMilestone } from "../services/milestones";
import {
	createProject,
	setProjectAccess,
	setProjectArchived,
} from "../services/projects";
import { addRelation, removeRelation } from "../services/relations";
import { deleteStatus } from "../services/statuses";
import {
	createTask,
	deleteTask,
	restoreTask,
	updateTask,
} from "../services/tasks";
import { createWebhook } from "../services/webhooks";
import {
	expectDefined,
	makeAgentWebhook,
	seedMembership,
	seedSetup,
	seedUser,
} from "./fixtures";
import { createTestCtx, type TestCtx } from "./harness";
import { legacyUndoEvent } from "./undoLegacy";

// The equivalence battery of the session undo (E3-04b): a seeded world where an
// agent (two tokens, one session) changes every undoable kind and Ana, on the
// web, changes the same things after it; then `dumpUndoState` takes what an
// undo may touch, normalized so that two worlds built from the same seed
// compare equal. Only public services write the world (plus the fixtures for
// people and an agent's webhook); the clock moves 1 ms per operation.

type UndoableKind = (typeof UNDOABLE_EVENT_KINDS)[number];

/** Who undoes the whole session in a world (C11). */
export type SessionUndoer = "token" | "owner" | "admin";

export interface BatteryWorld {
	ctx: TestCtx;
	seed: number;
	size: number;
	workspaceId: string;
	sessionId: string;
	/** The actor `undoSession` runs as in this world, and who that is. */
	sessionUndoer: Actor;
	undoer: SessionUndoer;
	/** The first token of the session: `undoEvent` runs as it (C11). */
	token1: Actor;
	/** The newest event of the session (it may be the second token's, or undone). */
	newestEventId: string | null;
	/** Whether the owner was left with read access only (C11). */
	ownerReadOnly: boolean;
	/** What each step did: the positive control omits one that worked. */
	log: { step: number; who: string; op: string; ok: boolean }[];
}

/** Everything an undo may change, normalized (see `dumpUndoState`). */
export interface UndoDump {
	tables: Record<string, unknown[]>;
	batches: unknown[];
	listener: unknown[];
}

const SESSION = "S1";
const TODAY = "2026-01-01";
const ID_DIGITS = 8;

/** Per world: the first `b-<n>` the undo may make, what the listener heard, the live batches. */
const worlds = new WeakMap<
	object,
	{ firstNew: number; heard: AfterCommitEvent[]; batches: unknown[][] }
>();

/** A small seeded PRNG (mulberry32): the same seed, the same world. */
function prng(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

const web = (userId: string): Actor => ({ kind: "user", userId, via: "web" });

const tokenOf = (
	userId: string,
	workspaceId: string,
	id: string,
	clientName: string,
): Actor => ({
	kind: "user",
	userId,
	via: "mcp",
	agentSessionId: SESSION,
	token: {
		id,
		workspaceId,
		scope: "write",
		projectIds: null,
		clientName,
		name: clientName,
	},
});

type TaskPick = { id: string; projectId: string; type: string };

/**
 * Builds the world of `seed` with `size` generator steps. `omit` skips one
 * step (the clock still moves), for the positive control.
 */
export async function buildBatteryWorld(
	seed: number,
	size: number,
	opts: { omit?: number } = {},
): Promise<BatteryWorld> {
	let next = 0;
	const ctx = await createTestCtx({
		newId: () => {
			next += 1;
			return `b-${pad(next, ID_DIGITS)}`;
		},
	});
	const rand = prng(seed);
	const pick = <T>(list: readonly T[]): T | undefined =>
		list.length === 0 ? undefined : list[Math.floor(rand() * list.length)];
	const chance = (p: number) => rand() < p;
	const tick = () => ctx.advance(1);

	// People: Ana administers; Olga owns the agent session; Carol is a member;
	// Bot is an agent with a webhook (wake-ups).
	const { user: anaUser, workspace } = await seedSetup(ctx);
	const ws = workspace.id;
	const person = async (name: string) => {
		const id = ctx.newId();
		const user = await seedUser(ctx, {
			id,
			name,
			email: `${name.toLowerCase()}@equipo.com`,
		});
		await seedMembership(ctx, { workspaceId: ws, userId: id });
		return user.id;
	};
	const ana = anaUser.id;
	const olga = await person("Olga");
	const carol = await person("Carol");
	const admin = web(ana);
	const bot = (
		await createAgent(
			ctx,
			{ kind: "user", userId: ana, via: "web", sessionId: "s" },
			{ workspaceId: ws, name: "Bot" },
		)
	).id;
	await makeAgentWebhook(ctx, { userId: bot });
	const people = [ana, olga, carol, bot];
	await createWebhook(ctx, admin, ws, {
		url: "https://hooks.example.com/pulso",
		events: [...WEBHOOK_EVENTS],
	});
	const p1 = await createProject(ctx, admin, ws, { name: "Uno", key: "UNO" });
	const p2 = await createProject(ctx, admin, ws, { name: "Dos", key: "DOS" });
	const labelIds: string[] = [];
	for (const name of ["bug", "ux", "api", "docs"])
		labelIds.push(
			(await createLabel(ctx, admin, ws, { name, color: "blue" })).id,
		);
	const fields = [
		await createCustomField(ctx, admin, p1.id, { name: "Texto", kind: "text" }),
		await createCustomField(ctx, admin, p1.id, {
			name: "Puntos",
			kind: "number",
		}),
		await createCustomField(ctx, admin, p1.id, { name: "Día", kind: "date" }),
		await createCustomField(ctx, admin, p1.id, {
			name: "Equipo",
			kind: "select",
			options: [{ name: "Rojo" }, { name: "Verde" }, { name: "Azul" }],
		}),
		await createCustomField(ctx, admin, p1.id, {
			name: "Revisa",
			kind: "person",
		}),
	];
	const cycleIds = [
		(
			await createCycle(
				ctx,
				admin,
				p1.id,
				{ name: "C1", startDate: "2026-01-01", endDate: "2026-01-14" },
				{ today: TODAY },
			)
		).id,
		(
			await createCycle(
				ctx,
				admin,
				p1.id,
				{ name: "C2", startDate: "2026-01-15", endDate: "2026-01-28" },
				{ today: TODAY },
			)
		).id,
	];
	const milestoneIds = [
		(await createMilestone(ctx, admin, ws, { name: "M1" })).id,
		(await createMilestone(ctx, admin, ws, { name: "M2" })).id,
	];
	// Ana's tasks, two epics among them.
	for (const [i, project] of [p1, p1, p1, p1, p1, p2, p2, p2].entries())
		await createTask(ctx, admin, {
			projectId: project.id,
			title: `Tarea ${i}`,
			type: i === 0 || i === 5 ? "epic" : "task",
		});

	const token1 = tokenOf(olga, ws, "tok-1", "Claude");
	const token2 = tokenOf(olga, ws, "tok-2", "Codex");
	const ownerWeb = web(olga);

	// Reads that only choose what to change.
	const liveTasks = async (): Promise<TaskPick[]> =>
		ctx.db
			.select({ id: tasks.id, projectId: tasks.projectId, type: tasks.type })
			.from(tasks)
			.where(isNull(tasks.deletedAt))
			.orderBy(asc(tasks.id));
	const task = async () => pick(await liveTasks());
	/** A live task, preferably one with something for `kind` to take away. */
	const targetFor = async (kind: UndoableKind) => {
		let having: string[] | null = null;
		if (kind === "label_removed")
			having = (
				await ctx.db.select({ id: taskLabels.taskId }).from(taskLabels)
			).map((r) => r.id);
		else if (kind === "assignee_removed" || kind === "primary_assignee")
			having = (
				await ctx.db.select({ id: taskAssignees.taskId }).from(taskAssignees)
			).map((r) => r.id);
		else if (kind === "relation_removed")
			having = (await ctx.db.select().from(taskRelations)).flatMap((r) => [
				r.fromTaskId,
				r.toTaskId,
			]);
		const live = await liveTasks();
		const some = having ? live.filter((t) => having.includes(t.id)) : [];
		return pick(some.length > 0 ? some : live);
	};
	const sameProject = async (t: TaskPick) =>
		(await liveTasks()).filter(
			(o) => o.projectId === t.projectId && o.id !== t.id,
		);
	const current = async (taskId: string) =>
		(await ctx.db.select().from(tasks).where(eq(tasks.id, taskId)))[0];
	const statusesOf = async (projectId: string) =>
		ctx.db
			.select({ id: statuses.id })
			.from(statuses)
			.where(eq(statuses.projectId, projectId))
			.orderBy(asc(statuses.position), asc(statuses.id));
	const sessionEvents = async (tokenId?: string) =>
		(
			await ctx.db
				.select()
				.from(taskEvents)
				.where(
					and(
						eq(taskEvents.agentSessionId, SESSION),
						notLike(taskEvents.data, '%"undoOf"%'),
					),
				)
				.orderBy(asc(taskEvents.createdAt), asc(taskEvents.id))
		).filter((e) => tokenId === undefined || e.tokenId === tokenId);
	const assigneesOf = async (taskId: string) =>
		(
			await ctx.db
				.select({ userId: taskAssignees.userId })
				.from(taskAssignees)
				.where(eq(taskAssignees.taskId, taskId))
				.orderBy(asc(taskAssignees.createdAt), asc(taskAssignees.userId))
		).map((r) => r.userId);
	const labelsOf = async (taskId: string) =>
		(
			await ctx.db
				.select({ labelId: taskLabels.labelId })
				.from(taskLabels)
				.where(eq(taskLabels.taskId, taskId))
				.orderBy(asc(taskLabels.labelId))
		).map((r) => r.labelId);
	const relationsOf = async (taskId: string) =>
		(
			await ctx.db.select().from(taskRelations).orderBy(asc(taskRelations.id))
		).filter((r) => r.fromTaskId === taskId || r.toTaskId === taskId);
	const optionsOf = async (fieldId: string) =>
		(
			await ctx.db
				.select({ id: customFieldOptions.id })
				.from(customFieldOptions)
				.where(eq(customFieldOptions.fieldId, fieldId))
				.orderBy(asc(customFieldOptions.id))
		).map((o) => o.id);

	/** A value for a custom field, different at every step. */
	const fieldValue = async (
		field: (typeof fields)[number],
		step: number,
	): Promise<string | number | null> => {
		if (chance(0.15)) return null;
		switch (field.kind) {
			case "text":
				return `v${step}`;
			case "number":
				return step + 0.5;
			case "date":
				return `2026-03-${pad(1 + (step % 28))}`;
			case "select":
				return pick(await optionsOf(field.id)) ?? null;
			default:
				return pick(people) ?? null;
		}
	};

	/**
	 * Makes one change of `kind` on `t` as `actor` (a creation makes a task
	 * instead); `value` decides the new value where the kind has one.
	 */
	const change = async (
		actor: Actor,
		kind: UndoableKind,
		t: TaskPick,
		step: number,
	): Promise<void> => {
		const update = (input: Parameters<typeof updateTask>[3]) =>
			updateTask(ctx, actor, t.id, input);
		switch (kind) {
			case "created": {
				const parent = chance(0.3) ? t : undefined;
				await createTask(ctx, actor, {
					projectId: parent?.projectId ?? (chance(0.7) ? p1.id : p2.id),
					title: `Nueva ${step}`,
					...(parent ? { parentId: parent.id } : {}),
					...(chance(0.3) ? { assigneeIds: [bot] } : {}),
				});
				return;
			}
			case "title":
				await update({ title: `Título ${step}` });
				return;
			case "description":
				await update({ description: `Descripción ${step}` });
				return;
			case "status": {
				const now = await current(t.id);
				const to = pick(
					(await statusesOf(t.projectId)).filter((x) => x.id !== now?.statusId),
				);
				if (to) await update({ statusId: to.id });
				return;
			}
			case "priority":
				await update({ priority: pick(Priority.options) ?? "high" });
				return;
			case "estimate":
				await update({ estimate: chance(0.2) ? null : 1 + (step % 8) });
				return;
			case "start_date":
			case "due_date": {
				const start = `2026-02-${pad(1 + (step % 14))}`;
				const due = `2026-02-${pad(15 + (step % 14))}`;
				if (chance(0.5)) await update({ startDate: start, dueDate: due });
				else if (kind === "start_date")
					await update({ startDate: chance(0.2) ? null : start });
				else await update({ dueDate: chance(0.2) ? null : due });
				return;
			}
			case "parent": {
				const parent = pick(await sameProject(t));
				await update({ parentId: chance(0.2) ? null : (parent?.id ?? null) });
				return;
			}
			case "type":
				await update({ type: pick(TASK_TYPES) ?? "bug" });
				return;
			case "epic": {
				const epic = pick(
					(await sameProject(t)).filter((o) => o.type === "epic"),
				);
				await update({ epicId: chance(0.2) ? null : (epic?.id ?? null) });
				return;
			}
			case "cycle": {
				const now = await current(t.id);
				const to = pick(cycleIds.filter((id) => id !== now?.cycleId));
				await update({ cycleId: chance(0.15) ? null : (to ?? null) });
				return;
			}
			case "milestone": {
				const now = await current(t.id);
				const to = pick(milestoneIds.filter((id) => id !== now?.milestoneId));
				await update({ milestoneId: chance(0.15) ? null : (to ?? null) });
				return;
			}
			case "field": {
				const field = expectDefined(pick(fields), "field");
				await update({ fields: { [field.id]: await fieldValue(field, step) } });
				return;
			}
			case "primary_assignee": {
				const current = await assigneesOf(t.id);
				await update({
					primaryAssigneeId: chance(0.2) ? null : (pick(current) ?? null),
				});
				return;
			}
			case "assignee_added": {
				const user = expectDefined(pick(people), "person");
				// Sometimes the primary too: one call, one family group.
				await update(
					chance(0.3)
						? { addAssigneeIds: [user], primaryAssigneeId: user }
						: { addAssigneeIds: [user] },
				);
				return;
			}
			case "assignee_removed": {
				const user = pick(await assigneesOf(t.id));
				if (user) await update({ removeAssigneeIds: [user] });
				return;
			}
			case "label_added": {
				const label = expectDefined(pick(labelIds), "label");
				await update({ addLabelIds: [label] });
				return;
			}
			case "label_removed": {
				const label = pick(await labelsOf(t.id));
				if (label) await update({ removeLabelIds: [label] });
				return;
			}
			case "relation_added": {
				const other = pick((await liveTasks()).filter((o) => o.id !== t.id));
				if (other)
					await addRelation(ctx, actor, t.id, {
						type: pick(RELATION_TYPES) ?? "relates",
						taskId: other.id,
					});
				return;
			}
			case "relation_removed": {
				const rel = pick(await relationsOf(t.id));
				if (rel) await removeRelation(ctx, actor, rel.id);
				return;
			}
			case "comment_added":
				await createComment(ctx, actor, t.id, { body: `Comentario ${step}` });
				return;
		}
	};

	/**
	 * Ana changes the same thing as an earlier event of the session and, half
	 * the time, puts it back (A→B by the agent, then B→A and A→B by Ana).
	 */
	const interfere = async (step: number, roundTrip: boolean) => {
		const event = pick(await sessionEvents());
		if (!event) return;
		const [row] = await ctx.db
			.select()
			.from(tasks)
			.where(eq(tasks.id, event.taskId));
		if (!row || row.deletedAt !== null) return;
		const t = { id: row.id, projectId: row.projectId, type: row.type };
		const kind = event.kind as UndoableKind;
		const data = JSON.parse(event.data) as Record<string, unknown>;
		if (kind === "created") {
			// Someone else's sub-task under a task the agent made.
			await createTask(ctx, admin, {
				projectId: t.projectId,
				title: `Sub ${step}`,
				parentId: t.id,
			});
			return;
		}
		if (kind === "comment_added") {
			const commentId = String(data.commentId);
			if (chance(0.5)) await setReaction(ctx, admin, commentId, "+1", true);
			else
				await updateComment(ctx, ownerWeb, commentId, {
					body: `Editado ${step}`,
				});
			return;
		}
		if (!roundTrip) {
			await change(admin, kind, t, step);
			return;
		}
		const user = typeof data.userId === "string" ? data.userId : null;
		const label = typeof data.labelId === "string" ? data.labelId : null;
		const update = (input: Parameters<typeof updateTask>[3]) =>
			updateTask(ctx, admin, t.id, input);
		if (user && kind.startsWith("assignee_")) {
			const there = (await assigneesOf(t.id)).includes(user);
			await update(
				there ? { removeAssigneeIds: [user] } : { addAssigneeIds: [user] },
			);
			tick();
			await update(
				there ? { addAssigneeIds: [user] } : { removeAssigneeIds: [user] },
			);
			return;
		}
		if (label && kind.startsWith("label_")) {
			const there = (await labelsOf(t.id)).includes(label);
			await update(
				there ? { removeLabelIds: [label] } : { addLabelIds: [label] },
			);
			tick();
			await update(
				there ? { addLabelIds: [label] } : { removeLabelIds: [label] },
			);
			return;
		}
		if (kind.startsWith("relation_")) {
			const other = String(data.taskId);
			const type = String(data.type) as (typeof RELATION_TYPES)[number];
			const outgoing = data.direction === "outgoing";
			const [from, to] = outgoing ? [t.id, other] : [other, t.id];
			const [rel] = await ctx.db
				.select()
				.from(taskRelations)
				.where(
					and(
						eq(taskRelations.fromTaskId, from),
						eq(taskRelations.toTaskId, to),
						eq(taskRelations.type, type),
					),
				);
			if (rel) {
				await removeRelation(ctx, admin, rel.id);
				tick();
				await addRelation(ctx, admin, from, { type, taskId: to });
			} else {
				await addRelation(ctx, admin, from, { type, taskId: to });
				tick();
				const [made] = await ctx.db
					.select()
					.from(taskRelations)
					.where(
						and(
							eq(taskRelations.fromTaskId, from),
							eq(taskRelations.toTaskId, to),
							eq(taskRelations.type, type),
						),
					);
				if (made) await removeRelation(ctx, admin, made.id);
			}
			return;
		}
		if (kind === "field") {
			const fieldId = String(data.fieldId);
			const field = fields.find((f) => f.id === fieldId);
			if (!field) return;
			const [before] = await ctx.db
				.select()
				.from(taskFieldValues)
				.where(
					and(
						eq(taskFieldValues.taskId, t.id),
						eq(taskFieldValues.fieldId, fieldId),
					),
				);
			const back =
				before?.textValue ??
				before?.numberValue ??
				before?.dateValue ??
				before?.optionId ??
				null;
			await update({ fields: { [fieldId]: await fieldValue(field, step) } });
			tick();
			await update({ fields: { [fieldId]: back } });
			return;
		}
		// A scalar column (or the status): away and back.
		const columns: Partial<Record<UndoableKind, keyof typeof row>> = {
			title: "title",
			description: "description",
			status: "statusId",
			priority: "priority",
			estimate: "estimate",
			start_date: "startDate",
			due_date: "dueDate",
			parent: "parentId",
			type: "type",
			epic: "epicId",
			cycle: "cycleId",
			milestone: "milestoneId",
			primary_assignee: "primaryAssigneeId",
		};
		const column = columns[kind];
		if (!column) return;
		await change(admin, kind, t, step);
		tick();
		await update({ [column]: row[column] } as Parameters<typeof updateTask>[3]);
	};

	const log: BatteryWorld["log"] = [];
	const done = new Set<string>();
	const once = (what: string) => {
		if (done.has(what)) return false;
		done.add(what);
		return true;
	};
	const archives = seed % 20 === 7;
	const DESTROY = [
		"status",
		"label",
		"option",
		"field",
		"cycle",
		"milestone",
		"epic",
	] as const;
	const kinds = [...UNDOABLE_EVENT_KINDS];

	for (let step = 0; step < size; step++) {
		tick();
		if (step === opts.omit) {
			log.push({ step, who: "omitted", op: "omitted", ok: false });
			continue;
		}
		const r = rand();
		const kind = expectDefined(pick(kinds), "kind");
		const r2 = rand();
		const target = await targetFor(kind);
		let who: string;
		let op: () => Promise<unknown>;
		if (r < 0.6) {
			const agent = r < 0.5 ? token1 : token2;
			who = r < 0.5 ? "token1" : "token2";
			if (r2 < 0.04 && target) op = () => claimTask(ctx, agent, target.id);
			else if (kind === "created" || target)
				op = () =>
					change(
						agent,
						kind,
						target ?? { id: "", projectId: p1.id, type: "task" },
						step,
					);
			else op = async () => {};
			if (r2 < 0.04) who += ":claim";
			else who += `:${kind}`;
		} else if (r < 0.92) {
			who = "ana";
			op = await anaStep(step, r2);
		} else {
			// One event of the first token, undone one by one before the session.
			who = "undo-one";
			op = async () => {
				const event = pick(
					(await sessionEvents("tok-1")).filter((e) => e.undoneBy === null),
				);
				if (event) await legacyUndoEvent(ctx, token1, event.id);
			};
		}
		let ok = true;
		try {
			await op();
		} catch (e) {
			if (!(e instanceof PulsoError)) throw e;
			ok = false;
		}
		log.push({ step, who, op: who, ok });
	}

	/** One step of Ana's on the web; picked with `r` in [0, 1). */
	async function anaStep(
		step: number,
		r: number,
	): Promise<() => Promise<unknown>> {
		if (r < 0.3) return () => interfere(step, false);
		if (r < 0.58) return () => interfere(step, true);
		if (r < 0.64) {
			const t = await task();
			return async () => {
				if (t) await deleteTask(ctx, admin, t.id);
			};
		}
		if (r < 0.7)
			return async () => {
				const [gone] = await ctx.db
					.select({ id: tasks.id })
					.from(tasks)
					.where(isNotNull(tasks.deletedAt))
					.orderBy(desc(tasks.deletedAt), asc(tasks.id))
					.limit(1);
				if (gone) await restoreTask(ctx, admin, gone.id);
			};
		if (archives && step >= size * 0.6 && once("archive"))
			return () => setProjectArchived(ctx, admin, p2.id, true);
		if (r < 0.97) {
			const what = pick(DESTROY.filter((d) => !done.has(d)));
			if (what) {
				done.add(what);
				return () => destroy(what);
			}
		}
		return () => interfere(step, false);
	}

	/** The `from` of the session's events of `kind` that name something (a status, a cycle…). */
	async function sessionFroms(
		kind: string,
		fieldId?: string,
	): Promise<string[]> {
		const out: string[] = [];
		for (const e of await sessionEvents()) {
			if (e.kind !== kind) continue;
			const data = JSON.parse(e.data) as Record<string, unknown>;
			if (fieldId !== undefined && data.fieldId !== fieldId) continue;
			const from = kind.startsWith("label_") ? data.labelId : data.from;
			if (typeof from === "string" && !out.includes(from)) out.push(from);
		}
		return out;
	}

	/**
	 * Ana deletes or closes what an event of the session came from (a status,
	 * a label, an option, a field, a cycle, a milestone, an epic), so its undo
	 * has nowhere to go back to.
	 */
	async function destroy(what: (typeof DESTROY)[number]): Promise<void> {
		switch (what) {
			case "status": {
				const list = (await statusesOf(p1.id)).map((x) => x.id);
				const drop =
					pick(
						(await sessionFroms("status")).filter((id) => list.includes(id)),
					) ?? list[2];
				const keep = list.find((id) => id !== drop);
				if (drop && keep)
					await deleteStatus(ctx, admin, drop, { replacementStatusId: keep });
				return;
			}
			case "label": {
				const label =
					pick([
						...(await sessionFroms("label_added")),
						...(await sessionFroms("label_removed")),
					]) ?? labelIds[1];
				if (label) await deleteLabel(ctx, admin, label);
				return;
			}
			case "option": {
				const select = expectDefined(fields[3], "select field");
				const options = await optionsOf(select.id);
				const option =
					pick(
						(await sessionFroms("field", select.id)).filter((id) =>
							options.includes(id),
						),
					) ?? options[0];
				if (option)
					await updateCustomField(ctx, admin, select.id, {
						removeOptionIds: [option],
					});
				return;
			}
			case "field": {
				const used = new Set<string>();
				for (const e of await sessionEvents())
					if (e.kind === "field")
						used.add(
							String((JSON.parse(e.data) as { fieldId?: string }).fieldId),
						);
				const field =
					pick(fields.filter((f) => used.has(f.id) && f.kind !== "select")) ??
					fields[0];
				if (field) await deleteCustomField(ctx, admin, field.id);
				return;
			}
			case "cycle": {
				const cycle = pick(await sessionFroms("cycle")) ?? cycleIds[0];
				if (cycle) await closeCycle(ctx, admin, cycle, { today: TODAY });
				return;
			}
			case "milestone": {
				const milestone =
					pick(await sessionFroms("milestone")) ?? milestoneIds[0];
				if (milestone)
					await updateMilestone(ctx, admin, milestone, { closed: true });
				return;
			}
			case "epic": {
				const epic =
					pick(await sessionFroms("epic")) ??
					pick((await liveTasks()).filter((t) => t.type === "epic"))?.id;
				if (epic) await deleteTask(ctx, admin, epic);
				return;
			}
		}
	}

	// C11: some owners keep reading the first project only (a guest with a
	// direct grant): their own undo of what they did there is `forbidden`, and
	// what they did in the other is out of their sight. Never in the 300-step
	// worlds: those must undo plenty.
	const ownerReadOnly = seed % 4 === 2 && size <= 60;
	if (ownerReadOnly) {
		tick();
		await updateMember(ctx, admin, ws, olga, { role: "guest" });
		await setProjectAccess(ctx, admin, p1.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [olga, carol],
		});
	}
	const undoer: SessionUndoer =
		seed % 3 === 0 ? "token" : seed % 3 === 1 ? "owner" : "admin";
	const sessionUndoer =
		undoer === "token" ? token1 : undoer === "owner" ? ownerWeb : admin;
	const [newest] = await ctx.db
		.select({ id: taskEvents.id })
		.from(taskEvents)
		.where(
			and(
				eq(taskEvents.agentSessionId, SESSION),
				notLike(taskEvents.data, '%"undoOf"%'),
			),
		)
		.orderBy(desc(taskEvents.createdAt), desc(taskEvents.id))
		.limit(1);

	// From here on: what the undo does, and only that.
	tick();
	await afterCommitIdle(ctx);
	ctx.batches.length = 0;
	ctx.published.length = 0;
	const heard: AfterCommitEvent[] = [];
	ctx.hooks.afterCommit = [
		async (e) => {
			heard.push(JSON.parse(JSON.stringify(e)) as AfterCommitEvent);
		},
	];
	worlds.set(ctx, { firstNew: next + 1, heard, batches: ctx.batches });
	return {
		ctx,
		seed,
		size,
		workspaceId: ws,
		sessionId: SESSION,
		sessionUndoer,
		undoer,
		token1,
		newestEventId: newest?.id ?? null,
		ownerReadOnly,
		log,
	};
}

/** `newOrderedId`'s process-wide prefix: two worlds of one process differ in it. */
const ORDERED_PREFIX = /^[0-9a-z]{10}-(?=b-\d{8}$)/;
const MADE_ID = /^b-(\d{8})$/;

/**
 * What an undo may change in `ctx`'s world (built by `buildBatteryWorld`):
 * the tables of the contract, the live batches and what the `afterCommit`
 * listener heard (all of it, concatenated: C3), normalized —
 * - `newOrderedId`'s prefix is dropped (`^[0-9a-z]{10}-`);
 * - ids the undo made become `new#k`, numbered by `(createdAt, id)` across
 *   the history and the agents' deliveries (C10), and so does `undone_by`;
 * - relations are named by `(from, to, type)`, never by id;
 * - the workspace webhooks' deliveries the undo queued are one per (webhook,
 *   task, event) with the union of their `changes` (C2), without ids;
 * - a run of per-project live events compares as a set (`projectRunsAsSets`);
 * - the listener's events keep their `id` only where an `undone_by` points
 *   (one call for the whole undo: `withLinkedIdsOnly`).
 */
export async function dumpUndoState(ctx: Ctx): Promise<UndoDump> {
	const world = expectDefined(worlds.get(ctx), "a battery world");
	await afterCommitIdle(ctx);
	const made = (id: string) => {
		const m = MADE_ID.exec(id.replace(ORDERED_PREFIX, ""));
		return m !== null && Number(m[1]) >= world.firstNew;
	};
	const byOrder = <T extends { id: string }>(rows: T[], at: (r: T) => number) =>
		[...rows].sort((a, b) =>
			at(a) !== at(b) ? at(a) - at(b) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
		);

	const [
		taskRows,
		assignees,
		labels,
		relations,
		values,
		commentRows,
		reactions,
		claims,
		deliveries,
		events,
		hookDeliveries,
	] = await Promise.all([
		ctx.db.select().from(tasks),
		ctx.db.select().from(taskAssignees),
		ctx.db.select().from(taskLabels),
		ctx.db.select().from(taskRelations),
		ctx.db.select().from(taskFieldValues),
		ctx.db.select().from(comments),
		ctx.db.select().from(commentReactions),
		ctx.db.select().from(taskClaims),
		ctx.db.select().from(webhookDeliveries),
		ctx.db.select().from(taskEvents),
		ctx.db.select().from(webhookEventDeliveries),
	]);

	const linked = new Set(
		events.flatMap((e) => (e.undoneBy === null ? [] : [e.undoneBy])),
	);
	const names = new Map<string, string>();
	for (const e of byOrder(
		events.filter((e) => made(e.id)),
		(e) => e.createdAt,
	))
		names.set(e.id, `new#${names.size + 1}`);
	for (const d of byOrder(
		deliveries.filter((d) => made(d.id)),
		(d) => d.nextAt,
	))
		names.set(d.id, `new#${names.size + 1}`);

	const id = (value: string): string =>
		names.get(value) ??
		(made(value) ? "new#?" : value.replace(ORDERED_PREFIX, ""));
	/** Every string in `value` (JSON text included) with its ids normalized. */
	const norm = (value: unknown): unknown => {
		if (typeof value === "string") {
			if (value.startsWith("{") || value.startsWith("[")) {
				try {
					return { json: norm(JSON.parse(value)) };
				} catch {
					return id(value);
				}
			}
			return id(value);
		}
		if (Array.isArray(value)) return value.map(norm);
		if (value !== null && typeof value === "object")
			return Object.fromEntries(
				Object.entries(value).map(([k, v]) => [k, norm(v)]),
			);
		return value;
	};
	const sorted = (rows: unknown[]) =>
		rows
			.map(norm)
			.map((r) => JSON.stringify(r))
			.sort()
			.map((r) => JSON.parse(r) as unknown);

	// Deliveries to the workspace webhooks: the ones from before the undo as
	// they are; the undo's, merged per (webhook, task, event) (C2).
	const merged = new Map<string, Record<string, unknown>>();
	for (const d of hookDeliveries.filter((d) => made(d.id))) {
		const key = `${d.webhookId}|${d.taskId}|${d.event}`;
		const changes =
			d.changes === null ? null : (JSON.parse(d.changes) as string[]);
		const before = merged.get(key);
		const union =
			before?.changes || changes
				? [
						...new Set([
							...((before?.changes as string[] | null) ?? []),
							...(changes ?? []),
						]),
					].sort()
				: null;
		const { id: _id, eventId: _eventId, changes: _changes, ...rest } = d;
		merged.set(key, { ...rest, changes: union });
	}

	return {
		tables: {
			tasks: sorted(taskRows),
			task_assignees: sorted(assignees),
			task_labels: sorted(labels),
			task_relations: sorted(relations.map(({ id: _id, ...r }) => r)),
			task_field_values: sorted(values),
			comments: sorted(commentRows),
			comment_reactions: sorted(reactions),
			task_claims: sorted(claims),
			webhook_deliveries: sorted(deliveries),
			task_events: byOrder(events, (e) => e.createdAt).map(norm),
			webhook_event_deliveries: [
				// Without ids: `queueTaskWebhooks` hands them out in the order of a
				// query without ORDER BY.
				...sorted(
					hookDeliveries
						.filter((d) => !made(d.id))
						.map(({ id: _id, eventId: _eventId, ...d }) => d),
				),
				...sorted([...merged.values()]),
			],
		},
		batches: world.batches.map((b) => projectRunsAsSets(b.map(norm))),
		listener: world.heard.flatMap((e) =>
			e.kind === "task"
				? e.entries.map((entry) => norm(withLinkedIdsOnly(entry, linked)))
				: [norm(e)],
		),
	};
}

/**
 * An entry as the listener heard it, keeping an event's `id` only when some
 * event's `undone_by` points to it. 807e7ab wrote one call per event and set
 * `id` only on the first event of each undo; one call for the whole undo (the
 * owner's decision) fixes every id beforehand, so the history keeps its order.
 * On 807e7ab's entries this changes nothing.
 */
function withLinkedIdsOnly(
	entry: TaskEventsEntry,
	linked: ReadonlySet<string>,
): TaskEventsEntry {
	return {
		...entry,
		events: entry.events.map(({ id, ...event }) =>
			id !== undefined && linked.has(id) ? { ...event, id } : event,
		),
	};
}

/**
 * A run of `project` events in a live batch, sorted: a large undo announces
 * one per project in the order a query without ORDER BY gives (807e7ab's
 * `announceTouched`), which a real PostgreSQL does not keep from one world to
 * the next. Everything else keeps its order.
 */
function projectRunsAsSets(items: unknown[]): unknown[] {
	const out: unknown[] = [];
	let run: string[] = [];
	const flush = () => {
		out.push(...run.sort().map((r) => JSON.parse(r) as unknown));
		run = [];
	};
	for (const item of items) {
		const type = (item as { event?: { type?: string } }).event?.type;
		if (type === "project") run.push(JSON.stringify(item));
		else {
			flush();
			out.push(item);
		}
	}
	flush();
	return out;
}

/** Only the events of the session `buildBatteryWorld` made (for coverage counts). */
export async function sessionEventsOf(
	ctx: Ctx,
): Promise<{ id: string; kind: string; undoneBy: string | null }[]> {
	return ctx.db
		.select({
			id: taskEvents.id,
			kind: taskEvents.kind,
			undoneBy: taskEvents.undoneBy,
		})
		.from(taskEvents)
		.where(
			and(
				eq(taskEvents.agentSessionId, SESSION),
				notLike(taskEvents.data, '%"undoOf"%'),
			),
		)
		.orderBy(asc(taskEvents.createdAt), asc(taskEvents.id));
}
