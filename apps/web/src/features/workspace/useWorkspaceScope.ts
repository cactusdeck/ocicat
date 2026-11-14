import type {
	FilterField,
	PersonDTO,
	WorkspaceDTO,
} from "@cactusdeck/pulso-shared";
import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { useLabels } from "../../api/labels";
import { projectKeys, useProjects } from "../../api/projects";
import { checked, get, useMembers } from "../../api/queries";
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
 * The scope of a page that spans the workspace ("Mis tareas", "Todas las tareas"): the projects the
 * person can read, the labels, and the people. A guest cannot read the member list, so they get the
 * people of the projects they can read; everyone else gets the members plus those same people, so a
 * former member who is still assigned keeps their name. Statuses belong to each project, so there are
 * none here and "status" reads "…" if an address names one. `ready` is false while names load.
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
	const projectPeople = useProjectsPeople(projectIds, projects.isSuccess);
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
	const peopleFailed = isGuest ? projectPeople.isError : members.isError;
	const peoplePending =
		projects.isPending ||
		projectPeople.isPending ||
		(!isGuest && members.isPending);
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
