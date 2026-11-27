import {
	type FieldValue,
	PulsoError,
	UNDOABLE_EVENT_KINDS,
} from "@cactusdeck/pulso-shared";
import { and, count, eq, isNull, not, or, sql } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { ancestorsOf, inJsonList, jsonRows } from "../db/dialect";
import {
	commentReactions,
	comments,
	customFieldOptions,
	customFields,
	cycles,
	labels,
	milestones,
	projects,
	statuses,
	taskAssignees,
	taskEvents,
	taskFieldValues,
	taskLabels,
	taskRelations,
	tasks,
} from "../db/schema";
import type { Tx } from "../db/types";
import { can } from "../policy";
import { unassignable } from "./assignable";
import { valueOfRow } from "./fieldValues";
import { loadProjectFor, type ProjectRow, projectResource } from "./projects";
import { loadTaskFor, type TaskAccess, type TaskRow } from "./taskReads";

// Reading for the engine of undo (E3-04b): `loadUndoSnapshot` reads, table by
// table, all that undoing a list of history events may look at; `decideUndo`
// (undoPlan.ts) decides over it in memory. Nothing here writes. The rules
// that say what to read (families, the same thing) live here too.

export type EventRow = typeof taskEvents.$inferSelect;

export type UndoableKind = (typeof UNDOABLE_EVENT_KINDS)[number];
export const UNDOABLE: readonly string[] = UNDOABLE_EVENT_KINDS;

