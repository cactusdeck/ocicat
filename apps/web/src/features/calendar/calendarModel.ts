import {
	addDays,
	daysBetween,
	PRIORITIES,
	startOfWeek,
	type TaskFilter,
	type TaskSummaryDTO,
	type WeekStart,
} from "@cactusdeck/pulso-shared";

// Pure calendar math on `YYYY-MM` and `YYYY-MM-DD` strings: a day never becomes an instant, so the
// grid is the same in every time zone and near midnight.

/** Always six weeks: the grid never changes height from one month to the next. */
export const GRID_DAYS = 42;

/** The cards a day shows before "+N más". */
export const DAY_CARDS = 3;

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/**
 * `YYYY-MM` when `text` is a real month from the year 1000 on, null otherwise (an address can say
 * anything; no date formatter names the years 0-999 right).
 */
export function parseMonth(text: string | null): string | null {
	return text !== null && MONTH.test(text) && text >= "1000" ? text : null;
}

/** The month a day is in. */
export const monthOf = (day: string): string => day.slice(0, 7);

/** The month `n` months after `month` (before, when negative). */
export function addMonths(month: string, n: number): string {
	const [year = 0, m = 1] = month.split("-").map(Number);
	const index = year * 12 + (m - 1) + n;
	const y = Math.floor(index / 12);
	return `${String(y).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** The six weeks that show `month`: from the start of the week of its 1st, 42 days on. */
export function monthGrid(
	month: string,
	weekStartsOn: WeekStart,
): { first: string; last: string; days: string[] } {
	const first = startOfWeek(`${month}-01`, weekStartsOn);
	const days = Array.from({ length: GRID_DAYS }, (_, i) => addDays(first, i));
	return { first, last: days[GRID_DAYS - 1] as string, days };
}

const PRIORITY_ORDER = new Map<string, number>(
	PRIORITIES.map((p, i) => [p, i]),
);

/** The tasks of each due date, the most urgent first and then in the project's order. */
export function byDay(
	tasks: readonly TaskSummaryDTO[],
): ReadonlyMap<string, TaskSummaryDTO[]> {
	const days = new Map<string, TaskSummaryDTO[]>();
	for (const task of tasks) {
		if (task.dueDate === null) continue;
		const list = days.get(task.dueDate);
		if (list) list.push(task);
		else days.set(task.dueDate, [task]);
	}
	for (const list of days.values())
		list.sort(
			(a, b) =>
				(PRIORITY_ORDER.get(a.priority) ?? 99) -
					(PRIORITY_ORDER.get(b.priority) ?? 99) ||
				(a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0),
		);
	return days;
}

/**
 * The change that puts the due date on `to`. When `to` falls before the start, the start moves the
 * same number of days, so the task keeps its length; otherwise the start is left alone (not sent).
 */
export function moveDue(
	task: Pick<TaskSummaryDTO, "startDate" | "dueDate">,
	to: string,
): { dueDate: string; startDate?: string } {
	const { startDate, dueDate } = task;
	if (startDate === null || startDate <= to) return { dueDate: to };
	const moved =
		dueDate === null ? to : addDays(startDate, daysBetween(dueDate, to));
	// A start already after its due date (or without one) comes to the new day.
	return { dueDate: to, startDate: moved <= to ? moved : to };
}

/**
 * The address's filter that finds the tasks without a due date (`due is none` in place of its own
 * `due` condition), or null when that condition already leaves them out.
 */
export function noDueFilter(filter: TaskFilter): TaskFilter | null {
	const own = filter.conditions.find((c) => c.field === "due");
	if (own) {
		const named = own.values.includes("none");
		if (own.op === "is" ? !named : named) return null;
	}
	return {
		...filter,
		conditions: [
			...filter.conditions.filter((c) => c.field !== "due"),
			{ field: "due", op: "is", values: ["none"] },
		],
	};
}
