import {
	EMPTY_FILTER,
	type FilterField,
	MAX_FILTER_VALUES,
	type PersonDTO,
	type ViewConfig,
	type WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { useLabels } from "../../api/labels";
import { useMilestones } from "../../api/milestones";
import { projectKeys, useProjects } from "../../api/projects";
import { checked, get, useMembers } from "../../api/queries";
import {
	type EpicInfo,
	projectEpicsQuery,
	useTaskCounts,
} from "../../api/search";
import { useShell } from "../shell/ShellContext";
import type { Scope } from "../views/TaskScope";

/** Each person once; somebody who can read one of the projects counts as having access. */
function mergePeople(
	results: {
		data: PersonDTO[] | undefined;
		isPending: boolean;
		isError: boolean;
	}[],
) {
	const byId = new Map<string, PersonDTO>();
	for (const result of results)
		for (const person of result.data ?? []) {
			const known = byId.get(person.id);
			if (!known || (person.hasAccess && !known.hasAccess))
				byId.set(person.id, person);
		}
	return {
		data: [...byId.values()],
		isPending: results.some((r) => r.isPending),
		isError: results.some((r) => r.isError),
	};
}

/** The people of several projects at once (the server keeps former assignees there, with their names). */
function useProjectsPeople(ids: readonly string[], enabled: boolean) {
	return useQueries({
		queries: ids.map((id) => ({
			queryKey: projectKeys.people(id),
			enabled,
			queryFn: async ({ signal }: { signal: AbortSignal }) =>
				checked(await get<PersonDTO[]>(`/projects/${id}/people`, signal), (s) =>
					s.PersonDTO.array(),
				),
		})),
		combine: mergePeople,
	});
}

/**
 * Former members who are still assigned to something. The members list does not name them, so the
 * counts say who they are and which projects hold their tasks; only those projects are asked for
 * their people (in the background: the list never waits for this).
 */
function useFormerAssigneeProjects(
	workspace: WorkspaceDTO,
	knownIds: ReadonlySet<string>,
	enabled: boolean,
) {
	const scope = useMemo(() => ({ workspace }), [workspace]);
	const assignees = useTaskCounts(scope, EMPTY_FILTER, "assignee", { enabled });
	const former = useMemo(
		() =>
			(assignees.data?.groups ?? [])
				.map((g) => g.key)
				.filter((key): key is string => key !== null && !knownIds.has(key))
				.slice(0, MAX_FILTER_VALUES),
		[assignees.data, knownIds],
	);
	const holders = useTaskCounts(
		scope,
		{ conditions: [{ field: "assignee", op: "is", values: former }] },
		"project",
		{ enabled: enabled && former.length > 0 },
	);
	return useMemo(
		() =>
			former.length === 0
				? []
				: (holders.data?.groups ?? [])
						.map((g) => g.key)
						.filter((key): key is string => key !== null),
		[former, holders.data],
	);
}

/** The epics of several projects in one list (a stable function: the result is kept between renders). */
function mergeEpics(
	results: { data: EpicInfo[] | undefined; isError: boolean }[],
) {
	return {
		data: results.flatMap((r): EpicInfo[] => r.data ?? []),
		isError: results.some((r) => r.isError),
	};
}

/**
 * The epics of every project the person reads (up to 200 each, the same request and cache as a
 * project's page), one project after the other in the list's order (by name), each in its own order
 * (rank). Only asked when `enabled`.
 */
function useWorkspaceEpics(
	workspaceId: string,
	projectIds: readonly string[],
	enabled: boolean,
) {
	return useQueries({
		queries: projectIds.map((id) => ({
			...projectEpicsQuery(workspaceId, id),
			enabled,
		})),
		combine: mergeEpics,
	});
}

/**
 * The scope of a page that spans the workspace ("Mis tareas", "Todas las tareas"): the projects the
 * person can read, the labels, and the people. A guest cannot read the member list, so they get the
 * people of the projects they can read (and the page waits for them). Everyone else gets the members;
 * a former member who is still assigned is named afterwards, from the people of only the projects
 * that hold their tasks. Statuses belong to each project, so there are none here and "status" reads
 * "…" if an address names one. `ready` is false while names load.
 */
export function useWorkspaceScope(
	workspace: WorkspaceDTO,
	/** `epics`: the view names epics (grouped, in lanes or filtered by them), so they are asked for. */
	options: { epics?: boolean } = {},
): {
	scope: Scope;
	ready: boolean;
} {
	const { isGuest } = useShell();
	const projects = useProjects(workspace.id);
	const labels = useLabels(workspace.id);
	const members = useMembers(isGuest ? undefined : workspace.id);
	// A guest does not see milestones: nothing is asked for them.
	const milestones = useMilestones(workspace.id, !isGuest);
	const memberIds = useMemo(
		() => new Set((members.data ?? []).map((m) => m.user.id)),
		[members.data],
	);
	const guestProjectIds = useMemo(
		() => (isGuest ? (projects.data ?? []).map((p) => p.id) : []),
		[isGuest, projects.data],
	);
	const formerProjectIds = useFormerAssigneeProjects(
		workspace,
		memberIds,
		!isGuest && members.isSuccess,
	);
	const projectIds = isGuest ? guestProjectIds : formerProjectIds;
	const projectPeople = useProjectsPeople(
		projectIds,
		isGuest ? projects.isSuccess : true,
	);
	const people = useMemo<PersonDTO[]>(() => {
		const known = new Map<string, PersonDTO>();
		for (const m of members.data ?? [])
			known.set(m.user.id, {
				id: m.user.id,
				name: m.user.name,
				avatarUrl: m.user.avatarUrl,
				kind: m.user.kind,
				disabled: m.user.disabled,
				role: m.role,
				hasAccess: true,
			});
		for (const person of projectPeople.data)
			if (!known.has(person.id)) known.set(person.id, person);
		return [...known.values()];
	}, [members.data, projectPeople.data]);
	// A guest has only the project people; for the rest a failure of those just loses former members.
	const projectIdList = useMemo(
		() => (projects.data ?? []).map((p) => p.id),
		[projects.data],
	);
	const epics = useWorkspaceEpics(
		workspace.id,
		projectIdList,
		options.epics === true,
	);
	const peopleFailed = isGuest ? projectPeople.isError : members.isError;
	const peoplePending = isGuest
		? projects.isPending || projectPeople.isPending
		: members.isPending;
	const scope = useMemo<Scope>(
		() => ({
			workspace,
			statuses: [],
			people,
			labels: labels.data ?? [],
			projects: projects.data ?? [],
			...(milestones.data ? { milestones: milestones.data } : {}),
			...(options.epics ? { epics: epics.data } : {}),
			unavailable: new Set<FilterField>([
				"status",
				...(peopleFailed ? (["assignee"] as const) : []),
				...(labels.isError ? (["label"] as const) : []),
				...(projects.isError ? (["project"] as const) : []),
				...(milestones.isError ? (["milestone"] as const) : []),
				...(options.epics && epics.isError ? (["epic"] as const) : []),
			]),
		}),
		[
			workspace,
			people,
			labels.data,
			projects.data,
			milestones.data,
			peopleFailed,
			labels.isError,
			projects.isError,
			milestones.isError,
			options.epics,
			epics.data,
			epics.isError,
		],
	);
	return {
		scope,
		ready: !peoplePending && !labels.isPending && !projects.isPending,
	};
}

/** True when a view names epics: grouped or split in lanes by them, or filtered by one. */
export const namesEpics = (
	config: Pick<ViewConfig, "groupBy" | "lanes" | "filter">,
): boolean =>
	config.groupBy === "epic" ||
	config.lanes === "epic" ||
	config.filter.conditions.some((c) => c.field === "epic");
