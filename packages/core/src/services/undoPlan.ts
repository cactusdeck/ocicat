import {
	type FieldValue,
	MAX_ASSIGNEES,
	MAX_LABELS,
	normalizeSearch,
	PulsoError,
	type StatusCategory,
	type TaskEventKind,
} from "@cactusdeck/pulso-shared";
import type { Actor, Ctx } from "../ctx";
import {
	labelRemovedEvent,
	newOrderedId,
	statusEvent,
	type TaskEventsEntry,
} from "./events";
import type { ProjectRow } from "./projects";
import { completedAtFor } from "./statuses";
import type { TaskRow } from "./taskReads";
import {
	type Assignee,
	type EventRow,
	FAMILIES,
	type OtherTask,
	pairKey,
	parseData,
	type Relation,
	SAME_THING,
	str,
	UNDOABLE,
	type UndoableKind,
	type UndoSnapshot,
} from "./undoSnapshot";

// The engine of undo (E3-04b): `loadUndoSnapshot` (undoSnapshot.ts) reads,
// table by table, all that undoing a list of history events may look at;
// `decideUndo` runs the rules of 807e7ab's undo.ts in memory over that state,
// in the same order and with the same reasons, and returns every write;
// `applyUndo` (undoApply.ts) writes them by sets. Nothing here writes.

export type UndoReason = "changed_since" | "not_undoable" | "forbidden";
export type Outcome = { ok: true } | { ok: false; reason: UndoReason };
const ok: Outcome = { ok: true };
const no = (reason: UndoReason): Outcome => ({ ok: false, reason });

/** An undo's own event, by its key `undoOf` (never by a value). */
const isUndoEvent = (row: EventRow) => "undoOf" in parseData(row.data);

/**
 * Changes undo can reverse: those made with a token (an agent's), GitHub's
 * moves (the system actor named "GitHub") and the changes of a system run
 * (a system actor with a `runId`, stored as `agent_session_id`); only a
 * workspace admin with a browser session may undo the last two
 * (`authorize`). Other web changes are not undoable: the web is not an agent
 * surface. Nor are other system changes (the roll-over of cycles, imports).
 */
function undoableOrigin(row: EventRow): boolean {
	return (
		row.tokenId !== null ||
		(row.via === "system" &&
			(row.clientName === "GitHub" || row.agentSessionId !== null))
	);
}

type Scalar =
	| "title"
	| "description"
	| "priority"
	| "estimate"
	| "startDate"
	| "dueDate"
	| "parentId"
	| "type"
	| "epicId"
	| "cycleId"
	| "milestoneId"
	| "primaryAssigneeId";