export function parseData(json: string): Record<string, unknown> {
	try {
		const v: unknown = JSON.parse(json);
		return typeof v === "object" && v !== null && !Array.isArray(v)
			? (v as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

/**
 * The same test in SQL, on the stored text: writers store `JSON.stringify`
 * output, where `"undoOf":` (a quote right before the colon) is only ever a key.
 */
export const UNDO_KEY = '%"undoOf":%';

/**
 * Fields that only make sense together: who is assigned and who is primary,
 * and the start and due dates. Events of one call (same task, instant and
 * origin) in the same family revert as one change. Other kinds revert alone,
 * so two calls landing in the same millisecond never drag each other along.
 */
export const FAMILIES: readonly (readonly string[])[] = [
	["assignee_added", "assignee_removed", "primary_assignee"],
	["start_date", "due_date"],
];

/** Kinds whose later events touch the same thing, and the data fields that say which thing. */
export const SAME_THING: Record<string, { kinds: string[]; keys: LaterKey[] }> =
	{
		field: { kinds: ["field"], keys: ["fieldId"] },
		assignee_added: {
			kinds: ["assignee_added", "assignee_removed"],
			keys: ["userId"],
		},
		assignee_removed: {
			kinds: ["assignee_added", "assignee_removed"],
			keys: ["userId"],
		},
		label_added: { kinds: ["label_added", "label_removed"], keys: ["labelId"] },
		label_removed: {
			kinds: ["label_added", "label_removed"],
			keys: ["labelId"],
		},
		relation_added: {
			kinds: ["relation_added", "relation_removed"],
			keys: ["type", "taskId"],
		},
		relation_removed: {
			kinds: ["relation_added", "relation_removed"],
			keys: ["type", "taskId"],
		},
	};

export type LaterKey = "fieldId" | "userId" | "labelId" | "type" | "taskId";
const LATER_KEYS: readonly LaterKey[] = [
	"fieldId",
	"userId",
	"labelId",
	"type",
	"taskId",
];

/** A task outside the session: what the checks read of it. */
export type OtherTask = Pick<
	TaskRow,
	| "id"
	| "number"
	| "projectId"
	| "parentId"
	| "type"
	| "deletedAt"
	| "createdBy"
>;

/** A later history event, without its data: only the keys that say which thing. */
export interface LaterEvent {
	id: string;
	kind: string;
	createdAt: number;
	/** Whether it is an undo's own event: by its key `undoOf` when its data is read, by `UNDO_KEY` otherwise. */
	undo: boolean;
	/** The keys its data has (as `parseData` reads them), for kinds that have any. */
	keys: Partial<Record<LaterKey, unknown>>;
}

export type Relation = typeof taskRelations.$inferSelect;
export type Assignee = { userId: string; createdAt: number };

/** Everything `decideUndo` reads, loaded table by table before deciding. */
export interface UndoSnapshot {
	/** The events to undo and the members of their groups, by id. */
	events: Map<string, EventRow>;
	/** Not-undone events of the families that share task and instant with one of them. */
	siblings: EventRow[];
	/** The tasks of those events, whole. */
	tasks: Map<string, TaskRow>;
	/** Other tasks a check names: parents and their ancestors, epics, relations' other side. */
	others: Map<string, OtherTask>;
	/** `project.read` of each project of `tasks`: the project, or what loading it threw. */
	access: Map<string, { project: ProjectRow } | { error: unknown }>;
	canWrite: Map<string, boolean>;
	canManage: Map<string, boolean>;
	/** `project.read` of the projects of relations' other side. */
	readable: Map<string, boolean>;
	projects: Map<string, ProjectRow>;
	statuses: Map<string, typeof statuses.$inferSelect>;
	fields: Map<string, typeof customFields.$inferSelect>;
	/** Option id → its field. */
	options: Map<string, string>;
	values: Map<string, FieldValue>;
	assignees: Map<string, Assignee[]>;
	taskLabels: Map<string, string[]>;
	labels: Map<string, { name: string; workspaceId: string }>;
	relations: Map<string, Relation>;
	cycles: Map<string, { projectId: string; closedAt: number | null }>;
	milestones: Map<string, { workspaceId: string; closedAt: number | null }>;
	/** Live tasks outside `tasks` whose epic is one of `tasks`, counted per epic. */
	epicLinks: Map<string, number>;
	/** Tasks outside `tasks` under a task the events created. */
	children: Map<string, OtherTask[]>;
	comments: Map<
		string,
		{ taskId: string; editedAt: number | null; authorId: string | null }
	>;
	reactions: Map<string, number>;
	/** Not-undone later history of the same kinds, by task. */
	later: Map<string, LaterEvent[]>;
	/** `created` events whose task someone else touched afterwards. */
	touchedByOther: Set<string>;
	/** Per project, the candidates who may not receive its tasks. */
	unassignable: Map<string, Set<string>>;
}

export const pairKey = (...parts: string[]) => parts.join("\u0000");

export const str = (v: unknown): string | null =>
	typeof v === "string" ? v : null;

function emptySnapshot(): UndoSnapshot {
	return {
		events: new Map(),
		siblings: [],
		tasks: new Map(),
		others: new Map(),
		access: new Map(),
		canWrite: new Map(),
		canManage: new Map(),
		readable: new Map(),
		projects: new Map(),
		statuses: new Map(),
		fields: new Map(),
		options: new Map(),
		values: new Map(),
		assignees: new Map(),
		taskLabels: new Map(),
		labels: new Map(),
		relations: new Map(),
		cycles: new Map(),
		milestones: new Map(),
		epicLinks: new Map(),
		children: new Map(),
		comments: new Map(),
		reactions: new Map(),
		later: new Map(),
		touchedByOther: new Set(),
		unassignable: new Map(),
	};
}

const OTHER_COLUMNS = {
	id: tasks.id,
	number: tasks.number,
	projectId: tasks.projectId,
	parentId: tasks.parentId,
	type: tasks.type,
	deletedAt: tasks.deletedAt,
	createdBy: tasks.createdBy,
};

/**
 * Reads what deciding the undo of `rows` (newest first) needs, a statement per
 * table whatever their number: the tasks and their projects (with the actor's
 * `project.read`, `project.write` and `workspace.manage` through `access`),
 * statuses, fields, values, options, assignees, labels, relations, cycles,
 * milestones, parents and their ancestors, epics, sub-tasks of created tasks,
 * comments, and the later history of the same kinds (`data` only for kinds
 * whose keys say which thing, read in JS like 807e7ab: never a title's).
 * An undo changes no access, so each check is made once: per project (its
 * `project.read` and `project.write`, and `project.read` of the projects on
 * the other side of a relation) and per person who may come back as an
 * assignee in each project (`unassignable`); those statements grow with the
 * projects and the people the events name, never with the events.
 */
export async function loadUndoSnapshot(
	ctx: Ctx,
	actor: Actor,
	tx: Tx,
	rows: EventRow[],
	access: TaskAccess,
): Promise<UndoSnapshot> {
	const snap = emptySnapshot();
	if (rows.length === 0) return snap;

	// Members of the families: same task and instant, not undone.
	const familyRows = rows.filter((r) =>
		FAMILIES.some((f) => f.includes(r.kind)),
	);
	if (familyRows.length > 0) {
		const at = new Map(
			familyRows.map((r) => [
				pairKey(r.taskId, String(r.createdAt)),
				{ task_id: r.taskId, created_at: r.createdAt },
			]),
		);
		const p = jsonRows(
			tx,
			"p",
			[
				{ name: "task_id", type: "text" },
				{ name: "created_at", type: "int" },
			],
			[...at.values()],
		);
		snap.siblings = (
			await tx
				.select()
				.from(taskEvents)
				.where(
					and(
						sql`(${taskEvents.taskId}, ${taskEvents.createdAt}) IN (SELECT p.task_id, p.created_at FROM ${p})`,
						isNull(taskEvents.undoneBy),
					),
				)
		).filter((e) => FAMILIES.some((f) => f.includes(e.kind)));
	}
	for (const e of [...rows, ...snap.siblings]) snap.events.set(e.id, e);

	const taskIds = [...new Set([...snap.events.values()].map((e) => e.taskId))];
	for (const t of await tx
		.select()
		.from(tasks)
		.where(inJsonList(tx, tasks.id, taskIds)))
		snap.tasks.set(t.id, t);

	// `project.read`, once per project (an undo changes no access).
	for (const task of snap.tasks.values()) {
		if (snap.access.has(task.projectId)) continue;
		try {
			const { project } = await loadTaskFor(
				ctx,
				actor,
				task.id,
				"project.read",
				tx,
				{ includeDeleted: true, access, row: task },
			);
			snap.access.set(task.projectId, { project });
		} catch (error) {
			snap.access.set(task.projectId, { error });
		}
	}
	const visible = new Map<string, ProjectRow>();
	for (const [id, a] of snap.access)
		if ("project" in a) visible.set(id, a.project);
	if (actor.kind === "user")
		for (const project of visible.values())
			snap.canWrite.set(
				project.id,
				await can(
					ctx,
					actor,
					"project.write",
					projectResource(project),
					tx,
					access.memos(project.workspaceId),
				),
			);

	// From here on, only what a visible event may need.
	const planned = [...snap.events.values()].filter((e) => {
		const task = snap.tasks.get(e.taskId);
		return task !== undefined && visible.has(task.projectId);
	});
	const sessionTasks = [...snap.tasks.values()].filter((t) =>
		visible.has(t.projectId),
	);
	const sessionIds = sessionTasks.map((t) => t.id);
	const byKind = (kinds: string[]) =>
		planned
			.filter((e) => kinds.includes(e.kind))
			.map((e) => ({ e, data: parseData(e.data) }));
	const strings = (values: unknown[]) => [
		...new Set(values.filter((v): v is string => typeof v === "string")),
	];

	// Statuses: the tasks' own and those the events name.
	const statusEvents = byKind(["status"]);
	const statusIds = strings([
		...sessionTasks.map((t) => t.statusId),
		...statusEvents.flatMap(({ data }) => [data.from, data.to]),
	]);
	if (statusEvents.length > 0)
		for (const s of await tx
			.select()
			.from(statuses)
			.where(inJsonList(tx, statuses.id, statusIds)))
			snap.statuses.set(s.id, s);

	// Custom fields, their options and the tasks' values.
	const fieldEvents = byKind(["field"]);
	const fieldIds = strings(fieldEvents.map(({ data }) => data.fieldId));
	if (fieldIds.length > 0) {
		for (const f of await tx
			.select()
			.from(customFields)
			.where(inJsonList(tx, customFields.id, fieldIds)))
			snap.fields.set(f.id, f);
		const optionIds = strings(fieldEvents.map(({ data }) => data.from));
		if (optionIds.length > 0)
			for (const o of await tx
				.select({
					id: customFieldOptions.id,
					fieldId: customFieldOptions.fieldId,
				})
				.from(customFieldOptions)
				.where(inJsonList(tx, customFieldOptions.id, optionIds)))
				snap.options.set(o.id, o.fieldId);
		for (const v of await tx
			.select()
			.from(taskFieldValues)
			.where(
				and(
					inJsonList(tx, taskFieldValues.taskId, sessionIds),
					inJsonList(tx, taskFieldValues.fieldId, fieldIds),
				),
			)) {
			const def = snap.fields.get(v.fieldId);
			const value = def ? valueOfRow(def.kind, v) : null;
			if (value !== null) snap.values.set(pairKey(v.taskId, v.fieldId), value);
		}
	}

	// Assignees, when an event is about them.
	const assigneeEvents = byKind([
		"assignee_added",
		"assignee_removed",
		"primary_assignee",
	]);
	if (assigneeEvents.length > 0)
		for (const a of await tx
			.select()
			.from(taskAssignees)
			.where(inJsonList(tx, taskAssignees.taskId, sessionIds))) {
			const list = snap.assignees.get(a.taskId) ?? [];
			list.push({ userId: a.userId, createdAt: a.createdAt });
			snap.assignees.set(a.taskId, list);
		}

	// Labels.
	const labelEvents = byKind(["label_added", "label_removed"]);
	if (labelEvents.length > 0) {
		for (const l of await tx
			.select()
			.from(taskLabels)
			.where(inJsonList(tx, taskLabels.taskId, sessionIds))) {
			const list = snap.taskLabels.get(l.taskId) ?? [];
			list.push(l.labelId);
			snap.taskLabels.set(l.taskId, list);
		}
		const labelIds = strings(labelEvents.map(({ data }) => data.labelId));
		for (const l of await tx
			.select({
				id: labels.id,
				name: labels.name,
				workspaceId: labels.workspaceId,
			})
			.from(labels)
			.where(inJsonList(tx, labels.id, labelIds)))
			snap.labels.set(l.id, { name: l.name, workspaceId: l.workspaceId });
	}

	// Relations between a task and the one its event names, both ways.
	const relationEvents = byKind(["relation_added", "relation_removed"]);
	const relationOthers: string[] = [];
	if (relationEvents.length > 0) {
		const pairs = new Map<string, { f: string; t: string; ty: string }>();
		for (const { e, data } of relationEvents) {
			const other = str(data.taskId);
			const type = str(data.type);
			if (!other || !type) continue;
			relationOthers.push(other);
			pairs.set(pairKey(e.taskId, other, type), {
				f: e.taskId,
				t: other,
				ty: type,
			});
			pairs.set(pairKey(other, e.taskId, type), {
				f: other,
				t: e.taskId,
				ty: type,
			});
		}
		if (pairs.size > 0) {
			const p = jsonRows(
				tx,
				"p",
				[
					{ name: "f", type: "text" },
					{ name: "t", type: "text" },
					{ name: "ty", type: "text" },
				],
				[...pairs.values()],
			);
			for (const r of await tx
				.select()
				.from(taskRelations)
				.where(
					sql`(${taskRelations.fromTaskId}, ${taskRelations.toTaskId}, ${taskRelations.type}) IN (SELECT p.f, p.t, p.ty FROM ${p})`,
				))
				snap.relations.set(pairKey(r.fromTaskId, r.toTaskId, r.type), r);
		}
	}

	// Parents (and the ancestors a cycle check walks), epics, relations' other side.
	const parentCandidates = strings(
		byKind(["parent"]).map(({ data }) => data.from),
	);
	const epicCandidates = strings([
		...byKind(["epic"]).map(({ data }) => data.from),
		...sessionTasks.map((t) => t.epicId),
	]);
	const createdTaskIds = [
		...new Set(byKind(["created"]).map(({ e }) => e.taskId)),
	];
	const ancestors =
		parentCandidates.length > 0
			? await ancestorsOf(tx, [...parentCandidates, ...sessionIds])
			: [];
	const otherIds = strings([
		...ancestors.map((a) => a.id),
		...parentCandidates,
		...epicCandidates,
		...relationOthers,
		...sessionTasks
			.filter((t) => createdTaskIds.includes(t.id))
			.map((t) => t.parentId),
	]).filter((id) => !snap.tasks.has(id));
	if (otherIds.length > 0)
		for (const o of await tx
			.select(OTHER_COLUMNS)
			.from(tasks)
			.where(inJsonList(tx, tasks.id, otherIds)))
			snap.others.set(o.id, o);

	// Projects a live event may name (a parent's own project, say).
	const projectIds = strings([
		...[...snap.tasks.values()].map((t) => t.projectId),
		...[...snap.others.values()].map((t) => t.projectId),
	]);
	for (const p of await tx
		.select()
		.from(projects)
		.where(inJsonList(tx, projects.id, projectIds)))
		snap.projects.set(p.id, p);

	// Whether the actor reads the other side of a relation.
	for (const id of strings(relationOthers)) {
		const node = snap.tasks.get(id) ?? snap.others.get(id);
		if (!node || snap.readable.has(node.projectId)) continue;
		const known = snap.access.get(node.projectId);
		if (known) {
			if ("error" in known && !(known.error instanceof PulsoError))
				throw known.error;
			snap.readable.set(node.projectId, "project" in known);
			continue;
		}
		try {
			await loadProjectFor(ctx, actor, node.projectId, "project.read", tx, {
				memos: access.memos,
			});
			snap.readable.set(node.projectId, true);
		} catch (e) {
			if (!(e instanceof PulsoError)) throw e;
			snap.readable.set(node.projectId, false);
		}
	}

	// Cycles and milestones a task would go back to.
	const cycleIds = strings(byKind(["cycle"]).map(({ data }) => data.from));
	if (cycleIds.length > 0)
		for (const c of await tx
			.select({
				id: cycles.id,
				projectId: cycles.projectId,
				closedAt: cycles.closedAt,
			})
			.from(cycles)
			.where(inJsonList(tx, cycles.id, cycleIds)))
			snap.cycles.set(c.id, { projectId: c.projectId, closedAt: c.closedAt });
	const milestoneIds = strings(
		byKind(["milestone"]).map(({ data }) => data.from),
	);
	if (milestoneIds.length > 0)
		for (const m of await tx
			.select({
				id: milestones.id,
				workspaceId: milestones.workspaceId,
				closedAt: milestones.closedAt,
			})
			.from(milestones)
			.where(inJsonList(tx, milestones.id, milestoneIds)))
			snap.milestones.set(m.id, {
				workspaceId: m.workspaceId,
				closedAt: m.closedAt,
			});

	// An epic turned back into a task needs no live task linked to it: those
	// outside the session are counted here; the session's, in the pass.
	const typeTaskIds = [...new Set(byKind(["type"]).map(({ e }) => e.taskId))];
	if (typeTaskIds.length > 0)
		for (const l of await tx
			.select({ epicId: tasks.epicId, n: count() })
			.from(tasks)
			.where(
				and(
					inJsonList(tx, tasks.epicId, typeTaskIds),
					not(inJsonList(tx, tasks.id, taskIds)),
					isNull(tasks.deletedAt),
				),
			)
			.groupBy(tasks.epicId))
			if (l.epicId !== null) snap.epicLinks.set(l.epicId, Number(l.n));

	// Sub-tasks outside the session under a task the events created.
	if (createdTaskIds.length > 0) {
		for (const c of await tx
			.select(OTHER_COLUMNS)
			.from(tasks)
			.where(
				and(
					inJsonList(tx, tasks.parentId, createdTaskIds),
					not(inJsonList(tx, tasks.id, taskIds)),
				),
			)) {
			const list = snap.children.get(c.parentId ?? "") ?? [];
			list.push(c);
			snap.children.set(c.parentId ?? "", list);
		}
		// Someone else's later event (not an undo, not undone): events undone
		// in the pass are the owner's, so they never count either way.
		const created = byKind(["created"]).map(({ e }) => ({
			id: e.id,
			task_id: e.taskId,
			created_at: e.createdAt,
			actor_id: e.actorId,
		}));
		const c = jsonRows(
			tx,
			"c",
			[
				{ name: "id", type: "text" },
				{ name: "task_id", type: "text" },
				{ name: "created_at", type: "int" },
				{ name: "actor_id", type: "text" },
			],
			created,
		);
		for (const r of await tx
			.select({ id: sql<string>`c.id` })
			.from(c)
			.where(
				sql`EXISTS (SELECT 1 FROM ${taskEvents} WHERE ${taskEvents.taskId} = c.task_id AND (${taskEvents.createdAt} > c.created_at OR (${taskEvents.createdAt} = c.created_at AND ${taskEvents.id} > c.id)) AND ${taskEvents.undoneBy} IS NULL AND ${taskEvents.data} NOT LIKE ${UNDO_KEY} AND ((${taskEvents.actorId} IS NULL AND c.actor_id IS NOT NULL) OR (${taskEvents.actorId} IS NOT NULL AND c.actor_id IS NULL) OR ${taskEvents.actorId} <> c.actor_id))`,
			))
			snap.touchedByOther.add(r.id);
	}

	// Comments and their reactions.
	const commentIds = strings(
		byKind(["comment_added"]).map(({ data }) => data.commentId),
	);
	if (commentIds.length > 0) {
		for (const c of await tx
			.select({
				id: comments.id,
				taskId: comments.taskId,
				editedAt: comments.editedAt,
				authorId: comments.authorId,
			})
			.from(comments)
			.where(inJsonList(tx, comments.id, commentIds)))
			snap.comments.set(c.id, {
				taskId: c.taskId,
				editedAt: c.editedAt,
				authorId: c.authorId,
			});
		for (const r of await tx
			.select({ commentId: commentReactions.commentId, n: count() })
			.from(commentReactions)
			.where(inJsonList(tx, commentReactions.commentId, commentIds))
			.groupBy(commentReactions.commentId))
			snap.reactions.set(r.commentId, Number(r.n));
	}

	// `workspace.manage`: someone else's change undone on the web, or someone
	// else's comment.
	const userId = actor.kind === "user" ? actor.userId : null;
	const needsManage =
		actor.kind === "user" &&
		((!actor.token && planned.some((e) => e.actorId !== userId)) ||
			[...snap.comments.values()].some((c) => c.authorId !== userId));
	if (needsManage)
		for (const project of visible.values()) {
			const ws = project.workspaceId;
			if (snap.canManage.has(ws)) continue;
			snap.canManage.set(
				ws,
				await can(
					ctx,
					actor,
					"workspace.manage",
					{ type: "workspace", workspaceId: ws },
					tx,
					access.memos(ws),
				),
			);
		}

	// Who may not receive tasks, once per project with all its candidates.
	const candidates = new Map<string, Set<string>>();
	const candidate = (taskId: string, userId: unknown) => {
		const task = snap.tasks.get(taskId);
		if (!task || typeof userId !== "string") return;
		const set = candidates.get(task.projectId) ?? new Set();
		set.add(userId);
		candidates.set(task.projectId, set);
	};
	for (const { e, data } of byKind(["assignee_removed"]))
		candidate(e.taskId, data.userId);
	for (const { e, data } of fieldEvents)
		if (snap.fields.get(String(data.fieldId))?.kind === "person")
			candidate(e.taskId, data.from);
	const known = new Map<string, boolean>();
	for (const [projectId, users] of candidates) {
		const project = visible.get(projectId);
		if (!project) continue;
		snap.unassignable.set(
			projectId,
			new Set(await unassignable(ctx, tx, project, [...users], known)),
		);
	}

	// The later history of the same things: (task, kind) pairs only, so a
	// task's thousands of events of other kinds are never read, and `data` only
	// for the kinds whose keys say which thing (never a title or a description).
	const laterPairs = new Map<string, { task_id: string; kind: string }>();
	let since = Number.POSITIVE_INFINITY;
	for (const e of planned) {
		if (
			!UNDOABLE.includes(e.kind) ||
			e.kind === "created" ||
			e.kind === "comment_added"
		)
			continue;
		since = Math.min(since, e.createdAt);
		for (const kind of SAME_THING[e.kind]?.kinds ?? [e.kind])
			laterPairs.set(pairKey(e.taskId, kind), { task_id: e.taskId, kind });
	}
	if (laterPairs.size > 0) {
		const p = jsonRows(
			tx,
			"p",
			[
				{ name: "task_id", type: "text" },
				{ name: "kind", type: "text" },
			],
			[...laterPairs.values()],
		);
		// Kinds whose later events say which thing in their `data`: only those
		// bring it, and it is read in JS (`parseData`), exactly as 807e7ab
		// did. No JSON cast in SQL: a text PostgreSQL's json refuses (a lone
		// surrogate, say) must not fail the undo.
		const keyed = Object.entries(SAME_THING)
			.filter(([, s]) => s.keys.length > 0)
			.map(([kind]) => kind);
		const rowsLater = await tx
			.select({
				id: taskEvents.id,
				taskId: taskEvents.taskId,
				kind: taskEvents.kind,
				createdAt: taskEvents.createdAt,
				undo: sql<number>`CASE WHEN ${taskEvents.data} LIKE ${UNDO_KEY} THEN 1 ELSE 0 END`,
				data: sql<
					string | null
				>`CASE WHEN ${or(...keyed.map((k) => eq(taskEvents.kind, k)))} THEN ${taskEvents.data} END`,
			})
			.from(taskEvents)
			.where(
				and(
					sql`(${taskEvents.taskId}, ${taskEvents.kind}) IN (SELECT p.task_id, p.kind FROM ${p})`,
					sql`${taskEvents.createdAt} >= ${since}`,
					isNull(taskEvents.undoneBy),
				),
			);
		for (const r of rowsLater) {
			const list = snap.later.get(r.taskId) ?? [];
			const keys: Partial<Record<LaterKey, unknown>> = {};
			let undo = Number(r.undo) === 1;
			if (r.data !== null) {
				const data = parseData(r.data);
				undo = "undoOf" in data;
				for (const k of LATER_KEYS) if (k in data) keys[k] = data[k];
			}
			list.push({ id: r.id, kind: r.kind, createdAt: r.createdAt, undo, keys });
			snap.later.set(r.taskId, list);
		}
	}
	return snap;
}
