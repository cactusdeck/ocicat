import type {
	CreateProjectInput,
	CreateStatusInput,
	PersonDTO,
	ProjectAccessDTO,
	ProjectDetailDTO,
	ProjectDTO,
	SetProjectAccessInput,
	StatusDTO,
	UpdateProjectInput,
	UpdateStatusInput,
} from "@cactusdeck/pulso-shared";
import {
	type QueryClient,
	useMutation,
	useQueries,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { api } from "./client";
import { checked, get } from "./queries";
import { invalidateTaskSearch } from "./search";
import { invalidateTaskDetails } from "./tasks";

/**
 * Project queries live under ["workspaces", ws, "projects"], so one invalidation of that prefix
 * refreshes lists and details. Always pass the workspace id (not its slug) as `ws`.
 */
export const projectKeys = {
	all: (ws: string) => ["workspaces", ws, "projects"] as const,
	list: (ws: string, archived: boolean) =>
		["workspaces", ws, "projects", "list", archived] as const,
	detail: (ws: string, ref: string) =>
		["workspaces", ws, "projects", "detail", ref] as const,
	access: (id: string) => ["projects", id, "access"] as const,
	people: (id: string) => ["projects", id, "people"] as const,
};

const wsPath = (ws: string) => `/workspaces/${encodeURIComponent(ws)}`;

export function useProjects(
	ws: string | undefined,
	opts: { archived?: boolean } = {},
) {
	const archived = opts.archived === true;
	return useQuery({
		queryKey: projectKeys.list(ws ?? "", archived),
		enabled: Boolean(ws),
		queryFn: async ({ signal }) =>
			checked(
				await get<ProjectDTO[]>(
					`${wsPath(ws ?? "")}/projects${archived ? "?archived=1" : ""}`,
					signal,
				),
				(s) => s.ProjectDTO.array(),
			),
	});
}

export function useProject(ws: string | undefined, ref: string | undefined) {
	return useQuery({
		queryKey: projectKeys.detail(ws ?? "", ref ?? ""),
		enabled: Boolean(ws) && Boolean(ref),
		queryFn: async ({ signal }) =>
			checked(
				await get<ProjectDetailDTO>(
					`${wsPath(ws ?? "")}/projects/${encodeURIComponent(ref ?? "")}`,
					signal,
				),
				(s) => s.ProjectDetailDTO,
			),
	});
}

export function useProjectAccess(id: string | undefined) {
	return useQuery({
		queryKey: projectKeys.access(id ?? ""),
		enabled: Boolean(id),
		queryFn: async ({ signal }) =>
			checked(
				await get<ProjectAccessDTO>(`/projects/${id}/access`, signal),
				(s) => s.ProjectAccessDTO,
			),
	});
}

export function useProjectPeople(id: string | undefined) {
	return useQuery({
		queryKey: projectKeys.people(id ?? ""),
		enabled: Boolean(id),
		queryFn: async ({ signal }) =>
			checked(await get<PersonDTO[]>(`/projects/${id}/people`, signal), (s) =>
				s.PersonDTO.array(),
			),
	});
}

const mergePeople = (
	results: {
		data: PersonDTO[] | undefined;
		isPending: boolean;
		isError: boolean;
	}[],
) => {
	const byId = new Map<string, PersonDTO>();
	for (const result of results)
		for (const person of result.data ?? []) {
			const known = byId.get(person.id);
			// Somebody who can read one of the projects counts as having access.
			if (!known || (person.hasAccess && !known.hasAccess))
				byId.set(person.id, person);
		}
	return {
		data: [...byId.values()],
		isPending: results.some((r) => r.isPending),
		isError: results.some((r) => r.isError),
	};
};

/**
 * The people of several projects at once, each person once: what a guest has instead of the member
 * list (which they cannot read) when a view spans the projects they can see.
 */
export function useProjectsPeople(ids: readonly string[], enabled = true) {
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

const refresh = (qc: QueryClient, ws: string) =>
	qc.invalidateQueries({ queryKey: projectKeys.all(ws) });

/** The body is what the form sends: every field the server defaults is spelled out. */
export type CreateProjectBody = Pick<
	CreateProjectInput,
	"name" | "color" | "icon" | "description" | "visibility" | "teamIds"
> & { key: string };

export function useCreateProject(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: CreateProjectBody) =>
			checked(
				await api<ProjectDetailDTO>("POST", `${wsPath(ws)}/projects`, input),
				(s) => s.ProjectDetailDTO,
			),
		onSuccess: () => refresh(qc, ws),
	});
}

