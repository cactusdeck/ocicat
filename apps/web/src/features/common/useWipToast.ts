import type { ProjectDetailDTO, TaskWarning } from "@cactusdeck/pulso-shared";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useT } from "../../i18n";
import { useToast } from "../../ui";

/**
 * Tells the person about the `warnings` a write came back with (a task that entered a column past
 * its WIP limit): one info toast per warning, which does not take the focus. The write already
 * happened; the status name comes from the project details in the cache.
 */
export function useWipToast() {
	const t = useT();
	const toast = useToast();
	const qc = useQueryClient();
	return useCallback(
		(warnings: readonly TaskWarning[] | undefined) => {
			for (const warning of warnings ?? []) {
				const status = qc
					.getQueriesData<ProjectDetailDTO>({
						predicate: (q) =>
							q.queryKey[2] === "projects" && q.queryKey[3] === "detail",
					})
					.flatMap(([, project]) => project?.statuses ?? [])
					.find((s) => s.id === warning.statusId);
				toast.show({
					title: t("board.wipExceeded", {
						status: status?.name ?? t("board.wip.column"),
						count: warning.count,
						limit: warning.limit,
					}),
					tone: "info",
				});
			}
		},
		[qc, t, toast],
	);
}
