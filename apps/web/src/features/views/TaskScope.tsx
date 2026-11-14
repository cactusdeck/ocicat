import type {
	FilterField,
	LabelDTO,
	PersonDTO,
	ProjectDetailDTO,
	ProjectDTO,
	StatusDTO,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { useMemo } from "react";
import { useLabels } from "../../api/labels";
import {
	useProjectPeople,
	useProjects,
	useProjectsPeople,
} from "../../api/projects";
import { useMembers } from "../../api/queries";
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
	/** Lookups that failed to load: names of these fields cannot be shown. */
	unavailable?: ReadonlySet<FilterField>;
}

const byName = <T extends { id: string; name: string }>(items: readonly T[]) =>
	new Map(items.map((item) => [item.id, item]));

/** The id-to-name maps of a scope, for the sentence and the pickers. */
export function scopeLookups(
	scope: Pick<Scope, "statuses" | "people" | "labels" | "projects"> & {
		unavailable?: ReadonlySet<FilterField>;
	},
): SentenceLookups {
	return {
		statuses: byName(scope.statuses),
		people: byName(scope.people),
		labels: byName(scope.labels),
		projects: byName(scope.projects),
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
 * one fails, `unavailable` says so and its names read "…" instead of "(eliminado)".
 */
export function useProjectScope(
	workspace: WorkspaceDTO,
	project: ProjectDetailDTO,
): { scope: Scope; ready: boolean } {
	const people = useProjectPeople(project.id);
	const labels = useLabels(workspace.id);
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
			unavailable: new Set<FilterField>([
				...(people.isError ? (["assignee"] as const) : []),
				...(labels.isError ? (["label"] as const) : []),
			]),
		}),
		[
			workspace,
			project,
			people.data,
			labels.data,
			people.isError,
			labels.isError,
		],
	);
	// A failed load is settled too: the bar must not hide behind it.
	return { scope, ready: !people.isPending && !labels.isPending };
}

/**
 * The scope of a page that spans the workspace ("Mis tareas", "Todas las tareas"): the projects the
 * person can read, the labels, and the people (the member list, or for a guest, who cannot read
 * it, the people of the projects they can read). Statuses belong to each project, so there are none
 * here and "status" reads "…" if an address names one. `ready` is false while names load.
 */
export function useWorkspaceScope(workspace: WorkspaceDTO): {
	scope: Scope;
	ready: boolean;
} {
	const { isGuest } = useShell();
	const projects = useProjects(workspace.id);
	const labels = useLabels(workspace.id);
	const members = useMembers(isGuest ? undefined : workspace.id);
	const projectIds = useMemo(
		() => (projects.data ?? []).map((p) => p.id),
		[projects.data],
	);
	const guestPeople = useProjectsPeople(
		projectIds,
		isGuest && projects.isSuccess,
	);
	const people = useMemo<PersonDTO[]>(
		() =>
			isGuest
				? guestPeople.data
				: (members.data ?? []).map((m) => ({
						id: m.user.id,
						name: m.user.name,
						avatarUrl: m.user.avatarUrl,
						kind: m.user.kind,
						disabled: m.user.disabled,
						role: m.role,
						hasAccess: true,
					})),
		[isGuest, guestPeople.data, members.data],
	);
	const peopleFailed = isGuest ? guestPeople.isError : members.isError;
	const peoplePending = isGuest
		? projects.isPending || guestPeople.isPending
		: members.isPending;
	const scope = useMemo<Scope>(
		() => ({
			workspace,
			statuses: [],
			people,
			labels: labels.data ?? [],
			projects: projects.data ?? [],
			unavailable: new Set<FilterField>([
				"status",
				...(peopleFailed ? (["assignee"] as const) : []),
				...(labels.isError ? (["label"] as const) : []),
				...(projects.isError ? (["project"] as const) : []),
			]),
		}),
		[
			workspace,
			people,
			labels.data,
			projects.data,
			peopleFailed,
			labels.isError,
			projects.isError,
		],
	);
	return {
		scope,
		ready: !peoplePending && !labels.isPending && !projects.isPending,
	};
}
