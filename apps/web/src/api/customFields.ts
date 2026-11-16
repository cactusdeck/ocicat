import type {
	CreateCustomFieldInput,
	CustomFieldDTO,
	MoveCustomFieldInput,
	UpdateCustomFieldInput,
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

/** The fields of a project; every project-level change (and the `fields` live event) marks them stale. */
export const fieldKeys = {
	project: (projectId: string) => ["projects", projectId, "fields"] as const,
};

export function useCustomFields(projectId: string | undefined) {
	return useQuery({
		queryKey: fieldKeys.project(projectId ?? ""),
		enabled: Boolean(projectId),
		queryFn: async ({ signal }) =>
			checked(
				await get<CustomFieldDTO[]>(`/projects/${projectId}/fields`, signal),
				(s) => s.CustomFieldDTO.array(),
			),
	});
}

/** A change to a definition reaches the values on every task and the filters that name the field. */
function refreshFields(qc: QueryClient, projectId: string) {
	return Promise.all([
		qc.invalidateQueries({ queryKey: fieldKeys.project(projectId) }),
		invalidateTaskDetails(qc),
		invalidateTaskSearch(qc, projectId),
	]);
}

export function useCreateField(projectId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: CreateCustomFieldInput) =>
			checked(
				await api<CustomFieldDTO>(
					"POST",
					`/projects/${projectId}/fields`,
					input,
				),
				(s) => s.CustomFieldDTO,
			),
		onSuccess: () => refreshFields(qc, projectId),
	});
}

export function useUpdateField(projectId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({
			id,
			...patch
		}: UpdateCustomFieldInput & { id: string }) =>
			checked(
				await api<CustomFieldDTO>("PATCH", `/fields/${id}`, patch),
				(s) => s.CustomFieldDTO,
			),
		onSuccess: () => refreshFields(qc, projectId),
	});
}

/** `afterFieldId: null` puts the field first. */
export function useMoveField(projectId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({
			id,
			afterFieldId,
		}: { id: string } & MoveCustomFieldInput) =>
			checked(
				await api<CustomFieldDTO>("POST", `/fields/${id}/move`, {
					afterFieldId,
				}),
				(s) => s.CustomFieldDTO,
			),
		onSuccess: () =>
			qc.invalidateQueries({ queryKey: fieldKeys.project(projectId) }),
	});
}

export function useDeleteField(projectId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => api<void>("DELETE", `/fields/${id}`),
		onSuccess: () => refreshFields(qc, projectId),
	});
}

/**
 * How many live tasks have a value in the field (or in one option of it): what deleting it would
 * erase. Asked each time a confirmation opens, so the number is never older than the dialog.
 */
export function useFieldUsage(
	fieldId: string | undefined,
	optionId: string | undefined,
	enabled: boolean,
) {
	return useQuery({
		queryKey: ["fields", fieldId ?? "", "usage", optionId ?? null] as const,
		enabled: enabled && Boolean(fieldId),
		gcTime: 0,
		queryFn: async ({ signal }) => {
			const query = optionId ? `?option=${encodeURIComponent(optionId)}` : "";
			const { count } = await get<{ count: number }>(
				`/fields/${fieldId}/usage${query}`,
				signal,
			);
			return count;
		},
	});
}
