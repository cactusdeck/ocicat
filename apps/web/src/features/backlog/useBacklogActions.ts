import type {
	CycleDTO,
	SearchTasksDTO,
	TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import {
	type InfiniteData,
	type QueryKey,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../../api/client";
import { cycleKeys } from "../../api/cycles";
import { invalidateTaskSearch, searchKeys } from "../../api/search";
import { invalidateTaskDetails, useMoveTask } from "../../api/tasks";
import { useT } from "../../i18n";
import { holdProject } from "../../realtime/invalidate";
import { useToast } from "../../ui";
import { followFocus } from "../board/moveCache";
import { announce } from "../common/announce";
import { cycleLabel } from "../cycles/cycleModel";
import { useProjectRights } from "../projects/useProjectRights";
import type { Scope } from "../views/TaskScope";
import { flat, withOrder, withoutTask, withTaskAfter } from "./backlogCache";
import { backlogConfig, placeBetween, reordered } from "./backlogModel";

type Pages = InfiniteData<SearchTasksDTO, string | null>;
type Focus = "card" | "trigger" | "none";

/** What the backlog does to tasks: put one in another place of the order, or in a cycle. */
export interface BacklogActions {
	/** Takes `taskId` to place `to` (0-based) of the loaded list. */
	reorder(taskId: string, to: number, focus: Focus): void;
	toCycle(task: TaskSummaryDTO, cycle: CycleDTO, focus: Focus): void;
	pendingIds: ReadonlySet<string>;
	/** Whoever can write in an open project (not a guest, not archived). */
	canMove: boolean;
	/** While a row is in the air, what others do to the project waits. */
	hold(): () => void;
}

/**
 * Optimistic changes of the backlog: the list shows the new order (or loses the task) now, the request
 * goes after, and any failure puts the old picture back with a notice. The project is held while
 * the request is on its way so another person's change does not undo the picture.
 */
export function useBacklogActions(scope: Scope): BacklogActions {
	const qc = useQueryClient();
	const t = useT();
	const toast = useToast();
	const move = useMoveTask();
	const assign = useMutation({
		mutationFn: ({ id, cycleId }: { id: string; cycleId: string }) =>
			api<void>("PATCH", `/tasks/${id}`, { cycleId }),
	});
	const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());
	const inFlight = useRef(new Set<string>());
	const watchers = useRef(new Set<() => void>());
	const project = scope.project;
	const rights = useProjectRights(project);
	const canMove = !!project && rights.write && project.archivedAt === null;

	useEffect(() => {
		const all = watchers.current;
		return () => {
			for (const stop of all) stop();
			all.clear();
		};
	}, []);
	const follow = useCallback((taskId: string, kind: Focus, leaves: boolean) => {
		let ended = false;
		let stop: (() => void) | undefined;
		stop = followFocus(taskId, kind, leaves, () => {
			ended = true;
			if (stop) watchers.current.delete(stop);
		});
		if (!ended) watchers.current.add(stop);
	}, []);

	/**
	 * Runs `change` on the list's cache, `send` after. When `send` fails only this task goes back to
	 * where it was (after its old neighbour), so another move still on its way keeps its picture; the
	 * list is read again once no move is on its way any more.
	 */
	const run = useCallback(
		async (
			task: Pick<TaskSummaryDTO, "id" | "ref">,
			change: (data: Pages) => Pages,
			send: () => Promise<void>,
			onError: (error: unknown) => void,
			focus: { kind: Focus; leaves: boolean },
		) => {
			if (!project) return;
			if (inFlight.current.has(task.id)) {
				toast.show({
					title: t("board.stillMoving", { ref: task.ref }),
					tone: "info",
				});
				return;
			}
			inFlight.current.add(task.id);
			setPendingIds(new Set(inFlight.current));
			const release = holdProject(project.id);
			const key: QueryKey = searchKeys.list(scope, backlogConfig(project));
			let undo: ((data: Pages) => Pages) | undefined;
			try {
				// A refetch under way would bring back the old picture over this one.
				await qc.cancelQueries({ queryKey: searchKeys.scope(scope) });
				const before = qc.getQueryData<Pages>(key);
				if (before) {
					const list = flat(before);
					const index = list.findIndex((x) => x.id === task.id);
					const original = list[index];
					if (original) {
						const prevId = index > 0 ? (list[index - 1]?.id ?? null) : null;
						undo = (data) => withTaskAfter(data, original, prevId, index);
					}
					qc.setQueryData<Pages>(key, change(before));
				}
				follow(task.id, focus.kind, focus.leaves);
				await send();
			} catch (error) {
				// Only this task goes back: whatever other moves drew meanwhile stays.
				if (undo) {
					const now = qc.getQueryData<Pages>(key);
					if (now) qc.setQueryData<Pages>(key, undo(now));
				}
				follow(task.id, focus.kind === "none" ? "card" : focus.kind, false);
				onError(error);
			} finally {
				inFlight.current.delete(task.id);
				setPendingIds(new Set(inFlight.current));
				// Read again once the last move is answered: earlier, the server's list would undo the
				// picture of a move still on its way.
				if (inFlight.current.size === 0) {
					void invalidateTaskSearch(qc, project.id);
					void invalidateTaskDetails(qc);
					void qc.invalidateQueries({
						queryKey: cycleKeys.project(project.id),
					});
				}
				release();
			}
		},
		[project, scope, qc, t, toast, follow],
	);

	const reorder = useCallback<BacklogActions["reorder"]>(
		(taskId, to, focus) => {
			if (!canMove) return;
			const list = flat(
				qc.getQueryData<Pages>(searchKeys.list(scope, backlogConfig(project))),
			);
			const task = list.find((x) => x.id === taskId);
			const next = reordered(list, taskId, to);
			if (!task || next.every((x, i) => x.id === list[i]?.id)) return;
			const at = next.findIndex((x) => x.id === taskId);
			const place = placeBetween(next[at - 1], next[at + 1]);
			void run(
				task,
				(data) =>
					withOrder(
						data,
						next.map((x) => x.id),
					),
				async () => {
					await move.mutateAsync({ id: task.id, ...place });
				},
				() =>
					toast.show({
						title: t("board.moveFailed", { ref: task.ref }),
						tone: "error",
					}),
				{ kind: focus, leaves: false },
			);
		},
		[canMove, qc, scope, project, run, move, t, toast],
	);

	const toCycle = useCallback<BacklogActions["toCycle"]>(
		(task, cycle, focus) => {
			if (!canMove) return;
			const name = cycleLabel(cycle, t);
			void run(
				task,
				(data) => withoutTask(data, task.id),
				async () => {
					await assign.mutateAsync({ id: task.id, cycleId: cycle.id });
					announce(t("backlog.moved", { ref: task.ref, name }));
				},
				(error) =>
					toast.show({
						// The cycle closed (or went away) after this screen read it.
						title:
							error instanceof ApiError && error.status === 422
								? t("backlog.cycleGone", { ref: task.ref })
								: t("board.moveFailed", { ref: task.ref }),
						tone:
							error instanceof ApiError && error.status === 422
								? "info"
								: "error",
					}),
				{ kind: focus, leaves: true },
			);
		},
		[canMove, run, assign, t, toast],
	);

	const projectId = project?.id;
	const hold = useCallback(
		() => (projectId ? holdProject(projectId) : () => {}),
		[projectId],
	);
	return { reorder, toCycle, pendingIds, canMove, hold };
}
