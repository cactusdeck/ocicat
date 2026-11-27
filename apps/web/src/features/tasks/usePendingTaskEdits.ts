import type { TaskSummaryDTO, UpdateTaskInput } from "@cactusdeck/pulso-shared";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { invalidateTaskSearch } from "../../api/search";
import { usePatchTask } from "../../api/tasks";
import { useT } from "../../i18n";
import { useToast } from "../../ui";

/**
 * Changes to a task drawn only as a card or a bar (the timeline's dates, the calendar's due date).
 * The change shows at once and stays, whatever a refresh brings in meanwhile, until the server has
 * it and the tasks were read again: nothing jumps back and forth. One `PATCH` with `toPatch(change)`;
 * a refusal says why in a toast and the task goes back. `save` answers whether it was saved.
 */
export function usePendingTaskEdits<C>(
	projectId: string,
	toPatch: (change: C) => UpdateTaskInput,
) {
	const t = useT();
	const qc = useQueryClient();
	const toast = useToast();
	const { mutateAsync: patch } = usePatchTask();
	const [pending, setPending] = useState<ReadonlyMap<string, C>>(
		() => new Map(),
	);

	const save = useCallback(
		async (task: TaskSummaryDTO, change: C): Promise<boolean> => {
			setPending((prev) => new Map(prev).set(task.id, change));
			let saved = false;
			try {
				await patch({ id: task.id, ...toPatch(change) });
				saved = true;
			} catch (error) {
				toast.show({
					title: error instanceof Error ? error.message : t("errors.generic"),
					tone: "error",
				});
			}
			// Read again (cancelling a read that started before the write) before the change is let go.
			await invalidateTaskSearch(qc, projectId);
			setPending((prev) => {
				// A newer change of the same task keeps its own value.
				if (prev.get(task.id) !== change) return prev;
				const next = new Map(prev);
				next.delete(task.id);
				return next;
			});
			return saved;
		},
		[patch, toPatch, qc, projectId, t, toast],
	);

	return { pending, save };
}
