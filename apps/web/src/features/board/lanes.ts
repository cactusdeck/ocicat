import {
	type Lanes,
	MAX_LANES,
	type PersonDTO,
	type ProjectBriefDTO,
	type TaskCountsDTO,
	type TaskFilter,
	type TaskSummaryDTO,
	type UpdateTaskInput,
} from "@cactusdeck/pulso-shared";
import type { EpicInfo } from "../../api/search";
import type { useT } from "../../i18n";

/** The field a lane is counted and searched by: `owner` is a person's lane (see `laneKeyOf`). */
export type LaneField = "owner" | "epic" | "project";

/** What a project's board can be split into. */
export const PROJECT_LANES: readonly Lanes[] = ["none", "assignee", "epic"];
/** What the workspace's board can be split into: by project too. */
export const WORKSPACE_LANES: readonly Lanes[] = [
	"none",
	"assignee",
	"epic",
	"project",
];

/**
 * The field behind the lanes of a view, or undefined when the board has none it can draw (`allowed`
 * says which this board offers: a project's board has no project lanes).
 */
export const laneFieldOf = (
	lanes: Lanes | undefined,
	allowed: readonly Lanes[] = PROJECT_LANES,
): LaneField | undefined =>
	lanes === undefined || !allowed.includes(lanes)
		? undefined
		: lanes === "assignee"
			? "owner"
			: lanes === "epic"
				? "epic"
				: lanes === "project"
					? "project"
					: undefined;

/**
 * The lane a task is in, as the server counts it: a person's lane is the primary assignee, else the
 * first person assigned; an epic's lane is the task's own epic, else its parent's. Null = the lane
 * without a value ("Sin asignar", "Sin épica").
 */
export function laneKeyOf(
	task: Pick<
		TaskSummaryDTO,
		| "primaryAssigneeId"
		| "assigneeIds"
		| "epicId"
		| "parentEpicId"
		| "projectId"
	>,
	field: LaneField,
): string | null {
	if (field === "project") return task.projectId;
	return field === "owner"
		? (task.primaryAssigneeId ?? task.assigneeIds[0] ?? null)
		: (task.epicId ?? task.parentEpicId ?? null);
}

/**
 * Why `task` cannot go to the lane `key`, or null when it can. An epic has no epic, so it stays in
 * "Sin épica"; a sub-task whose epic comes from its parent cannot leave it for "Sin épica" (it
 * would still show its parent's); a task never changes project from the board. Returns the i18n
 * key of the reason.
 */
export function laneRefusal(
	task: Pick<TaskSummaryDTO, "type" | "epicId" | "parentEpicId" | "projectId">,
	field: LaneField,
	key: string | null,
):
	| "board.lanes.epicHasNoEpic"
	| "board.lanes.inheritedEpic"
	| "board.lanes.otherProject"
	| null {
	if (field === "project")
		return key === task.projectId ? null : "board.lanes.otherProject";
	if (field !== "epic") return null;
	if (task.type === "epic")
		return key === null ? null : "board.lanes.epicHasNoEpic";
	if (key === null && task.epicId === null && task.parentEpicId !== null)
		return "board.lanes.inheritedEpic";
	return null;
}

/**
 * The change that puts `task` in the lane `key`: a person becomes the primary assignee (and is
 * assigned when they were not); "Sin asignar" takes every person off; an epic lane sets the epic.
 */
export function lanePatch(
	task: Pick<TaskSummaryDTO, "assigneeIds">,
	field: LaneField,
	key: string | null,
): UpdateTaskInput {
	// A project lane never changes (`laneRefusal` says so before anything is sent).
	if (field === "project") return {} as UpdateTaskInput;
	if (field === "epic") return { epicId: key };
	if (key === null) return { removeAssigneeIds: [...task.assigneeIds] };
	return task.assigneeIds.includes(key)
		? { primaryAssigneeId: key }
		: { primaryAssigneeId: key, addAssigneeIds: [key] };
}

/** `task` as it reads once it is in the lane `key` (what the screen shows before the answer). */
export function inLane(
	task: TaskSummaryDTO,
	field: LaneField,
	key: string | null,
): TaskSummaryDTO {
	if (field === "project") return task;
	if (field === "epic")
		return key === null
			? { ...task, epicId: null }
			: { ...task, epicId: key, parentEpicId: null };
	if (key === null)
		return { ...task, assigneeIds: [], primaryAssigneeId: null };
	return {
		...task,
		assigneeIds: task.assigneeIds.includes(key)
			? task.assigneeIds
			: [...task.assigneeIds, key],
		primaryAssigneeId: key,
	};
}