export function useUpdateProject(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({ id, ...patch }: UpdateProjectInput & { id: string }) =>
			checked(
				await api<ProjectDTO>("PATCH", `/projects/${id}`, patch),
				(s) => s.ProjectDTO,
			),
		onSuccess: (_project, variables) => {
			// A new key changes every reference (`PUL-1` becomes `WEB-1`): tasks read by reference are stale.
			if (variables.key !== undefined) {
				void invalidateTaskDetails(qc);
				void invalidateTaskSearch(qc);
			}
			return refresh(qc, ws);
		},
	});
}

/**
 * Archives or restores a project. With `awaitRefresh: false` the lists refresh behind the answer,
 * for the page that leaves right after (a detail that arrives first would bounce it back to the tasks).
 */
export function useSetProjectArchived(
	ws: string,
	opts: { awaitRefresh?: boolean } = {},
) {
	const qc = useQueryClient();
	const wait = opts.awaitRefresh !== false;
	return useMutation({
		mutationFn: async ({ id, archived }: { id: string; archived: boolean }) =>
			checked(
				await api<ProjectDTO>(
					"POST",
					`/projects/${id}/${archived ? "archive" : "unarchive"}`,
				),
				(s) => s.ProjectDTO,
			),
		onSuccess: () => {
			// An archived project's tasks leave the workspace-wide lists (and come back when restored).
			void invalidateTaskSearch(qc);
			const refreshed = refresh(qc, ws);
			return wait ? refreshed : undefined;
		},
	});
}

export function useSetProjectAccess(ws: string, id: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: SetProjectAccessInput) =>
			checked(
				await api<ProjectAccessDTO>("PUT", `/projects/${id}/access`, input),
				(s) => s.ProjectAccessDTO,
			),
		onSuccess: async (saved) => {
			qc.setQueryData(projectKeys.access(id), saved);
			// Who can see the project's tasks changed too.
			void invalidateTaskSearch(qc);
			// Who can see the project changed with it: the people list and every project list follow.
			await Promise.all([
				qc.invalidateQueries({ queryKey: projectKeys.people(id) }),
				refresh(qc, ws),
			]);
		},
	});
}

/**
 * Statuses travel inside the project detail, so a status change refreshes every cached detail
 * (the hooks only know the project id, not the workspace). `withTasks` also refreshes the tasks,
 * for the changes that move them or close them.
 */
function useRefreshStatuses(projectId: string, withTasks: boolean) {
	const qc = useQueryClient();
	return async () => {
		await qc.invalidateQueries({
			predicate: (q) =>
				q.queryKey[0] === "workspaces" &&
				q.queryKey[2] === "projects" &&
				q.queryKey[3] === "detail",
		});
		if (withTasks) {
			await Promise.all([
				qc.invalidateQueries({ queryKey: ["projects", projectId, "tasks"] }),
				invalidateTaskSearch(qc, projectId),
				invalidateTaskDetails(qc),
			]);
		}
	};
}

export function useCreateStatus(projectId: string) {
	const done = useRefreshStatuses(projectId, false);
	return useMutation({
		mutationFn: async (input: CreateStatusInput) =>
			checked(
				await api<StatusDTO>("POST", `/projects/${projectId}/statuses`, input),
				(s) => s.StatusDTO,
			),
		onSuccess: done,
	});
}

export function useUpdateStatus(projectId: string) {
	const done = useRefreshStatuses(projectId, true);
	return useMutation({
		mutationFn: async ({ id, ...patch }: UpdateStatusInput & { id: string }) =>
			checked(
				await api<StatusDTO>("PATCH", `/statuses/${id}`, patch),
				(s) => s.StatusDTO,
			),
		onSuccess: done,
	});
}

/** `afterStatusId: null` puts the status first. */
export function useMoveStatus(projectId: string) {
	const done = useRefreshStatuses(projectId, false);
	return useMutation({
		mutationFn: async (v: { id: string; afterStatusId: string | null }) =>
			checked(
				await api<StatusDTO>("POST", `/statuses/${v.id}/move`, {
					afterStatusId: v.afterStatusId,
				}),
				(s) => s.StatusDTO,
			),
		onSuccess: done,
	});
}

/** The tasks of the deleted status go to `replacementId`. */
export function useDeleteStatus(projectId: string) {
	const done = useRefreshStatuses(projectId, true);
	return useMutation({
		mutationFn: (v: { id: string; replacementId: string }) =>
			api<void>(
				"DELETE",
				`/statuses/${v.id}?replacement=${encodeURIComponent(v.replacementId)}`,
			),
		onSuccess: done,
	});
}
