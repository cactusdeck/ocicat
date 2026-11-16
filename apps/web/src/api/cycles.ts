import type {
	CreateCycleInput,
	CycleDetailDTO,
	CycleDTO,
	UpdateCycleInput,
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
import { todayISO } from "./today";

/**
 * The cycles of a project and their details, all under one prefix so a `cycles` event (or a task
 * event, for the progress) marks them stale. The day of the browser is part of every key: a cycle's
 * state (active, ended...) depends on it, and the server never guesses it for us.
 */
export const cycleKeys = {
	project: (projectId: string) => ["projects", projectId, "cycles"] as const,
	list: (projectId: string, today: string) =>
		[...cycleKeys.project(projectId), "list", { today }] as const,
	details: (projectId: string) =>
		[...cycleKeys.project(projectId), "detail"] as const,
	detail: (projectId: string, id: string, today: string) =>
		[...cycleKeys.details(projectId), id, { today }] as const,
};

const withToday = (today: string) => `today=${encodeURIComponent(today)}`;

/** Every cycle of a project (closed ones too), by start date: names for rows, filters and history. */
export function useCycles(projectId: string | undefined, enabled = true) {
	const today = todayISO();
	return useQuery({
		queryKey: cycleKeys.list(projectId ?? "", today),
		enabled: enabled && Boolean(projectId),
		queryFn: async ({ signal }) =>
			checked(
				await get<CycleDTO[]>(
					`/projects/${projectId}/cycles?include=all&${withToday(today)}`,
					signal,
				),
				(s) => s.CycleDTO.array(),
			),
	});
}

/** One cycle with its progress. */
export function useCycle(
	projectId: string,
	id: string | undefined,
	enabled = true,
) {
	const today = todayISO();
	return useQuery({
		queryKey: cycleKeys.detail(projectId, id ?? "", today),
		enabled: enabled && Boolean(id),
		queryFn: async ({ signal }) =>
			checked(
				await get<CycleDetailDTO>(`/cycles/${id}?${withToday(today)}`, signal),
				(s) => s.CycleDetailDTO,
			),
	});
}

/** What a change to a cycle leaves stale: the cycles, and the tasks that sit in them. */
const refresh = (qc: QueryClient, projectId: string) =>
	Promise.all([
		qc.invalidateQueries({ queryKey: cycleKeys.project(projectId) }),
		invalidateTaskSearch(qc, projectId),
		invalidateTaskDetails(qc),
	]);

export function useCreateCycle(projectId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: CreateCycleInput) =>
			checked(
				await api<CycleDTO>(
					"POST",
					`/projects/${projectId}/cycles?${withToday(todayISO())}`,
					input,
				),
				(s) => s.CycleDTO,
			),
		onSuccess: () => refresh(qc, projectId),
	});
}

export function useUpdateCycle(projectId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({ id, ...patch }: UpdateCycleInput & { id: string }) =>
			checked(
				await api<CycleDTO>(
					"PATCH",
					`/cycles/${id}?${withToday(todayISO())}`,
					patch,
				),
				(s) => s.CycleDTO,
			),
		onSuccess: () => refresh(qc, projectId),
	});
}

export function useDeleteCycle(projectId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => api<void>("DELETE", `/cycles/${id}`),
		onSuccess: () => refresh(qc, projectId),
	});
}

/** Closes a cycle now: its open tasks move on, the server decides where. */
export function useCloseCycle(projectId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (id: string) =>
			checked(
				await api<CycleDTO>(
					"POST",
					`/cycles/${id}/close?${withToday(todayISO())}`,
				),
				(s) => s.CycleDTO,
			),
		onSuccess: () => refresh(qc, projectId),
	});
}
