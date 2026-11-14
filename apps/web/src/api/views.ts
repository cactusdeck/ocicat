import type {
	CreateViewInput,
	UpdateViewInput,
	ViewDTO,
} from "@cactusdeck/pulso-shared";
import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { api } from "./client";
import { checked, get } from "./queries";

/** The place saved views belong to: a project, or (no `projectId`) the whole workspace. */
export interface ViewsScope {
	workspaceId: string;
	projectId?: string | undefined;
}

/** Views live under ["workspaces", ws, "views"], so one invalidation of that prefix refreshes every scope. */
export const viewKeys = {
	all: (ws: string) => ["workspaces", ws, "views"] as const,
	list: ({ workspaceId, projectId }: ViewsScope) =>
		["workspaces", workspaceId, "views", projectId ?? null] as const,
};

const wsPath = (ws: string) => `/workspaces/${encodeURIComponent(ws)}`;

/** The views of one scope the person may see: shared ones first, then theirs, each by name. */
export function useViews(scope: ViewsScope, opts: { enabled?: boolean } = {}) {
	return useQuery({
		queryKey: viewKeys.list(scope),
		enabled: opts.enabled !== false,
		queryFn: async ({ signal }) =>
			checked(
				await get<ViewDTO[]>(
					`${wsPath(scope.workspaceId)}/views${
						scope.projectId
							? `?projectId=${encodeURIComponent(scope.projectId)}`
							: ""
					}`,
					signal,
				),
				(s) => s.ViewDTO.array(),
			),
	});
}

/** Puts the server's answer in every cached list at once, then marks them stale. */
async function refresh(
	qc: QueryClient,
	ws: string,
	change: (views: ViewDTO[]) => ViewDTO[],
) {
	qc.setQueriesData<ViewDTO[]>({ queryKey: viewKeys.all(ws) }, (old) =>
		old ? change(old) : old,
	);
	await qc.invalidateQueries({ queryKey: viewKeys.all(ws) });
}

export function useCreateView(workspaceId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: Omit<CreateViewInput, "workspaceId">) =>
			checked(
				await api<ViewDTO>("POST", `${wsPath(workspaceId)}/views`, input),
				(s) => s.ViewDTO,
			),
		onSuccess: (view) =>
			refresh(qc, workspaceId, (views) =>
				views.some((v) => v.projectId === view.projectId)
					? [...views, view]
					: views,
			),
	});
}

export function useUpdateView(workspaceId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({ id, ...patch }: UpdateViewInput & { id: string }) =>
			checked(
				await api<ViewDTO>("PATCH", `/views/${encodeURIComponent(id)}`, patch),
				(s) => s.ViewDTO,
			),
		onSuccess: (view) =>
			refresh(qc, workspaceId, (views) =>
				views.map((v) => (v.id === view.id ? view : v)),
			),
	});
}

export function useDeleteView(workspaceId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (id: string) => {
			await api<void>("DELETE", `/views/${encodeURIComponent(id)}`);
			return id;
		},
		onSuccess: (id) =>
			refresh(qc, workspaceId, (views) => views.filter((v) => v.id !== id)),
	});
}
