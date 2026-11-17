import type {
	CycleDTO,
	MoveTaskInput,
	TaskSummaryDTO,
	ViewConfig,
} from "@cactusdeck/pulso-shared";
import { arrayMove } from "@dnd-kit/sortable";

type BacklogConfig = Pick<ViewConfig, "filter" | "sort">;

const OPEN = {
	field: "statusCategory",
	op: "is",
	values: ["unstarted", "started"],
} as const satisfies ViewConfig["filter"]["conditions"][number];

/**
 * The backlog is the project's open tasks (`unstarted`, `started`) with no cycle or in one that has
 * ended or closed (`cycle is backlog`, the server works it out from the day we send), in the
 * project's own order. Nothing else about the list is chosen by the person.
 */
export const BACKLOG_CONFIG: BacklogConfig = {
	filter: {
		conditions: [OPEN, { field: "cycle", op: "is", values: ["backlog"] }],
	},
	sort: { field: "rank", dir: "asc" },
};

/** With cycles off the backlog ignores cycles: every open task, also one left in a cycle. */
export const BACKLOG_CONFIG_NO_CYCLES: BacklogConfig = {
	filter: { conditions: [OPEN] },
	sort: { field: "rank", dir: "asc" },
};

/** The backlog's list for a project (one stable object each, so the cache key stays the same). */
export const backlogConfig = (
	project: { cyclesEnabled: boolean } | undefined,
): BacklogConfig =>
	project?.cyclesEnabled === false ? BACKLOG_CONFIG_NO_CYCLES : BACKLOG_CONFIG;

/** The cycles a task can be sent to from here: the active one first, then the next ones by start date. */
export const destinations = (cycles: readonly CycleDTO[]): CycleDTO[] =>
	cycles
		.filter((c) => c.state === "active" || c.state === "upcoming")
		.sort((a, b) =>
			a.state !== b.state
				? a.state === "active"
					? -1
					: 1
				: a.startDate < b.startDate
					? -1
					: 1,
		);

/**
 * What to ask the server to put a task right where the list now has it, between `before` and
 * `after`, without touching its status (`keepStatus`: the project-wide order, whatever the
 * neighbours' status). The task goes right after the one above it, or right before the one below it
 * when it is at the top.
 */
export function placeBetween(
	before: Pick<TaskSummaryDTO, "id"> | undefined,
	after: Pick<TaskSummaryDTO, "id"> | undefined,
): MoveTaskInput {
	if (before) return { keepStatus: true, afterTaskId: before.id };
	if (after) return { keepStatus: true, beforeTaskId: after.id };
	return { keepStatus: true, atStart: true };
}

/** The list with `taskId` taken to place `to`; the same array when it would not move. */
export function reordered<T extends { id: string }>(
	list: readonly T[],
	taskId: string,
	to: number,
): T[] {
	const from = list.findIndex((task) => task.id === taskId);
	if (from === -1 || to < 0 || to >= list.length) return [...list];
	return arrayMove([...list], from, to);
}
