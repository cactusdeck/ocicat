import type {
	CreateLabelInput,
	LabelDTO,
	UpdateLabelInput,
} from "@cactusdeck/pulso-shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";
import { checked, get } from "./queries";
import { invalidateTaskSearch } from "./search";

/** Label queries live under ["workspaces", ws, "labels"]. Always pass the workspace id. */
export const labelKeys = {
	all: (ws: string) => ["workspaces", ws, "labels"] as const,
};

/** Every label of the workspace (they are few and shared by all its projects). */
export function useLabels(ws: string | undefined) {
	return useQuery({
		queryKey: labelKeys.all(ws ?? ""),
		enabled: Boolean(ws),
		queryFn: async ({ signal }) =>
			checked(
				await get<LabelDTO[]>(
					`/workspaces/${encodeURIComponent(ws ?? "")}/labels`,
					signal,
				),
				(s) => s.LabelDTO.array(),
			),
	});
}

/** Deleting a label takes it off tasks too, so every cached task is stale after it. */
function useRefreshLabels(ws: string, withTasks: boolean) {
	const qc = useQueryClient();
	return async () => {
		await qc.invalidateQueries({ queryKey: labelKeys.all(ws) });
		if (withTasks) {
			await Promise.all([
				invalidateTaskSearch(qc),
				qc.invalidateQueries({ queryKey: ["tasks"] }),
				qc.invalidateQueries({
					predicate: (q) =>
						q.queryKey[0] === "workspaces" &&
						q.queryKey[2] === "tasks" &&
						q.queryKey.length === 4,
				}),
				qc.invalidateQueries({
					predicate: (q) =>
						q.queryKey[0] === "projects" && q.queryKey[2] === "tasks",
				}),
			]);
		}
	};
}

export function useCreateLabel(ws: string) {
	const done = useRefreshLabels(ws, false);
	return useMutation({
		mutationFn: async (input: CreateLabelInput) =>
			checked(
				await api<LabelDTO>(
					"POST",
					`/workspaces/${encodeURIComponent(ws)}/labels`,
					input,
				),
				(s) => s.LabelDTO,
			),
		onSuccess: done,
	});
}

export function useUpdateLabel(ws: string) {
	const done = useRefreshLabels(ws, false);
	return useMutation({
		mutationFn: async ({ id, ...patch }: UpdateLabelInput & { id: string }) =>
			checked(
				await api<LabelDTO>(
					"PATCH",
					`/labels/${encodeURIComponent(id)}`,
					patch,
				),
				(s) => s.LabelDTO,
			),
		onSuccess: done,
	});
}

export function useDeleteLabel(ws: string) {
	const done = useRefreshLabels(ws, true);
	return useMutation({
		mutationFn: (id: string) =>
			api<void>("DELETE", `/labels/${encodeURIComponent(id)}`),
		onSuccess: done,
	});
}
