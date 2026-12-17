import * as RadixDialog from "@radix-ui/react-dialog";
import { lazy, Suspense, useEffect } from "react";
import { ApiError } from "../../api/client";
import {
	forgetDeletedHere,
	useTaskByRef,
	wasDeletedHere,
} from "../../api/tasks";
import { useT } from "../../i18n";
import { Button, LoadingArea, useDelayedLoader } from "../../ui";
import { CloseIcon } from "../../ui/icons";
import { ErrorState } from "../common/states";
import { useShell } from "../shell/ShellContext";
import { draftsOf } from "./drafts";
import { DeletedPanel, useDeletedByOther } from "./TaskDeleted";
import styles from "./TaskPeek.module.css";
import { TaskSurface } from "./TaskSurface";

// The task itself (Markdown, activity, pickers) loads the first time a panel opens.
const TaskDetail = lazy(() =>
	import("./TaskDetail").then((m) => ({ default: m.TaskDetail })),
);

/** Tells this code apart in the build: it loads with the pages that have the panel, never at startup. */
const CHUNK_MARKER = "ocicat-task-peek";

/**
 * The task sheet over a list or board: one task, edited in place, in a `TaskSurface` (a side panel
 * or a centered window, as the person chose); the heading of the task is an `h2`. It only knows the
 * reference it is given; `PeekProvider` owns the address and where the focus goes afterwards.
 */
export function TaskPeek({
	reference,
	onClose,
	onRename,
	onDeleted,
	restoreFocus,
}: {
	reference: string | null;
	onClose(): void;
	/** The reference in the address was an old one: this is the current one. */
	onRename(ref: string): void;
	onDeleted(): void;
	restoreFocus(): void;
}) {
	const t = useT();
	const { workspace } = useShell();
	const query = useTaskByRef(workspace?.id, reference ?? undefined);
	const task = query.data;
	const renamed = task !== undefined && task.ref !== reference;
	const deletedBy = useDeletedByOther(query.isError ? task : undefined);
	const workspaceId = workspace?.id;
	// The task on its way: the loading mark after the delay, held until it has formed.
	const loader = useDelayedLoader(
		reference !== null && !query.isError && (!task || renamed),
	);
	useEffect(() => {
		if (reference === null) forgetDeletedHere();
	}, [reference]);
	useEffect(() => {
		if (task && renamed) onRename(task.ref);
	}, [task, renamed, onRename]);

	let body: React.ReactNode;
	// A task deleted from here answers 404 until the panel has closed: that is not "not found".
	if (query.isError && wasDeletedHere(reference)) {
		body = (
			<div aria-busy="true">
				<Bar title={reference ?? t("peek.loading")} />
				<LoadingArea workspaceId={workspaceId} />
			</div>
		);
	} else if (query.isError && deletedBy) {
		body = <DeletedPanel message={deletedBy} taskId={task?.id ?? ""} />;
	} else if (query.isError) {
		const missing =
			query.error instanceof ApiError && query.error.status === 404;
		body = (
			<>
				<Bar title={missing ? t("peek.notFound") : t("task.loadError")} />
				{missing ? (
					<p className={styles.hint}>{t("peek.notFound.hint")}</p>
				) : (
					<ErrorState
						message={t("task.loadError")}
						onRetry={() => query.refetch()}
					/>
				)}
			</>
		);
	} else if (!task || renamed || loader.blocking) {
		body = (
			<div aria-busy="true">
				<Bar title={reference ?? t("peek.loading")} />
				<LoadingArea visible={loader.visible} workspaceId={workspaceId} />
			</div>
		);
	} else {
		body = (
			<Suspense
				fallback={
					<div aria-busy="true">
						<Bar title={task.ref} />
						<LoadingArea workspaceId={workspaceId} />
					</div>
				}
			>
				<TaskDetail task={task} variant="peek" onDeleted={onDeleted} />
			</Suspense>
		);
	}

	return (
		<TaskSurface
			open={reference !== null}
			onClose={onClose}
			restoreFocus={restoreFocus}
			hasUnsaved={() => task !== undefined && draftsOf(task.id).length > 0}
			chunk={CHUNK_MARKER}
		>
			{body}
		</TaskSurface>
	);
}

/** The top of the panel while there is no task to show: its name and the way out. */
function Bar({ title }: { title: string }) {
	const t = useT();
	return (
		<div className={styles.bar}>
			<RadixDialog.Title className={styles.barTitle}>{title}</RadixDialog.Title>
			<RadixDialog.Close asChild>
				<Button size="sm" variant="ghost" aria-label={t("peek.close")}>
					<CloseIcon />
				</Button>
			</RadixDialog.Close>
		</div>
	);
}
