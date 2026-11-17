import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { invalidateTaskSearch } from "../../api/search";
import { usePatchTask } from "../../api/tasks";
import { useT } from "../../i18n";
import { useToast } from "../../ui";
import type { Span } from "./timelineModel";

/**
 * Saving the dates of a bar. The new dates show at once and stay, whatever a refresh brings in
 * meanwhile, until the server has them and the tasks were read again: the bar never jumps back
 * and forth. Both dates are always sent, as the person sees them: the last to write wins.
 */
export function useDateEdits(projectId: string) {
	const t = useT();
	const qc = useQueryClient();
	const toast = useToast();
	const { mutateAsync: patch } = usePatchTask();
	const [pending, setPending] = useState<ReadonlyMap<string, Span>>(
		() => new Map(),
	);

	const save = useCallback(
		async (task: TaskSummaryDTO, span: Span): Promise<boolean> => {
			setPending((prev) => new Map(prev).set(task.id, span));
			let saved = false;
			try {
				await patch({
					id: task.id,
					startDate: span.start,
					dueDate: span.end,
				});
				saved = true;
			} catch (error) {
				toast.show({
					title: error instanceof Error ? error.message : t("errors.generic"),
					tone: "error",
				});
			}
			// Read again (cancelling a read that started before the write) before the dates are let go.
			await invalidateTaskSearch(qc, projectId);
			setPending((prev) => {
				// A newer change of the same bar keeps its own dates.
				if (prev.get(task.id) !== span) return prev;
				const next = new Map(prev);
				next.delete(task.id);
				return next;
			});
			return saved;
		},
		[patch, qc, projectId, t, toast],
	);

	return { pending, save };
}