/**
 * True when the filter leaves out a task that changed lane: its person or epic conditions no longer
 * match. `me` is the person looking (the filter's "me").
 */
export function hidesLane(
	filter: TaskFilter,
	task: TaskSummaryDTO,
	me: string | undefined,
): boolean {
	return filter.conditions.some((c) => {
		const has = (v: string) => c.values.includes(v);
		let match: boolean;
		if (c.field === "epic") {
			const epic = task.epicId ?? task.parentEpicId;
			match =
				c.values.some((v) => v !== "none" && v === epic) ||
				(has("none") && epic === null);
		} else if (c.field === "assignee") {
			const ids = c.values.map((v) => (v === "me" ? me : v));
			match =
				task.assigneeIds.some((id) => ids.includes(id)) ||
				(has("none") && task.assigneeIds.length === 0);
		} else return false;
		return match !== (c.op === "is");
	});
}

type T = ReturnType<typeof useT>;

/** The names a board's lanes are read by. */
export interface LaneNames {
	people: readonly PersonDTO[];
	epics?: readonly EpicInfo[];
	projects?: readonly ProjectBriefDTO[];
}

/**
 * What a lane is called: a person's name, an epic's reference and title, a project's name, or the
 * lane without one.
 */
export function laneName(
	field: LaneField,
	key: string | null,
	names: LaneNames,
	t: T,
): string {
	if (field === "project")
		return (
			names.projects?.find((p) => p.id === key)?.name ?? t("filter.missing")
		);
	if (field === "owner")
		return key === null
			? t("tasks.group.unassigned")
			: (names.people.find((p) => p.id === key)?.name ??
					t("tasks.row.unknownPerson"));
	if (key === null) return t("tasks.group.noEpic");
	const epic = names.epics?.find((e) => e.id === key);
	return epic ? `${epic.ref} ${epic.title}` : t("filter.missing");
}

/** One lane of the board: its key, its name, how many tasks it holds and how many per column. */
export interface Lane {
	key: string | null;
	name: string;
	count: number;
	/** Tasks per status id (from the two-level counts). */
	perStatus: ReadonlyMap<string, number>;
	/** The person of a person's lane, for the avatar. */
	person?: PersonDTO;
	/** The project of a project's lane, for its colour. */
	project?: ProjectBriefDTO;
}

/** The lanes of the board in order, and those past the first 50 ("Otros"). */
export interface LaneLayout {
	shown: Lane[];
	others: Lane[];
	/** The lane without a value, always last; null when no task is in it. */
	empty: Lane | null;
}

/**
 * Puts the counted lanes in order: people and projects by name, epics by their order (`epics` comes
 * in rank order; an epic it does not list goes after, by key). Only lanes with tasks are counted, so
 * empty ones never show. The first `MAX_LANES` with a value are shown; the rest go to "Otros"; the
 * lane without a value comes last.
 */
export function layoutLanes(
	field: LaneField,
	counts: TaskCountsDTO,
	names: LaneNames,
	t: T,
): LaneLayout {
	const lanes = counts.groups
		.filter((g) => g.count > 0)
		.map((g): Lane => {
			const person =
				field === "owner" && g.key !== null
					? names.people.find((p) => p.id === g.key)
					: undefined;
			const project =
				field === "project"
					? names.projects?.find((p) => p.id === g.key)
					: undefined;
			return {
				key: g.key,
				name: laneName(field, g.key, names, t),
				count: g.count,
				perStatus: new Map(
					(g.sub ?? []).flatMap((s) =>
						s.key === null ? [] : [[s.key, s.count] as const],
					),
				),
				...(person ? { person } : {}),
				...(project ? { project } : {}),
			};
		});
	const valued = lanes.filter((lane) => lane.key !== null);
	const empty = lanes.find((lane) => lane.key === null) ?? null;
	const rankOf = new Map((names.epics ?? []).map((e, i) => [e.id, i]));
	const collator = new Intl.Collator(undefined, { sensitivity: "base" });
	valued.sort((a, b) => {
		if (field === "epic") {
			const ra = rankOf.get(a.key ?? "") ?? Number.POSITIVE_INFINITY;
			const rb = rankOf.get(b.key ?? "") ?? Number.POSITIVE_INFINITY;
			if (ra !== rb) return ra - rb;
		} else {
			const byName = collator.compare(a.name, b.name);
			if (byName !== 0) return byName;
		}
		return (a.key ?? "") < (b.key ?? "") ? -1 : 1;
	});
	return {
		shown: valued.slice(0, MAX_LANES),
		others: valued.slice(MAX_LANES),
		empty,
	};
}
