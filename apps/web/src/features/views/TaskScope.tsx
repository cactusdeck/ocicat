import type {
	CustomFieldDTO,
	CycleDTO,
	FilterField,
	LabelDTO,
	MilestoneDTO,
	PersonDTO,
	ProjectDetailDTO,
	ProjectDTO,
	StatusDTO,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { useMemo } from "react";
import { useCustomFields } from "../../api/customFields";
import { useCycles } from "../../api/cycles";
import { useLabels } from "../../api/labels";
import { useMilestones } from "../../api/milestones";
import { useProjectPeople } from "../../api/projects";
import { type EpicInfo, useProjectEpics } from "../../api/search";
import { useShell } from "../shell/ShellContext";
import type { TaskLookups } from "../tasks/TaskRow";
import type { SentenceLookups } from "./filterSentence";

/** What a view needs to know about where it is: the workspace, the project (if any) and the names of ids. */
export interface Scope {
	workspace: WorkspaceDTO;
	/** Set on a project's page; absent on a view of the whole workspace. */
	project?: ProjectDetailDTO;
	/** The statuses of the project in order (of every readable project on a workspace page). */
	statuses: StatusDTO[];
	people: PersonDTO[];
	labels: LabelDTO[];
	/** The projects a task in this scope can belong to (just the project on a project page). */
	projects: ProjectDTO[];
	/** The epics of the project, for the "Épica" filter (only on a project's page). */
	epics?: readonly EpicInfo[];
	/** The custom fields of the project, in order; absent while they load and on a view of the whole workspace. */
	fields?: readonly CustomFieldDTO[];
	/** The cycles of the project (closed ones too), by start date; only loaded where cycles are on. */
	cycles?: readonly CycleDTO[];
	/** The milestones of the workspace (closed ones too), by target date; never loaded for a guest. */
	milestones?: readonly MilestoneDTO[];
	/** `cf:` conditions the server left out of the last search (their field is gone). */
	ignoredConditions?: ReadonlySet<string>;
	/** Lookups that failed to load: names of these fields cannot be shown. */
	unavailable?: ReadonlySet<FilterField>;
}

const byName = <T extends { id: string; name: string }>(items: readonly T[]) =>
	new Map(items.map((item) => [item.id, item]));

/** The id-to-name maps of a scope, for the sentence and the pickers. */
export function scopeLookups(
	scope: Pick<
		Scope,
		| "statuses"
		| "people"
		| "labels"
		| "projects"
		| "epics"
		| "fields"
		| "cycles"
		| "milestones"
	> & {
		ignoredConditions?: ReadonlySet<string>;
		unavailable?: ReadonlySet<FilterField>;
	},
): SentenceLookups {
	return {
		statuses: byName(scope.statuses),
		people: byName(scope.people),
		labels: byName(scope.labels),
		projects: byName(scope.projects),
		epics: new Map(
			(scope.epics ?? []).map((e) => [e.id, { name: e.title }] as const),
		),
		...(scope.milestones
			? {
					milestones: new Map(scope.milestones.map((m) => [m.id, m] as const)),
				}
			: {}),
		...(scope.cycles
			? { cycles: new Map(scope.cycles.map((c) => [c.id, c] as const)) }
			: {}),
		...(scope.fields
			? { fields: new Map(scope.fields.map((f) => [f.id, f] as const)) }
			: {}),
		...(scope.ignoredConditions ? { ignored: scope.ignoredConditions } : {}),
		...(scope.unavailable ? { unavailable: scope.unavailable } : {}),
	};
}

/** The same maps shaped for `TaskRow`. */
export function rowLookups(scope: Scope): TaskLookups {
	return {
		slug: scope.workspace.slug,
		people: new Map(scope.people.map((p) => [p.id, p])),
		labels: new Map(scope.labels.map((l) => [l.id, l])),
		// Rows of a view that mixes projects say which one each belongs to.
		...(scope.project
			? {}
			: { projects: new Map(scope.projects.map((p) => [p.id, p])) }),
	};
}

/**
 * The scope of a project page. `ready` is false only while the people and the labels are loading; if
 * one fails, `unavailable` says so and its names read "…" instead of "(no disponible)". `settled`
 * waits for every lookup it asks for (epics, fields, cycles and milestones too), failed or not.
 */
export function useProjectScope(
	workspace: WorkspaceDTO,
	project: ProjectDetailDTO,
): { scope: Scope; ready: boolean; settled: boolean } {
	const people = useProjectPeople(project.id);
	const labels = useLabels(workspace.id);
	const epics = useProjectEpics(workspace.id, project.id);
	const fields = useCustomFields(project.id);
	const cycles = useCycles(project.id, project.cyclesEnabled);
	// A guest does not see milestones: nothing is asked for them.
	const { isGuest } = useShell();
	const milestones = useMilestones(workspace.id, !isGuest);
	const scope = useMemo<Scope>(
		() => ({
			workspace,
			project,
			statuses: [...project.statuses].sort((a, b) =>
				a.position < b.position ? -1 : a.position > b.position ? 1 : 0,
			),
			people: people.data ?? [],
			labels: labels.data ?? [],
			projects: [project],
			epics: epics.data ?? [],
			...(fields.data ? { fields: fields.data } : {}),
			...(cycles.data ? { cycles: cycles.data } : {}),
			...(milestones.data ? { milestones: milestones.data } : {}),
			unavailable: new Set<FilterField>([
				...(people.isError ? (["assignee"] as const) : []),
				...(labels.isError ? (["label"] as const) : []),
				...(epics.isError ? (["epic"] as const) : []),
				...(cycles.isError ? (["cycle"] as const) : []),
				...(milestones.isError ? (["milestone"] as const) : []),
			]),
		}),
		[
			workspace,
			project,
			people.data,
			labels.data,
			epics.data,
			fields.data,
			cycles.data,
			milestones.data,
			people.isError,
			labels.isError,
			epics.isError,
			cycles.isError,
			milestones.isError,
		],
	);
	// A failed load is settled too: the bar must not hide behind it.
	const ready = !people.isPending && !labels.isPending;
	const settled =
		ready &&
		!epics.isPending &&
		!fields.isPending &&
		!(project.cyclesEnabled && cycles.isPending) &&
		!(!isGuest && milestones.isPending);
	return { scope, ready, settled };
}
