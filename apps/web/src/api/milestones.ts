import type {
	CreateMilestoneInput,
	MilestoneDTO,
	UpdateMilestoneInput,
} from "@cactusdeck/pulso-shared";
import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { api } from "./client";
import { checked, get } from "./queries";
import { invalidateTaskSearch } from "./search";
import { invalidateTaskDetails } from "./tasks";

/**
 * The milestones of a workspace, all under one prefix so a `milestones` event (or a task event, for
 * the progress) marks them stale. Always pass the workspace id.
 */
export const milestoneKeys = {
	all: (ws: string) => ["workspaces", ws, "milestones"] as const,
	list: (ws: string) => [...milestoneKeys.all(ws), "list"] as const,
};

/**
 * Every milestone of the workspace, closed ones too, by target date (those without one last): the
 * names for fields, filters and history, and the page itself. A guest never sees milestones, so
 * nothing is asked for them (`enabled` false).
 */
export function useMilestones(ws: string | undefined, enabled = true) {
	return useQuery({
		queryKey: milestoneKeys.list(ws ?? ""),
		enabled: enabled && Boolean(ws),
		queryFn: async ({ signal }) =>
			checked(
				await get<MilestoneDTO[]>(
					`/workspaces/${encodeURIComponent(ws ?? "")}/milestones?include=all`,
					signal,
				),
				(s) => s.MilestoneDTO.array(),
			),
	});
}

/** What a change to a milestone leaves stale: the milestones, and the tasks that sit in them. */
const refresh = (qc: QueryClient, ws: string) =>
	Promise.all([
		qc.invalidateQueries({ queryKey: milestoneKeys.all(ws) }),
		invalidateTaskSearch(qc),
		invalidateTaskDetails(qc),
	]);

export function useCreateMilestone(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: CreateMilestoneInput) =>
			checked(
				await api<MilestoneDTO>(
					"POST",
					`/workspaces/${encodeURIComponent(ws)}/milestones`,
					input,
				),
				(s) => s.MilestoneDTO,
			),
		onSuccess: () => refresh(qc, ws),
	});
}

export function useUpdateMilestone(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({
			id,
			...patch
		}: UpdateMilestoneInput & { id: string }) =>
			checked(
				await api<MilestoneDTO>("PATCH", `/milestones/${id}`, patch),
				(s) => s.MilestoneDTO,
			),
		onSuccess: () => refresh(qc, ws),
	});
}

/** Its tasks stay, without a milestone: every cached task is stale after it. */
export function useDeleteMilestone(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => api<void>("DELETE", `/milestones/${id}`),
		onSuccess: () => refresh(qc, ws),
	});
}
