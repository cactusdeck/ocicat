import type {
	CreateProjectInput,
	PersonDTO,
	ProjectAccessDTO,
	ProjectDetailDTO,
	ProjectDTO,
	SetProjectAccessInput,
	UpdateProjectInput,
} from "@cactusdeck/pulso-shared";
import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { api } from "./client";
import { checked, get } from "./queries";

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
		onSuccess: () => refresh(qc, ws),
	});
}

export function useSetProjectArchived(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({ id, archived }: { id: string; archived: boolean }) =>
			checked(
				await api<ProjectDTO>(
					"POST",
					`/projects/${id}/${archived ? "archive" : "unarchive"}`,
				),
				(s) => s.ProjectDTO,
			),
		onSuccess: () => refresh(qc, ws),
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
			// Who can see the project changed with it: the people list and every project list follow.
			await Promise.all([
				qc.invalidateQueries({ queryKey: projectKeys.people(id) }),
				refresh(qc, ws),
			]);
		},
	});
}
