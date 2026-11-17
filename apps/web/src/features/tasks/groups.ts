import {
	type ColorName,
	type GroupField,
	PRIORITIES,
	type ProjectIcon,
	STATUS_CATEGORIES,
	TASK_TYPES,
	type TaskCountsDTO,
} from "@cactusdeck/pulso-shared";
import type { Within } from "../../api/search";
import type { useT } from "../../i18n";
import type { Scope } from "../views/TaskScope";

type Translate = ReturnType<typeof useT>;

/** One section of the grouped list: what to call it, how many tasks it has, and how to ask for them. */
export interface GroupInfo {
	/** Stable within a field; "" is the group without a value. */
	id: string;
	within: Within;
	label: string;
	count: number;
	color?: ColorName;
	/** A project group wears the project's icon. */
	icon?: ProjectIcon;
	/** Where the group leads to, if anywhere (a project group opens the project, an epic group the epic). */
	to?: string;
	/** What the link announces; absent = "open the project {label}". */
	linkLabel?: string;
	/** Done and canceled start folded: nobody scans the long tail. */
	startsFolded: boolean;
}

/** The colour of each category of status (its group, and its column on the workspace's board). */
export const CATEGORY_COLOR: Record<
	(typeof STATUS_CATEGORIES)[number],
	ColorName
> = {
	unstarted: "gray",
	started: "amber",
	done: "green",
	canceled: "gray",
};

const isFinished = (category: string | undefined) =>
	category === "done" || category === "canceled";

const rankIn = (order: readonly string[], key: string | null) => {
	const at = order.indexOf(key ?? "");
	return at === -1 ? order.length : at;
};

/**
 * The sections of a grouped list, from the server's counts. Order: people and labels by name with
 * the group without a value last, priority in the product's order, categories in their order,
 * status and project as the server returns them. With a filter, a group that matches nothing is
 * left out; without one, a status without tasks still shows (zero), as in the project's settings.
 */
export function buildGroups(
	field: Exclude<GroupField, "none">,
	groups: TaskCountsDTO["groups"],
	scope: Pick<
		Scope,
		| "statuses"
		| "people"
		| "labels"
		| "projects"
		| "workspace"
		| "cycles"
		| "milestones"
		| "epics"
	>,
	t: Translate,
	filtered: boolean,
): GroupInfo[] {
	const statuses = new Map(scope.statuses.map((s) => [s.id, s]));
	const people = new Map(scope.people.map((p) => [p.id, p]));
	const labels = new Map(scope.labels.map((l) => [l.id, l]));
	const projects = new Map(scope.projects.map((p) => [p.id, p]));
	const cycles = new Map((scope.cycles ?? []).map((c) => [c.id, c]));
	const milestones = new Map((scope.milestones ?? []).map((m) => [m.id, m]));
	const epics = new Map((scope.epics ?? []).map((e) => [e.id, e]));
	const missing = t("filter.missing");
	const infos = groups
		.filter((g) => g.count > 0 || !filtered)
		.map((g): GroupInfo => {
			const base = {
				id: g.key ?? "",
				within: { field, key: g.key },
				count: g.count,
			};
			switch (field) {
				case "status": {
					const status = g.key === null ? undefined : statuses.get(g.key);
					return {
						...base,
						label: status?.name ?? missing,
						...(status ? { color: status.color } : {}),
						startsFolded: isFinished(status?.category),
					};
				}
				case "statusCategory":
					return {
						...base,
						label: t(`statuses.category.${g.key as "done"}`),
						color: CATEGORY_COLOR[g.key as keyof typeof CATEGORY_COLOR],
						startsFolded: isFinished(g.key ?? undefined),
					};
				case "assignee": {
					const person = g.key === null ? undefined : people.get(g.key);
					return {
						...base,
						label:
							g.key === null
								? t("tasks.group.unassigned")
								: (person?.name ?? t("tasks.row.unknownPerson")),
						startsFolded: false,
					};
				}
				case "label": {
					const label = g.key === null ? undefined : labels.get(g.key);
					return {
						...base,
						label:
							g.key === null
								? t("tasks.group.noLabel")
								: (label?.name ?? missing),
						...(label ? { color: label.color } : {}),
						startsFolded: false,
					};
				}
				case "priority":
					return {
						...base,
						label: t(`priority.${g.key as "none"}`),
						startsFolded: false,
					};
				case "type":
					return {
						...base,
						label: t(`task.type.${g.key as "task"}`),
						startsFolded: false,
					};
				case "cycle": {
					const cycle = g.key === null ? undefined : cycles.get(g.key);
					return {
						...base,
						label:
							g.key === null
								? t("tasks.group.noCycle")
								: cycle
									? (cycle.name ??
										t("cycles.default", { number: cycle.number }))
									: missing,
						// A closed cycle is history: nobody scans it by default.
						startsFolded: cycle?.state === "closed",
					};
				}
				case "milestone": {
					const milestone = g.key === null ? undefined : milestones.get(g.key);
					return {
						...base,
						label:
							g.key === null
								? t("tasks.group.noMilestone")
								: (milestone?.name ?? missing),
						// A closed milestone is history: nobody scans it by default.
						startsFolded: milestone?.closedAt != null,
					};
				}
				case "epic": {
					const epic = g.key === null ? undefined : epics.get(g.key);
					return {
						...base,
						label:
							g.key === null
								? t("tasks.group.noEpic")
								: epic
									? `${epic.ref} ${epic.title}`
									: missing,
						...(epic
							? {
									to: `/w/${scope.workspace.slug}/t/${epic.ref}`,
									linkLabel: t("tasks.group.openEpic", { epic: epic.ref }),
								}
							: {}),
						startsFolded: false,
					};
				}
				default: {
					// "project": the only field left.
					const project = g.key === null ? undefined : projects.get(g.key);
					return {
						...base,
						label: project?.name ?? missing,
						...(project
							? {
									color: project.color,
									icon: project.icon,
									to: `/w/${scope.workspace.slug}/p/${project.key}`,
								}
							: {}),
						startsFolded: false,
					};
				}
			}
		});
	const byLabel = (a: GroupInfo, b: GroupInfo) =>
		a.within.key === null
			? b.within.key === null
				? 0
				: 1
			: b.within.key === null
				? -1
				: a.label.localeCompare(b.label);
	switch (field) {
		case "assignee":
		case "label":
			return infos.sort(byLabel);
		case "priority":
			return infos.sort(
				(a, b) =>
					rankIn(PRIORITIES, a.within.key) - rankIn(PRIORITIES, b.within.key),
			);
		case "type":
			return infos.sort(
				(a, b) =>
					rankIn(TASK_TYPES, a.within.key) - rankIn(TASK_TYPES, b.within.key),
			);
		case "epic": {
			// The project's order of epics (rank), the group without an epic last.
			const order = (scope.epics ?? []).map((e) => e.id);
			return infos.sort(
				(a, b) => rankIn(order, a.within.key) - rankIn(order, b.within.key),
			);
		}
		case "statusCategory":
			return infos.sort(
				(a, b) =>
					rankIn(STATUS_CATEGORIES, a.within.key) -
					rankIn(STATUS_CATEGORIES, b.within.key),
			);
		default:
			return infos;
	}
}
