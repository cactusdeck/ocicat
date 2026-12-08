import {
	MAX_ASSIGNEES,
	MAX_LABELS,
	Priority,
	PulsoError,
	RELATION_TYPES,
	TASK_TYPES,
	UNDOABLE_EVENT_KINDS,
	WEBHOOK_EVENTS,
} from "@cactusdeck/pulso-shared";
import { and, asc, desc, eq, isNotNull, isNull, notLike } from "drizzle-orm";
import type { Actor } from "../ctx";
import {
	customFieldOptions,
	customFields,
	statuses,
	taskAssignees,
	taskEvents,
	taskFieldValues,
	taskLabels,
	taskRelations,
	tasks,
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
import { createLabel, deleteLabel } from "../services/labels";
import { updateMember } from "../services/members";
import { createMilestone, updateMilestone } from "../services/milestones";
import {
	createProject,
	setProjectAccess,
	setProjectArchived,
} from "../services/projects";
import { addRelation, removeRelation } from "../services/relations";
import { createStatus, deleteStatus } from "../services/statuses";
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
import { BATTERY_SESSION, registerBatteryWorld } from "./undoDump";
import { legacyUndoEvent } from "./undoLegacy";

export {
	dumpUndoState,
	sessionEventsOf,
	type UndoDump,
} from "./undoDump";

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
	/** The session events asked for, and how many the world has (a step may overshoot by a few). */
	target: number;
	events: number;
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
	/** Whether the owner lost the second project (a member who still writes the first). */
	ownerLostP2: boolean;
	/**
	 * The targeted endings (see `TAIL`): the session event each one made, and
	 * the reason the undo must give it when it reaches it (`undone` for one
	 * that must go through).
	 */
	tail: { scenario: TailScenario; eventId: string; expect: string }[];
	/** What each step did: the positive control omits one that worked. */
	log: { step: number; who: string; op: string; ok: boolean }[];
}

/**
 * The checks an undo makes against what other people did after the agent,
 * each reached on purpose at the end of a world (class 2 of the review focus):
 * the cycle, milestone, epic, option or status the event came from was closed
 * or deleted; a status undo back to a closing status releases the task's
 * claim; someone changed the same field in the same millisecond, after the
 * agent (ties of `created_at` go by id); the other task of a removed relation
 * is now out of sight; the person a field pointed to can no longer be
 * assigned; the task already has as many assignees or labels as it may; the
 * old parent now descends from the task; the old start falls after the new
 * due date; the epic got a linked task back earlier in the same pass; the
 * parent of a created task was deleted.
 */
export const TAIL = [
	"cycle",
	"milestone",
	"epic",
	"option",
	"status",
	"claim",
	"tie",
	"hidden",
	"person",
	"assignees",
	"labels",
	"loop",
	"dates",
	"epiclink",
	"deadparent",
] as const;

/** Session events each ending writes. */
const TAIL_COST: Partial<Record<(typeof TAIL)[number], number>> = {
	hidden: 2,
	epiclink: 2,
};
export type TailScenario = (typeof TAIL)[number];

const SESSION = BATTERY_SESSION;
const TODAY = "2026-01-01";
const ID_DIGITS = 8;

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
 * Builds the world of `seed` with `target` events in its agent session
 * (random steps, then the targeted endings of `TAIL`; the last random step may
 * overshoot by a few). A target of 0 leaves the session empty: only Ana works.
 * `omit` skips one random step (the clock still moves), for the positive
 * control.
 */