const SCALARS: Record<string, Scalar> = {
	title: "title",
	description: "description",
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

const sameValue = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

// ---------------------------------------------------------------- decision

/** What `applyUndo` writes; computed from the final state of the pass. */
export interface UndoWrites {
	/** Per task, the columns that end different (as in the pass). */
	tasks: { id: string; set: Partial<TaskRow> }[];
	assignees: {
		remove: { taskId: string; userId: string }[];
		add: { taskId: string; userId: string; createdAt: number }[];
	};
	labels: {
		remove: { taskId: string; labelId: string }[];
		add: { taskId: string; labelId: string }[];
	};
	relations: {
		remove: string[];
		add: Omit<Relation, "id">[];
	};
	fieldValues: {
		taskId: string;
		fieldId: string;
		kind: string;
		value: FieldValue;
	}[];
	comments: string[];
	/** Pending agent deliveries to drop: per (task, person), and every one of a task. */
	deliveries: { pairs: { taskId: string; userId: string }[]; tasks: string[] };
	/** Tasks whose claims go (deleted, or back to a closed status). */
	claims: string[];
	/** Agents to wake, task by task, in the order of the pass. */
	wakeups: {
		task: Pick<TaskRow, "id" | "number">;
		project: ProjectRow;
		userIds: string[];
	}[];
}

/** One live event of the pass, before the final one for the touched tasks. */
export type LiveNote = {
	op: "comments" | "deleted" | "updated";
	task: Pick<TaskRow, "id" | "number">;
	project: ProjectRow;
};

/**
 * What became of one group: its members and outcome, or `hidden` (a task the
 * actor cannot see: nothing is done and nothing is said about it).
 */
export type UndoResult =
	| { hidden: false; members: EventRow[]; outcome: Outcome }
	| { hidden: true; eventId: string };

export interface UndoDecision {
	/** One per group, in the order of `rows`. */
	results: UndoResult[];
	writes: UndoWrites;
	/** The history the undo writes, in the order it decided it, one entry per event. */
	entries: TaskEventsEntry[];
	/** Each undone event and the first event its own undo wrote. */
	marks: { eventId: string; undoneBy: string }[];
	/** `notes` in order (per group: comments, then each deleted task and its parent), then `touched`. */
	live: { notes: LiveNote[]; touched: string[] };
}

/** Journal of the pass: every change to its state can be taken back (a group is all or nothing). */
class Journal {
	private readonly undo: (() => void)[] = [];
	mark(): number {
		return this.undo.length;
	}
	rollback(mark: number): void {
		while (this.undo.length > mark) this.undo.pop()?.();
	}
	put<K, V>(map: Map<K, V>, key: K, value: V | undefined): void {
		const had = map.has(key);
		const old = map.get(key);
		this.undo.push(() => {
			if (had) map.set(key, old as V);
			else map.delete(key);
		});
		if (value === undefined) map.delete(key);
		else map.set(key, value);
	}
	push<T>(list: T[], item: T): void {
		list.push(item);
		this.undo.push(() => {
			list.pop();
		});
	}
}

interface Applied {
	touched: Set<string>;
	comments: { task: TaskRow; project: ProjectRow }[];
	deleted: { task: TaskRow; project: ProjectRow }[];
}

interface Env {
	row: EventRow;
	data: Record<string, unknown>;
	task: TaskRow;
	project: ProjectRow;
	applied: Applied;
	/** The events this undo writes, in order; the first one's id is `undone_by`. */
	emit(
		taskId: string,
		kind: TaskEventKind,
		data: Record<string, unknown>,
	): void;
	firstId: string;
}

const HIDDEN = Symbol("hidden");

/** The state of the pass over the snapshot, and the rules of 807e7ab over it. */
class Pass {
	private readonly j = new Journal();
	private readonly at: number;
	readonly tasks: Map<string, TaskRow>;
	private readonly assignees: Map<string, Assignee[]>;
	private readonly taskLabels: Map<string, string[]>;
	private readonly relations: Map<string, Relation | Omit<Relation, "id">>;
	private readonly values: Map<string, FieldValue>;
	private readonly fieldWrites = new Map<
		string,
		UndoWrites["fieldValues"][number]
	>();
	private readonly deletedComments = new Map<string, true>();
	private readonly undone = new Map<string, string>();
	readonly entries: TaskEventsEntry[] = [];
	readonly marks: { eventId: string; undoneBy: string }[] = [];
	readonly claims: string[] = [];
	readonly deliveryPairs: { taskId: string; userId: string }[] = [];
	readonly deliveryTasks: string[] = [];
	readonly wakeups: {
		task: Pick<TaskRow, "id" | "number">;
		project: ProjectRow;
		userId: string;
	}[] = [];
	private readonly cancelled = new Map<number, true>();
	readonly notes: LiveNote[] = [];
	readonly touched = new Set<string>();

	constructor(
		private readonly ctx: Ctx,
		private readonly actor: Actor,
		private readonly snap: UndoSnapshot,
	) {
		this.at = ctx.now();
		this.tasks = new Map(snap.tasks);
		this.assignees = new Map(snap.assignees);
		this.taskLabels = new Map(snap.taskLabels);
		this.relations = new Map(snap.relations);
		this.values = new Map(snap.values);
	}

	// ------------------------------------------------------------ state

	private node(id: string): OtherTask | undefined {
		return this.tasks.get(id) ?? this.snap.others.get(id);
	}

	private live(id: string): boolean {
		const t = this.node(id);
		return !!t && t.deletedAt === null;
	}

	private setTask(id: string, patch: Partial<TaskRow>): void {
		const task = this.tasks.get(id);
		if (task) this.j.put(this.tasks, id, { ...task, ...patch });
	}

	private assigneesOf(taskId: string): Assignee[] {
		return this.assignees.get(taskId) ?? [];
	}

	private labelsOf(taskId: string): string[] {
		return this.taskLabels.get(taskId) ?? [];
	}

	private event(id: string): EventRow {
		const e = this.snap.events.get(id);
		if (!e) throw new Error(`undo: event ${id} not in the snapshot`);
		const undoneBy = this.undone.get(id);
		return undoneBy === undefined ? e : { ...e, undoneBy };
	}

	/** Cancels the wake-ups this pass queued for (task, person), or for the whole task. */
	private dropPending(taskId: string, userId?: string): void {
		for (const [i, w] of this.wakeups.entries())
			if (
				w.task.id === taskId &&
				(userId === undefined || w.userId === userId) &&
				!this.cancelled.has(i)
			)
				this.j.put(this.cancelled, i, true);
		if (userId === undefined) this.j.push(this.deliveryTasks, taskId);
		else this.j.push(this.deliveryPairs, { taskId, userId });
	}

	// ------------------------------------------------------------ checks

	private authorize(row: EventRow, project: ProjectRow): Outcome {
		const { actor, snap } = this;
		if (actor.kind !== "user") return no("forbidden");
		if (actor.token) {
			// A change made on the web (no token) is not undoable: say that, once the token may write.
			if (row.tokenId !== null && actor.token.id !== row.tokenId)
				return no("forbidden");
		} else if (
			row.actorId !== actor.userId &&
			!snap.canManage.get(project.workspaceId)
		)
			return no("forbidden");
		if (!snap.canWrite.get(project.id)) return no("forbidden");
		if (actor.token && row.tokenId === null) return no("not_undoable");
		return ok;
	}

	private groupOf(row: EventRow): EventRow[] {
		const family = FAMILIES.find((f) => f.includes(row.kind));
		if (!family) return [row];
		return this.snap.siblings
			.filter(
				(e) =>
					e.taskId === row.taskId &&
					e.createdAt === row.createdAt &&
					e.via === row.via &&
					e.actorId === row.actorId &&
					e.tokenId === row.tokenId &&
					e.agentSessionId === row.agentSessionId &&
					e.clientName === row.clientName &&
					family.includes(e.kind) &&
					!this.undone.has(e.id),
			)
			.map((e) => this.event(e.id))
			.filter((e) => e.id === row.id || !isUndoEvent(e))
			.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
	}

	/**
	 * Whether the task's history has a later change to the same field (or the
	 * same assignee, label or relation) that is still standing: not undone
	 * before or in this pass, not an undo itself and not part of this group.
	 */
	private changedLater(row: EventRow, groupIds: ReadonlySet<string>): boolean {
		const same = SAME_THING[row.kind] ?? { kinds: [row.kind], keys: [] };
		const mine = parseData(row.data);
		return (this.snap.later.get(row.taskId) ?? []).some(
			(e) =>
				same.kinds.includes(e.kind) &&
				(e.createdAt > row.createdAt ||
					(e.createdAt === row.createdAt && e.id > row.id)) &&
				!this.undone.has(e.id) &&
				!groupIds.has(e.id) &&
				!e.undo &&
				same.keys.every((k) => e.keys[k] === mine[k]),
		);
	}

	private validParent(task: TaskRow, parentId: string): boolean {
		if (parentId === task.id) return false;
		const parent = this.node(parentId);
		if (!parent || parent.projectId !== task.projectId || parent.deletedAt)
			return false;
		// Walk up from the candidate: reaching this task means it descends from it.
		const seen = new Set<string>([parentId]);
		let cur = parent.parentId;
		while (cur !== null && !seen.has(cur)) {
			if (cur === task.id) return false;
			seen.add(cur);
			cur = this.node(cur)?.parentId ?? null;
		}
		return true;
	}

	private validEpic(task: TaskRow, epicId: string): boolean {
		if (task.type === "epic" || epicId === task.id) return false;
		const epic = this.node(epicId);
		return (
			!!epic &&
			epic.projectId === task.projectId &&
			epic.type === "epic" &&
			!epic.deletedAt
		);
	}

	private isLiveEpic(epicId: string): boolean {
		const epic = this.node(epicId);
		return !!epic && epic.type === "epic" && epic.deletedAt === null;
	}

	private linkedToEpic(epicId: string): number {
		let n = this.snap.epicLinks.get(epicId) ?? 0;
		for (const t of this.tasks.values())
			if (t.epicId === epicId && t.deletedAt === null) n += 1;
		return n;
	}

	private assignable(project: ProjectRow, userId: string): boolean {
		return !this.snap.unassignable.get(project.id)?.has(userId);
	}

	// ------------------------------------------------------------ handlers

	/** title, description, priority, estimate, dates, parent, type, epic, cycle, milestone, primary assignee. */
	private scalar(env: Env, kind: string): Outcome {
		const column = SCALARS[kind];
		const { data, task, project } = env;
		if (!column || !("from" in data) || !("to" in data))
			return no("not_undoable");
		const current = task[column];
		// changed_since: the column no longer holds the value this event wrote.
		if (!sameValue(current, data.to)) return no("changed_since");
		const from = (data.from ?? null) as TaskRow[Scalar];
		if (column === "startDate" || column === "dueDate") {
			const start = column === "startDate" ? from : task.startDate;
			const due = column === "dueDate" ? from : task.dueDate;
			if (typeof start === "string" && typeof due === "string" && start > due)
				return no("changed_since");
		}
		if (column === "parentId" && typeof from === "string")
			if (!this.validParent(task, from)) return no("changed_since");
		if (column === "epicId" && typeof from === "string")
			if (!this.validEpic(task, from)) return no("not_undoable");
		if (column === "cycleId" && typeof from === "string") {
			// The cycle it came from may be closed or gone by now.
			const cycle = this.snap.cycles.get(from);
			if (
				!cycle ||
				cycle.projectId !== task.projectId ||
				cycle.closedAt !== null
			)
				return no("not_undoable");
		}
		if (column === "milestoneId" && typeof from === "string") {
			const m = this.snap.milestones.get(from);
			if (!m || m.workspaceId !== project.workspaceId || m.closedAt !== null)
				return no("not_undoable");
		}
		// Back to epic drops a link to an epic in the trash (it shows as no epic).
		let dropDeadEpic = false;
		if (column === "type" && typeof from === "string") {
			// Back to epic needs no epic of its own; away from epic needs no linked tasks.
			if (from === "epic" && task.epicId !== null) {
				if (this.isLiveEpic(task.epicId)) return no("not_undoable");
				dropDeadEpic = true;
			}
			if (task.type === "epic" && this.linkedToEpic(task.id) > 0)
				return no("not_undoable");
		}
		if (column === "primaryAssigneeId" && typeof from === "string")
			if (!this.assigneesOf(task.id).some((a) => a.userId === from))
				return no("changed_since");
		const patch: Partial<TaskRow> = { [column]: from, updatedAt: this.at };
		if (column === "title" && typeof from === "string")
			patch.searchText = normalizeSearch(from);
		if (dropDeadEpic) patch.epicId = null;
		this.setTask(task.id, patch);
		env.emit(task.id, kind as TaskEventKind, { from: current, to: from });
		env.applied.touched.add(task.id);
		if (column === "parentId")
			// Both parents' sub-task counts move.
			for (const id of [current, from])
				if (typeof id === "string") env.applied.touched.add(id);
		return ok;
	}

	/** A custom field value: back to `from` if it still holds `to`; `not_undoable` once the field (or the option) is gone. */
	private field(env: Env): Outcome {
		const { task, data, project } = env;
		const fieldId = str(data.fieldId);
		if (!fieldId || !("from" in data) || !("to" in data))
			return no("not_undoable");
		const def = this.snap.fields.get(fieldId);
		if (!def || def.projectId !== task.projectId) return no("not_undoable");
		const key = pairKey(task.id, fieldId);
		const current = this.values.get(key) ?? null;
		if (!sameValue(current, data.to)) return no("changed_since");
		const from =
			typeof data.from === "string" || typeof data.from === "number"
				? data.from
				: null;
		if (def.kind === "select" && typeof from === "string")
			if (this.snap.options.get(from) !== fieldId) return no("not_undoable");
		if (def.kind === "person" && typeof from === "string")
			if (!this.assignable(project, from)) return no("changed_since");
		// What `writeFieldValue` stores, as `readFieldValues` reads it back.
		const stored =
			from === null
				? undefined
				: def.kind === "number"
					? Number(from)
					: String(from);
		this.j.put(this.values, key, stored);
		this.j.put(this.fieldWrites, key, {
			taskId: task.id,
			fieldId,
			kind: def.kind,
			value: from,
		});
		this.setTask(task.id, { updatedAt: this.at });
		env.emit(task.id, "field", {
			fieldId,
			name: def.name,
			kind: def.kind,
			from: current,
			to: from,
		});
		env.applied.touched.add(task.id);
		return ok;
	}

	private status(env: Env): Outcome {
		const { task, project, data } = env;
		const to = str(data.to);
		const from = str(data.from);
		if (!to || !from) return no("not_undoable");
		const origin = this.snap.statuses.get(from);
		// The status the task came from was deleted: there is nowhere to go back to.
		if (!origin || origin.projectId !== project.id) return no("not_undoable");
		if (task.statusId !== to) return no("changed_since");
		const now = this.snap.statuses.get(task.statusId);
		this.setTask(task.id, {
			statusId: origin.id,
			completedAt: completedAtFor(
				origin.category as StatusCategory,
				typeof data.fromCompletedAt === "number"
					? data.fromCompletedAt
					: task.completedAt,
				this.at,
			),
			updatedAt: this.at,
		});
		const e = statusEvent(
			{ id: task.statusId, name: now?.name ?? "" },
			{ id: origin.id, name: origin.name },
		);
		env.emit(task.id, "status", e.data);
		if (origin.category === "done" || origin.category === "canceled")
			this.j.push(this.claims, task.id);
		env.applied.touched.add(task.id);
		return ok;
	}

	private assigneeAdded(env: Env): Outcome {
		const { task, data } = env;
		const userId = str(data.userId);
		if (!userId) return no("not_undoable");
		const current = this.assigneesOf(task.id);
		if (!current.some((a) => a.userId === userId)) return no("changed_since");
		this.j.put(
			this.assignees,
			task.id,
			current.filter((a) => a.userId !== userId),
		);
		// The agent was woken (or about to be) for an assignment that no longer stands.
		this.dropPending(task.id, userId);
		env.emit(task.id, "assignee_removed", { userId });
		const patch: Partial<TaskRow> = { updatedAt: this.at };
		if (task.primaryAssigneeId === userId) {
			patch.primaryAssigneeId = null;
			env.emit(task.id, "primary_assignee", { from: userId, to: null });
		}
		this.setTask(task.id, patch);
		env.applied.touched.add(task.id);
		return ok;
	}

	private assigneeRemoved(env: Env): Outcome {
		const { task, data, project } = env;
		const userId = str(data.userId);
		if (!userId) return no("not_undoable");
		const current = this.assigneesOf(task.id);
		if (
			current.some((a) => a.userId === userId) ||
			current.length >= MAX_ASSIGNEES
		)
			return no("changed_since");
		if (!this.assignable(project, userId)) return no("changed_since");
		this.j.put(this.assignees, task.id, [
			...current,
			{ userId, createdAt: this.at },
		]);
		this.setTask(task.id, { updatedAt: this.at });
		this.j.push(this.wakeups, { task, project, userId });
		env.emit(task.id, "assignee_added", { userId });
		env.applied.touched.add(task.id);
		return ok;
	}

	private labelAdded(env: Env): Outcome {
		const { task, data } = env;
		const labelId = str(data.labelId);
		if (!labelId) return no("not_undoable");
		const current = this.labelsOf(task.id);
		if (!current.includes(labelId)) return no("changed_since");
		const label = this.snap.labels.get(labelId);
		this.j.put(
			this.taskLabels,
			task.id,
			current.filter((l) => l !== labelId),
		);
		this.setTask(task.id, { updatedAt: this.at });
		const removed = labelRemovedEvent({ id: labelId, name: label?.name ?? "" });
		env.emit(task.id, "label_removed", removed.data);
		env.applied.touched.add(task.id);
		return ok;
	}

	private labelRemoved(env: Env): Outcome {
		const { task, data, project } = env;
		const labelId = str(data.labelId);
		if (!labelId) return no("not_undoable");
		const current = this.labelsOf(task.id);
		if (current.includes(labelId) || current.length >= MAX_LABELS)
			return no("changed_since");
		const label = this.snap.labels.get(labelId);
		if (!label || label.workspaceId !== project.workspaceId)
			return no("changed_since");
		this.j.put(this.taskLabels, task.id, [...current, labelId]);
		this.setTask(task.id, { updatedAt: this.at });
		env.emit(task.id, "label_added", { labelId });
		env.applied.touched.add(task.id);
		return ok;
	}

	/** The relation an event of `task` talks about, as the pass has it. */
	private relationOf(env: Env) {
		const { task, data } = env;
		const other = str(data.taskId);
		const type = str(data.type);
		const outgoing = data.direction === "outgoing";
		if (!other || !type || (!outgoing && data.direction !== "incoming"))
			return null;
		const from = outgoing ? task.id : other;
		const to = outgoing ? other : task.id;
		const key = pairKey(from, to, type);
		return { other, type, from, to, key, rel: this.relations.get(key) ?? null };
	}

	private relationAdded(env: Env): Outcome {
		const { task } = env;
		const info = this.relationOf(env);
		if (!info) return no("not_undoable");
		if (!info.rel) return no("changed_since");
		this.j.put(this.relations, info.key, undefined);
		const outgoing = info.from === task.id;
		env.emit(task.id, "relation_removed", {
			type: info.type,
			taskId: info.other,
			direction: outgoing ? "outgoing" : "incoming",
		});
		if (this.live(info.other)) {
			env.emit(info.other, "relation_removed", {
				type: info.type,
				taskId: task.id,
				direction: outgoing ? "incoming" : "outgoing",
			});
			env.applied.touched.add(info.other);
		}
		env.applied.touched.add(task.id);
		return ok;
	}

	private relationRemoved(env: Env): Outcome {
		const { task } = env;
		const info = this.relationOf(env);
		if (!info) return no("not_undoable");
		if (!this.live(info.other)) return no("changed_since");
		const other = this.node(info.other);
		if (!other || !this.snap.readable.get(other.projectId))
			return no("changed_since");
		// Any relation of that type between the two, in either direction, blocks it
		// (the same rule `addRelation` applies).
		if (
			this.relations.has(info.key) ||
			this.relations.has(pairKey(info.to, info.from, info.type))
		)
			return no("changed_since");
		const { actor } = this;
		this.j.put(this.relations, info.key, {
			fromTaskId: info.from,
			toTaskId: info.to,
			type: info.type,
			createdBy: actor.kind === "user" ? actor.userId : null,
			createdAt: this.at,
		});
		const outgoing = info.from === task.id;
		env.emit(task.id, "relation_added", {
			type: info.type,
			taskId: info.other,
			direction: outgoing ? "outgoing" : "incoming",
		});
		env.emit(info.other, "relation_added", {
			type: info.type,
			taskId: task.id,
			direction: outgoing ? "incoming" : "outgoing",
		});
		env.applied.touched.add(task.id);
		env.applied.touched.add(info.other);
		return ok;
	}

	/**
	 * `created` -> soft-delete the task (no `mcp_allow_delete` check). Allowed
	 * only if nobody else touched the task after, and no one else's sub-task
	 * hangs under it.
	 */
	private created(env: Env): Outcome {
		const { task, project, row } = env;
		if (this.snap.touchedByOther.has(row.id)) return no("changed_since");
		// Sub-tasks someone else put under it are work this undo would orphan.
		const foreign = (c: OtherTask) =>
			c.parentId === task.id &&
			c.deletedAt === null &&
			(row.actorId === null ||
				c.createdBy === null ||
				c.createdBy !== row.actorId);
		if (
			(this.snap.children.get(task.id) ?? []).some(foreign) ||
			[...this.tasks.values()].some(foreign)
		)
			return no("changed_since");
		this.setTask(task.id, { deletedAt: this.at, updatedAt: this.at });
		this.j.push(this.claims, task.id);
		this.j.push(this.entries, {
			taskId: task.id,
			events: [{ kind: "deleted", data: { undoOf: row.id }, id: env.firstId }],
		});
		this.dropPending(task.id);
		env.applied.deleted.push({ task, project });
		return ok;
	}

	/** `comment_added` -> delete the comment if it has no edits and no reactions. */
	private commentAdded(env: Env): Outcome {
		const { task, project, data } = env;
		const commentId = str(data.commentId);
		if (!commentId) return no("not_undoable");
		const comment = this.snap.comments.get(commentId);
		if (
			!comment ||
			comment.taskId !== task.id ||
			this.deletedComments.has(commentId) ||
			comment.editedAt !== null
		)
			return no("changed_since");
		if ((this.snap.reactions.get(commentId) ?? 0) > 0)
			return no("changed_since");
		// The same rule as deleting a comment by hand: its author or a workspace admin.
		const { actor } = this;
		const own = actor.kind === "user" && comment.authorId === actor.userId;
		if (!own && !this.snap.canManage.get(project.workspaceId))
			return no("forbidden");
		this.j.put(this.deletedComments, commentId, true);
		env.emit(task.id, "comment_removed", { commentId });
		env.applied.comments.push({ task, project });
		return ok;
	}

	private handle(kind: UndoableKind, env: Env): Outcome {
		switch (kind) {
			case "created":
				return this.created(env);
			case "status":
				return this.status(env);
			case "field":
				return this.field(env);
			case "assignee_added":
				return this.assigneeAdded(env);
			case "assignee_removed":
				return this.assigneeRemoved(env);
			case "label_added":
				return this.labelAdded(env);
			case "label_removed":
				return this.labelRemoved(env);
			case "relation_added":
				return this.relationAdded(env);
			case "relation_removed":
				return this.relationRemoved(env);
			case "comment_added":
				return this.commentAdded(env);
			default:
				return this.scalar(env, kind);
		}
	}

	// ------------------------------------------------------------ engine

	/** Undoes one member on the pass's state; nothing changes unless it succeeds. */
	private member(
		member: EventRow,
		project: ProjectRow,
		applied: Applied,
		groupIds: ReadonlySet<string>,
	): Outcome {
		const task = this.tasks.get(member.taskId);
		if (!task)
			throw new Error(`undo: task ${member.taskId} not in the snapshot`);
		if (task.deletedAt !== null) return no("changed_since");
		// `created` and `comment_added` have their own rules for what came after.
		if (
			member.kind !== "created" &&
			member.kind !== "comment_added" &&
			this.changedLater(member, groupIds)
		)
			return no("changed_since");
		// Ids in the order the events are decided: history sorts by them.
		const firstId = newOrderedId(this.ctx);
		const events: {
			taskId: string;
			kind: TaskEventKind;
			data: Record<string, unknown>;
		}[] = [];
		const mark = this.j.mark();
		const outcome = this.handle(member.kind as UndoableKind, {
			row: member,
			data: parseData(member.data),
			task,
			project,
			applied,
			firstId,
			emit: (taskId, kind, data) =>
				events.push({ taskId, kind, data: { ...data, undoOf: member.id } }),
		});
		if (!outcome.ok) {
			this.j.rollback(mark);
			return outcome;
		}
		for (const [i, e] of events.entries())
			this.j.push(this.entries, {
				taskId: e.taskId,
				events: [
					{
						kind: e.kind,
						data: e.data,
						id: i === 0 ? firstId : newOrderedId(this.ctx),
					},
				],
			});
		this.j.push(this.marks, { eventId: member.id, undoneBy: firstId });
		this.j.put(this.undone, member.id, firstId);
		return ok;
	}

	/**
	 * Undoes the event and the events of its call that depend on it (see
	 * `FAMILIES`) as ONE change: all of them or none. Members that depend on a
	 * later one are retried once the rest is done. `HIDDEN` for a task the
	 * actor cannot read.
	 */
	group(
		fresh: EventRow,
	): { hidden: false; members: EventRow[]; outcome: Outcome } | typeof HIDDEN {
		const row = this.event(fresh.id);
		const task = this.tasks.get(row.taskId);
		const access = task && this.snap.access.get(task.projectId);
		if (!task || !access)
			throw new Error(`undo: task ${row.taskId} not in the snapshot`);
		if ("error" in access) {
			if (
				access.error instanceof PulsoError &&
				access.error.code === "not_found"
			)
				return HIDDEN;
			throw access.error;
		}
		const { project } = access;
		const alone = (outcome: Outcome) => ({
			hidden: false as const,
			members: [row],
			outcome,
		});
		const allowed = this.authorize(row, project);
		if (!allowed.ok) return alone(allowed);
		if (
			!undoableOrigin(row) ||
			row.undoneBy !== null ||
			isUndoEvent(row) ||
			!UNDOABLE.includes(row.kind)
		)
			return alone(no("not_undoable"));
		if (task.deletedAt !== null || project.archivedAt !== null)
			return alone(no("changed_since"));
		const members = this.groupOf(row);
		const groupIds = new Set(members.map((m) => m.id));
		const applied: Applied = { touched: new Set(), comments: [], deleted: [] };
		const mark = this.j.mark();
		let remaining = members;
		let last: Outcome = no("changed_since");
		while (remaining.length > 0) {
			const next: EventRow[] = [];
			for (const m of remaining) {
				const out = this.member(m, project, applied, groupIds);
				if (!out.ok) {
					next.push(m);
					last = out;
				}
			}
			if (next.length === remaining.length) {
				this.j.rollback(mark);
				return { hidden: false, members, outcome: last };
			}
			remaining = next;
		}
		for (const id of applied.touched) this.touched.add(id);
		for (const c of applied.comments)
			this.notes.push({ op: "comments", task: c.task, project: c.project });
		for (const d of applied.deleted) {
			this.notes.push({ op: "deleted", task: d.task, project: d.project });
			const parentId = d.task.parentId;
			const parent = parentId === null ? undefined : this.node(parentId);
			const parentProject = parent && this.snap.projects.get(parent.projectId);
			if (parent && parent.deletedAt === null && parentProject)
				this.notes.push({
					op: "updated",
					task: parent,
					project: parentProject,
				});
		}
		return { hidden: false, members, outcome: ok };
	}

	/** The final state against the snapshot: what to write. */
	writes(): UndoWrites {
		const { snap } = this;
		const out: UndoWrites = {
			tasks: [],
			assignees: { remove: [], add: [] },
			labels: { remove: [], add: [] },
			relations: { remove: [], add: [] },
			fieldValues: [...this.fieldWrites.values()],
			comments: [...this.deletedComments.keys()],
			deliveries: { pairs: this.deliveryPairs, tasks: this.deliveryTasks },
			claims: [...new Set(this.claims)],
			wakeups: [],
		};
		for (const [id, task] of this.tasks) {
			const before = snap.tasks.get(id);
			if (!before || before === task) continue;
			const set: Partial<TaskRow> = {};
			for (const k of TASK_COLUMNS)
				if (task[k] !== before[k])
					(set as Record<string, unknown>)[k] = task[k];
			if (Object.keys(set).length > 0) out.tasks.push({ id, set });
		}
		for (const [taskId, list] of this.assignees) {
			const before = snap.assignees.get(taskId) ?? [];
			if (before === list) continue;
			const same = (a: Assignee, b: Assignee) =>
				a.userId === b.userId && a.createdAt === b.createdAt;
			for (const a of before)
				if (!list.some((b) => same(a, b)))
					out.assignees.remove.push({ taskId, userId: a.userId });
			for (const a of list)
				if (!before.some((b) => same(a, b)))
					out.assignees.add.push({ taskId, ...a });
		}
		for (const [taskId, list] of this.taskLabels) {
			const before = snap.taskLabels.get(taskId) ?? [];
			if (before === list) continue;
			for (const labelId of before)
				if (!list.includes(labelId))
					out.labels.remove.push({ taskId, labelId });
			for (const labelId of list)
				if (!before.includes(labelId)) out.labels.add.push({ taskId, labelId });
		}
		const keys = new Set([...snap.relations.keys(), ...this.relations.keys()]);
		for (const key of keys) {
			const before = snap.relations.get(key);
			const now = this.relations.get(key);
			if (before === now) continue;
			if (before) out.relations.remove.push(before.id);
			if (now) out.relations.add.push(now);
		}
		for (const [i, w] of this.wakeups.entries()) {
			if (this.cancelled.has(i)) continue;
			const prev = out.wakeups.at(-1);
			// Consecutive wake-ups of one task go in one call (and one insert).
			if (prev && prev.task.id === w.task.id) prev.userIds.push(w.userId);
			else
				out.wakeups.push({
					task: w.task,
					project: w.project,
					userIds: [w.userId],
				});
		}
		return out;
	}
}

/** The columns of `tasks` an undo may change. */
export const TASK_COLUMNS = [
	"title",
	"description",
	"priority",
	"estimate",
	"startDate",
	"dueDate",
	"parentId",
	"type",
	"epicId",
	"cycleId",
	"milestoneId",
	"primaryAssigneeId",
	"statusId",
	"completedAt",
	"deletedAt",
	"updatedAt",
	"searchText",
] as const satisfies readonly (keyof TaskRow)[];

/**
 * Decides the undo of `rows` (newest first, as `undoSession` reads them) in
 * memory, with the rules, order and reasons of 807e7ab's undo.ts: per row,
 * its group (`FAMILIES`) all or nothing, a row already handled as a member
 * skipped. A group on a task the actor cannot read is `hidden`; any other
 * error of that check is thrown. Ids of the new events come from
 * `newOrderedId` in the order they are decided.
 */
export function decideUndo(
	ctx: Ctx,
	actor: Actor,
	snap: UndoSnapshot,
	rows: EventRow[],
): UndoDecision {
	const pass = new Pass(ctx, actor, snap);
	const results: UndoDecision["results"] = [];
	const handled = new Set<string>();
	for (const e of rows) {
		if (handled.has(e.id)) continue;
		handled.add(e.id);
		const result = pass.group(e);
		if (result === HIDDEN) {
			results.push({ hidden: true, eventId: e.id });
			continue;
		}
		for (const m of result.members) handled.add(m.id);
		results.push(result);
	}
	return {
		results,
		writes: pass.writes(),
		entries: pass.entries,
		marks: pass.marks,
		live: { notes: pass.notes, touched: [...pass.touched] },
	};
}
