import type {
	ProjectDependenciesDTO,
	RelationDTO,
} from "@cactusdeck/pulso-shared";
import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import type { t as translate } from "../i18n";
import { ApiError, api } from "./client";
import { checked } from "./queries";
import { invalidateTaskDetails } from "./tasks";

/** Cached per project; every task event of the project marks it stale (a relation announces both tasks). */
export const dependencyKeys = {
	project: (projectId: string) =>
		["projects", projectId, "dependencies"] as const,
};

/** Every project's dependencies: who can read which project changed, so the counts of others may too. */
export const staleAllDependencies = (qc: QueryClient) =>
	qc.invalidateQueries({
		predicate: (q) =>
			q.queryKey[0] === "projects" && q.queryKey[2] === "dependencies",
	});

/** The "blocks" relations between tasks of a project, and per task how many reach other projects. */
export function useDependencies(projectId: string) {
	return useQuery({
		queryKey: dependencyKeys.project(projectId),
		queryFn: async ({ signal }) =>
			checked(
				await api<ProjectDependenciesDTO>(
					"GET",
					`/projects/${encodeURIComponent(projectId)}/dependencies`,
					undefined,
					{ signal },
				),
				(s) => s.ProjectDependenciesDTO,
			),
	});
}

/** `from` blocks `to` (an id or a reference). The project's dependencies and the two tasks go stale. */
export function useAddDependency(projectId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({ from, to }: { from: string; to: string }) =>
			checked(
				await api<RelationDTO>("POST", `/tasks/${from}/relations`, {
					type: "blocks",
					taskId: to,
				}),
				(s) => s.RelationDTO,
			),
		onSuccess: () => {
			void qc.invalidateQueries({
				queryKey: dependencyKeys.project(projectId),
			});
			void invalidateTaskDetails(qc);
		},
	});
}

/**
 * What to say when a dependency is refused. A cycle names its path in the person's language: the
 * server marks each stretch of tasks they cannot see with `null`. Anything else is the server's text.
 */
export function dependencyError(error: unknown, t: typeof translate): string {
	if (!(error instanceof ApiError)) return t("errors.generic");
	const path = error.details?.path;
	if (
		error.code === "conflict" &&
		Array.isArray(path) &&
		path.every((step) => step === null || typeof step === "string")
	) {
		const chain = (path as (string | null)[])
			.map((step) => step ?? t("timeline.dependency.hidden"))
			.join(" → ");
		return t("timeline.dependency.cycle", { path: chain });
	}
	return error.message;
}
