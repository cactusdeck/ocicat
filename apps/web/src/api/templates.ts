import type {
	CreateTemplateInput,
	TemplateDTO,
	UpdateTemplateInput,
} from "@cactusdeck/pulso-shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";
import { checked, get } from "./queries";

/** The templates of a project; every change (and the `templates` live event) marks them stale. */
export const templateKeys = {
	project: (projectId: string) => ["projects", projectId, "templates"] as const,
};

export function useTemplates(projectId: string | undefined) {
	return useQuery({
		queryKey: templateKeys.project(projectId ?? ""),
		enabled: Boolean(projectId),
		queryFn: async ({ signal }) =>
			checked(
				await get<TemplateDTO[]>(`/projects/${projectId}/templates`, signal),
				(s) => s.TemplateDTO.array(),
			),
	});
}

export function useCreateTemplate(projectId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: CreateTemplateInput) =>
			checked(
				await api<TemplateDTO>(
					"POST",
					`/projects/${projectId}/templates`,
					input,
				),
				(s) => s.TemplateDTO,
			),
		onSuccess: () =>
			qc.invalidateQueries({ queryKey: templateKeys.project(projectId) }),
	});
}

export function useUpdateTemplate(projectId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({
			id,
			...patch
		}: UpdateTemplateInput & { id: string }) =>
			checked(
				await api<TemplateDTO>("PATCH", `/templates/${id}`, patch),
				(s) => s.TemplateDTO,
			),
		onSuccess: () =>
			qc.invalidateQueries({ queryKey: templateKeys.project(projectId) }),
	});
}

export function useDeleteTemplate(projectId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => api<void>("DELETE", `/templates/${id}`),
		onSuccess: () =>
			qc.invalidateQueries({ queryKey: templateKeys.project(projectId) }),
	});
}