export async function buildBatteryWorld(
	seed: number,
	target: number,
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
			email: `${name.toLowerCase()}@team.com`,
		});
		await seedMembership(ctx, { workspaceId: ws, userId: id });
		return user.id;
	};
	const ana = anaUser.id;
	const olga = await person("Olga");
	const carol = await person("Carol");
	// Dora is only a person a field points to (the "person" ending); the crowd
	// fills a task up to MAX_ASSIGNEES (the "assignees" ending).
	const dora = await person("Dora");
	const crowd: string[] = [];
	for (let i = 0; i < MAX_ASSIGNEES; i++)
		crowd.push(await person(`People${i}`));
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
	const p1 = await createProject(ctx, admin, ws, { name: "One", key: "ONE" });
	const p2 = await createProject(ctx, admin, ws, { name: "Two", key: "TWO" });
	const labelIds: string[] = [];
	for (const name of ["bug", "ux", "api", "docs"])
		labelIds.push(
			(await createLabel(ctx, admin, ws, { name, color: "blue" })).id,
		);
	const fields = [
		await createCustomField(ctx, admin, p1.id, { name: "Text", kind: "text" }),
		await createCustomField(ctx, admin, p1.id, {
			name: "Points",
			kind: "number",
		}),
		await createCustomField(ctx, admin, p1.id, { name: "Day", kind: "date" }),
		await createCustomField(ctx, admin, p1.id, {
			name: "Team",
			kind: "select",
			options: [{ name: "Red" }, { name: "Green" }, { name: "Blue" }],
		}),
		await createCustomField(ctx, admin, p1.id, {
			name: "Reviews",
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
	// Only the endings use these: nothing random closes them first.
	const tailCycles = [
		(
			await createCycle(
				ctx,
				admin,
				p1.id,
				{ name: "C3", startDate: "2026-03-01", endDate: "2026-03-14" },
				{ today: TODAY },
			)
		).id,
		(
			await createCycle(
				ctx,
				admin,
				p1.id,
				{ name: "C4", startDate: "2026-03-15", endDate: "2026-03-28" },
				{ today: TODAY },
			)
		).id,
	];
	const tailMilestones = [
		(await createMilestone(ctx, admin, ws, { name: "M3" })).id,
		(await createMilestone(ctx, admin, ws, { name: "M4" })).id,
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
	const sessionCount = async () => (await sessionEvents()).length;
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
	const fieldAlive = async (fieldId: string) =>
		(
			await ctx.db
				.select({ id: customFields.id })
				.from(customFields)
				.where(eq(customFields.id, fieldId))
		).length > 0;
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
					title: `New ${step}`,
					...(parent ? { parentId: parent.id } : {}),
					...(chance(0.3) ? { assigneeIds: [bot] } : {}),
				});
				return;
			}
			case "title":
				await update({ title: `Título ${step}` });
				return;
			case "description":
				await update({ description: `Description ${step}` });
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
				await createComment(ctx, actor, t.id, { body: `Comment ${step}` });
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
					body: `Edited ${step}`,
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

	// C11: some owners keep reading the first project only (a guest with a
	// direct grant): their own undo of what they did there is `forbidden`, and
	// what they did in the other is out of their sight. Others (M2) keep
	// writing the first project and lose the second. Neither in the long
	// worlds: those must undo plenty.
	const ownerReadOnly = seed % 4 === 2 && target <= 60;
	const ownerLostP2 = seed % 4 === 3 && target <= 60 && !archives;
	const undoer: SessionUndoer =
		seed % 3 === 0 ? "token" : seed % 3 === 1 ? "owner" : "admin";
	const sessionUndoer =
		undoer === "token" ? token1 : undoer === "owner" ? ownerWeb : admin;

	// Random steps until the session is close to its target; the endings
	// (planned first, so that they fit) make the rest.
	const plan: TailScenario[] = [];
	if (target > 0) {
		let room = target - 1;
		for (const scenario of TAIL) {
			const cost = TAIL_COST[scenario] ?? 1;
			if (scenario === "hidden" && !ownerLostP2) continue;
			const always = target >= 100 || scenario === "hidden";
			if (cost <= room && (always || chance(0.55))) {
				plan.push(scenario);
				room -= cost;
			}
		}
	}
	const randomGoal = target - plan.reduce((n, x) => n + (TAIL_COST[x] ?? 1), 0);
	const maxSteps = target === 0 ? 6 : 60 + target * 8;
	for (let step = 0; step < maxSteps; step++) {
		if (target > 0 && (await sessionCount()) >= randomGoal) break;
		// Now and then two calls land in the same millisecond: ties of
		// `created_at` are broken by id.
		if (!(step > 0 && chance(0.08))) tick();
		if (step === opts.omit) {
			log.push({ step, who: "omitted", op: "omitted", ok: false });
			continue;
		}
		// A world with an empty session: only Ana works in it.
		const r = target === 0 ? 0.6 + rand() * 0.32 : rand();
		const kind = expectDefined(pick(kinds), "kind");
		const r2 = rand();
		const target_ = await targetFor(kind);
		let who: string;
		let what: string;
		let op: () => Promise<unknown>;
		if (r < 0.6) {
			const agent = r < 0.5 ? token1 : token2;
			who = r < 0.5 ? "token1" : "token2";
			if (r2 < 0.06 && target_) {
				what = "claim";
				op = () => claimTask(ctx, agent, target_.id);
			} else {
				what = kind;
				op = async () => {
					if (kind === "created" || target_)
						await change(
							agent,
							kind,
							target_ ?? { id: "", projectId: p1.id, type: "task" },
							step,
						);
				};
			}
		} else if (r < 0.92) {
			who = "ana";
			({ what, op } = await anaStep(step, r2));
		} else {
			// One event of the first token, undone one by one before the session.
			who = "undo-one";
			what = "legacyUndoEvent";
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
		log.push({ step, who, op: what, ok });
	}

	const tail: BatteryWorld["tail"] = [];
	for (const scenario of plan) {
		tick();
		const made = await ending(scenario);
		if (made) tail.push({ scenario, ...made });
		log.push({
			step: log.length,
			who: "tail",
			op: scenario,
			ok: made !== null,
		});
	}

	/** One step of Ana's on the web; picked with `r` in [0, 1). */
	async function anaStep(
		step: number,
		r: number,
	): Promise<{ what: string; op: () => Promise<unknown> }> {
		if (r < 0.3) return { what: "interfere", op: () => interfere(step, false) };
		if (r < 0.58)
			return { what: "round-trip", op: () => interfere(step, true) };
		if (r < 0.64) {
			const t = await task();
			return {
				what: "deleteTask",
				op: async () => {
					if (t) await deleteTask(ctx, admin, t.id);
				},
			};
		}
		if (r < 0.7)
			return {
				what: "restoreTask",
				op: async () => {
					const [gone] = await ctx.db
						.select({ id: tasks.id })
						.from(tasks)
						.where(isNotNull(tasks.deletedAt))
						.orderBy(desc(tasks.deletedAt), asc(tasks.id))
						.limit(1);
					if (gone) await restoreTask(ctx, admin, gone.id);
				},
			};
		if (
			archives &&
			(await sessionCount()) >= randomGoal * 0.6 &&
			once("archive")
		)
			return {
				what: "archive P2",
				op: () => setProjectArchived(ctx, admin, p2.id, true),
			};
		if (r < 0.97) {
			const what = pick(DESTROY.filter((d) => !done.has(d)));
			if (what) {
				done.add(what);
				return { what: `destroy ${what}`, op: () => destroy(what) };
			}
		}
		return { what: "interfere", op: () => interfere(step, false) };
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

	/**
	 * One targeted ending: Ana prepares a fresh task, the first token changes
	 * it (the session event), Ana then closes or deletes what the event came
	 * from. Returns that event and what an undo must answer for it, or null
	 * when the world has nothing to build it from.
	 */
	async function ending(
		scenario: TailScenario,
	): Promise<{ eventId: string; expect: string } | null> {
		const fresh = async (projectId: string, title: string) =>
			(await createTask(ctx, admin, { projectId, title })).id;
		const as =
			(actor: Actor, id: string) => (input: Parameters<typeof updateTask>[3]) =>
				updateTask(ctx, actor, id, input);
		const lastEvent = async (taskId: string, kind: string) => {
			const [e] = await ctx.db
				.select({ id: taskEvents.id })
				.from(taskEvents)
				.where(
					and(
						eq(taskEvents.taskId, taskId),
						eq(taskEvents.kind, kind),
						eq(taskEvents.agentSessionId, SESSION),
					),
				)
				.orderBy(desc(taskEvents.createdAt), desc(taskEvents.id))
				.limit(1);
			return expectDefined(e, `${scenario}: the agent's ${kind} event`).id;
		};
		// What the undo must say when it gets that far (C11 stops it before).
		const blocked = ownerReadOnly && undoer !== "admin";
		const want = (reason: string) => (blocked ? "forbidden" : reason);
		const t = await fresh(p1.id, `Queue ${scenario}`);
		const ana_ = as(admin, t);
		const agent = as(token1, t);
		tick();
		switch (scenario) {
			case "cycle": {
				const [from, to] = tailCycles;
				if (!from || !to) return null;
				await ana_({ cycleId: from });
				tick();
				await agent({ cycleId: to });
				tick();
				await closeCycle(ctx, admin, from, { today: "2026-03-05" });
				return {
					eventId: await lastEvent(t, "cycle"),
					expect: want("not_undoable"),
				};
			}
			case "milestone": {
				const [from, to] = tailMilestones;
				if (!from || !to) return null;
				await ana_({ milestoneId: from });
				tick();
				await agent({ milestoneId: to });
				tick();
				await updateMilestone(ctx, admin, from, { closed: true });
				return {
					eventId: await lastEvent(t, "milestone"),
					expect: want("not_undoable"),
				};
			}
			case "epic": {
				const make = async (title: string) =>
					(
						await createTask(ctx, admin, {
							projectId: p1.id,
							title,
							type: "epic",
						})
					).id;
				const from = await make("Queue epic 1");
				const to = await make("Queue epic 2");
				tick();
				await ana_({ epicId: from });
				tick();
				await agent({ epicId: to });
				tick();
				await deleteTask(ctx, admin, from);
				return {
					eventId: await lastEvent(t, "epic"),
					expect: want("not_undoable"),
				};
			}
			case "option": {
				const select = expectDefined(fields[3], "select field");
				await updateCustomField(ctx, admin, select.id, {
					addOptions: [{ name: "Queue from" }, { name: "Queue to" }],
				});
				const named = async (name: string) =>
					(
						await ctx.db
							.select({ id: customFieldOptions.id })
							.from(customFieldOptions)
							.where(
								and(
									eq(customFieldOptions.fieldId, select.id),
									eq(customFieldOptions.name, name),
								),
							)
					)[0]?.id;
				const from = await named("Queue from");
				const to = await named("Queue to");
				if (!from || !to) return null;
				tick();
				await ana_({ fields: { [select.id]: from } });
				tick();
				await agent({ fields: { [select.id]: to } });
				tick();
				await updateCustomField(ctx, admin, select.id, {
					removeOptionIds: [from],
				});
				return {
					eventId: await lastEvent(t, "field"),
					expect: want("not_undoable"),
				};
			}
			case "status": {
				const from = (
					await createStatus(ctx, admin, p1.id, {
						name: "Queue",
						category: "started",
						color: "blue",
					})
				).id;
				const to = (await statusesOf(p1.id)).find((x) => x.id !== from)?.id;
				if (!to) return null;
				tick();
				await ana_({ statusId: from });
				tick();
				await agent({ statusId: to });
				tick();
				await deleteStatus(ctx, admin, from, { replacementStatusId: to });
				return {
					eventId: await lastEvent(t, "status"),
					expect: want("not_undoable"),
				};
			}
			case "claim": {
				// Back to a closing status: the agent's claim on the task goes.
				const all = await ctx.db
					.select({ id: statuses.id, category: statuses.category })
					.from(statuses)
					.where(eq(statuses.projectId, p1.id))
					.orderBy(asc(statuses.position), asc(statuses.id));
				const closing = all.find(
					(x) => x.category === "done" || x.category === "canceled",
				)?.id;
				const open = all.find(
					(x) => x.category === "unstarted" || x.category === "started",
				)?.id;
				if (!closing || !open) return null;
				await ana_({ statusId: closing });
				tick();
				await agent({ statusId: open });
				tick();
				await claimTask(ctx, token1, t);
				return {
					eventId: await lastEvent(t, "status"),
					expect: want("undone"),
				};
			}
			case "tie": {
				// A→B by the agent, then B→A and A→B by Ana, all in one millisecond.
				await agent({ title: "Queue B" });
				await ana_({ title: `Queue ${scenario}` });
				await ana_({ title: "Queue B" });
				return {
					eventId: await lastEvent(t, "title"),
					expect: want("changed_since"),
				};
			}
			case "person": {
				const field = fields.find((f) => f.kind === "person");
				if (!field || !(await fieldAlive(field.id))) return null;
				await ana_({ fields: { [field.id]: dora } });
				tick();
				await agent({ fields: { [field.id]: carol } });
				tick();
				// A guest with no grant: Dora can no longer be assigned here.
				await updateMember(ctx, admin, ws, dora, { role: "guest" });
				return {
					eventId: await lastEvent(t, "field"),
					expect: want("changed_since"),
				};
			}
			case "assignees": {
				const [first, ...rest] = crowd;
				if (!first) return null;
				await ana_({ addAssigneeIds: [first] });
				tick();
				await agent({ removeAssigneeIds: [first] });
				tick();
				await ana_({
					addAssigneeIds: rest.concat(olga).slice(0, MAX_ASSIGNEES),
				});
				return {
					eventId: await lastEvent(t, "assignee_removed"),
					expect: want("changed_since"),
				};
			}
			case "labels": {
				const many: string[] = [];
				for (let i = 0; i <= MAX_LABELS; i++)
					many.push(
						(
							await createLabel(ctx, admin, ws, {
								name: `queue-${i}`,
								color: "green",
							})
						).id,
					);
				const [first, ...rest] = many;
				if (!first) return null;
				tick();
				await ana_({ addLabelIds: [first] });
				tick();
				await agent({ removeLabelIds: [first] });
				tick();
				await ana_({ addLabelIds: rest.slice(0, MAX_LABELS) });
				return {
					eventId: await lastEvent(t, "label_removed"),
					expect: want("changed_since"),
				};
			}
			case "loop": {
				// Back under its old parent, which now hangs from the task.
				const oldParent = await fresh(p1.id, "Queue old parent");
				const newParent = await fresh(p1.id, "Queue new parent");
				tick();
				await ana_({ parentId: oldParent });
				tick();
				await agent({ parentId: newParent });
				tick();
				await as(admin, oldParent)({ parentId: t });
				return {
					eventId: await lastEvent(t, "parent"),
					expect: want("changed_since"),
				};
			}
			case "dates": {
				await ana_({ startDate: "2026-02-20", dueDate: "2026-02-25" });
				tick();
				await agent({ startDate: "2026-02-05" });
				tick();
				await ana_({ dueDate: "2026-02-10" });
				return {
					eventId: await lastEvent(t, "start_date"),
					expect: want("changed_since"),
				};
			}
			case "epiclink": {
				// The agent makes t an epic, then unlinks a task Ana linked to it:
				// undoing the unlink first gives t a linked task again.
				const linked = await fresh(p1.id, "Queue linked");
				tick();
				await agent({ type: "epic" });
				tick();
				await as(admin, linked)({ epicId: t });
				tick();
				await as(token1, linked)({ epicId: null });
				return {
					eventId: await lastEvent(t, "type"),
					expect: want("not_undoable"),
				};
			}
			case "deadparent": {
				// A task the agent made under one of Ana's, which she then deleted.
				const made = await createTask(ctx, token1, {
					projectId: p1.id,
					title: "Queue child",
					parentId: t,
				});
				tick();
				await deleteTask(ctx, admin, t);
				return {
					eventId: await lastEvent(made.id, "created"),
					expect: want("undone"),
				};
			}
			case "hidden": {
				// The other task of a removed relation goes out of the owner's sight.
				const other = await fresh(p2.id, "Queue hidden");
				tick();
				const rel = await addRelation(ctx, admin, t, {
					type: "relates",
					taskId: other,
				});
				tick();
				await removeRelation(ctx, token1, rel.id);
				// Out of sight for the owner; an admin sees it, but by then the
				// other side's undo (newer, same call) has put the relation back.
				return {
					eventId: await lastEvent(t, "relation_removed"),
					expect: "changed_since",
				};
			}
		}
	}

	if (ownerReadOnly) {
		// C11: a guest with a direct grant on the first project.
		tick();
		await updateMember(ctx, admin, ws, olga, { role: "guest" });
		await setProjectAccess(ctx, admin, p1.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [olga, carol],
		});
	}
	if (ownerLostP2) {
		// M2: the owner still writes the first project but no longer sees the second.
		tick();
		await setProjectAccess(ctx, admin, p2.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [carol],
		});
	}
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
	registerBatteryWorld(ctx, {
		firstNew: next + 1,
		heard,
		batches: ctx.batches,
	});
	return {
		ctx,
		seed,
		target,
		events: await sessionCount(),
		workspaceId: ws,
		sessionId: SESSION,
		sessionUndoer,
		undoer,
		token1,
		newestEventId: newest?.id ?? null,
		ownerReadOnly,
		ownerLostP2,
		tail,
		log,
	};
}

/** With `PULSO_BATTERY_REPORT=1`, prints the battery's counts (for the reports). */
export function batteryReport(counts: Record<string, unknown>): void {
	if (process.env.PULSO_BATTERY_REPORT === "1")
		process.stdout.write(`${JSON.stringify(counts)}\n`);
}
