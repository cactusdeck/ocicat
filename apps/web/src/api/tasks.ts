import type {
	CreateTaskInput,
	TaskDetailDTO,
	TaskPageDTO,
} from "@cactusdeck/pulso-shared";
import {
	useInfiniteQuery,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import { api } from "./client";
import { checked, get } from "./queries";

/** Tasks of a status are one infinite query; `page` is also the prefix to invalidate. */
export const taskKeys = {
	page: (projectId: string, statusId: string) =>
		["projects", projectId, "tasks", "status", statusId] as const,
	detail: (id: string) => ["tasks", id] as const,
	byRef: (ws: string, ref: string) => ["workspaces", ws, "tasks", ref] as const,
	activity: (id: string) => ["tasks", id, "activity"] as const,
};

/** Tasks per request: a status shows this many and "Cargar más" asks for the next. */
export const TASK_PAGE_SIZE = 50;

/** The tasks of one status, a page at a time (`nextCursor` drives `fetchNextPage`). */
export function useTaskPages(
	projectId: string | undefined,
	statusId: string,
	opts: { enabled?: boolean } = {},
) {
	return useInfiniteQuery({
		queryKey: taskKeys.page(projectId ?? "", statusId),
		enabled: Boolean(projectId) && opts.enabled !== false,
		initialPageParam: null as string | null,
		queryFn: async ({ pageParam, signal }) => {
			const query = new URLSearchParams({
				statusId,
				limit: String(TASK_PAGE_SIZE),
			});
			if (pageParam !== null) query.set("cursor", pageParam);
			return checked(
				await get<TaskPageDTO>(
					`/projects/${projectId}/tasks?${query.toString()}`,
					signal,
				),
				(s) => s.TaskPageDTO,
			);
		},
		getNextPageParam: (last) => last.nextCursor ?? undefined,
	});
}

/** The body the dialog sends: every field the server defaults is spelled out. */
export type CreateTaskBody = Pick<
	CreateTaskInput,
	| "projectId"
	| "title"
	| "description"
	| "priority"
	| "assigneeIds"
	| "labelIds"
> & { statusId: string };

export function useCreateTask() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: CreateTaskBody) =>
			checked(
				await api<TaskDetailDTO>("POST", "/tasks", input),
				(s) => s.TaskDetailDTO,
			),
		onSuccess: async (task, input) => {
			// The status page gets the new row; project details carry each status' total.
			await Promise.all([
				qc.invalidateQueries({
					queryKey: taskKeys.page(task.projectId, input.statusId),
				}),
				qc.invalidateQueries({
					queryKey: ["workspaces"],
					predicate: (q) =>
						q.queryKey[2] === "projects" && q.queryKey[3] === "detail",
				}),
			]);
		},
	});
}
