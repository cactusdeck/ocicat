import type { TaskDetailDTO } from "@cactusdeck/pulso-shared";
import * as RadixDialog from "@radix-ui/react-dialog";
import { type KeyboardEvent, lazy, Suspense, useEffect, useRef } from "react";
import { ApiError } from "../../api/client";
import { useTaskByRef } from "../../api/tasks";
import { useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import { CloseIcon } from "../../ui/icons";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { useShell } from "../shell/ShellContext";
import styles from "./TaskPeek.module.css";

// The task itself (Markdown, activity, pickers) loads the first time a panel opens.
const TaskDetail = lazy(() =>
	import("./TaskDetail").then((m) => ({ default: m.TaskDetail })),
);

/**
 * The side sheet over a list or board: one task, edited in place. A modal dialog (focus stays
 * inside, the view behind is inert); the heading of the task is an `h2`. It only knows the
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
	const toast = useToast();
	const { workspace } = useShell();
	const query = useTaskByRef(workspace?.id, reference ?? undefined);
	const content = useRef<HTMLDivElement>(null);
	// What was on screen, kept while the panel closes after deleting its task (the cache no longer
	// has it, and the panel must not say "not found" about a task it just deleted).
	const lastTask = useRef<TaskDetailDTO | null>(null);
	const deleting = useRef(false);
	// Set while an Escape that reaches this panel (and no menu or list above it) is on its way.
	const escaping = useRef(false);
	const task = query.data;
	const renamed = task !== undefined && task.ref !== reference;
	if (task && !renamed) lastTask.current = task;
	if (reference === null) deleting.current = false;
	useEffect(() => {
		if (task && renamed) onRename(task.ref);
	}, [task, renamed, onRename]);

	function onKeyDown(event: KeyboardEvent) {
		if (event.key !== "Escape" || !escaping.current) return;
		// A field that has something typed in it keeps the Escape (nothing is lost by accident).
		const field = event.target;
		if (
			(field instanceof HTMLInputElement ||
				field instanceof HTMLTextAreaElement) &&
			field.value.trim() !== ""
		)
			return;
		onClose();
	}

	const shown = deleting.current ? lastTask.current : null;
	let body: React.ReactNode;
	if (shown && (query.isError || !task)) {
		body = (
			<Suspense fallback={<Bar title={shown.ref} />}>
				<TaskDetail task={shown} variant="peek" />
			</Suspense>
		);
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
	} else if (!task || renamed) {
		body = (
			<div aria-busy="true">
				<Bar title={reference ?? t("peek.loading")} />
				<Skeleton width="60%" height={20} />
			</div>
		);
	} else {
		body = (
			<Suspense
				fallback={
					<div aria-busy="true">
						<Bar title={task.ref} />
						<Skeleton width="60%" height={20} />
					</div>
				}
			>
				<TaskDetail
					task={task}
					variant="peek"
					onDeleting={(going) => {
						deleting.current = going;
					}}
					onDeleted={onDeleted}
				/>
			</Suspense>
		);
	}

	return (
		<RadixDialog.Root
			open={reference !== null}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<RadixDialog.Portal>
				<RadixDialog.Overlay className={styles.overlay} />
				<RadixDialog.Content
					ref={content}
					className={styles.sheet}
					data-shortcut-scope="task"
					aria-describedby={undefined}
					onOpenAutoFocus={(event) => {
						// The reader starts at the top (the title), not on a button.
						event.preventDefault();
						content.current?.focus();
					}}
					onCloseAutoFocus={(event) => {
						event.preventDefault();
						restoreFocus();
					}}
					onEscapeKeyDown={(event) => {
						// What is being edited gets the Escape first (it stops it); anything else closes.
						event.preventDefault();
						escaping.current = true;
						setTimeout(() => {
							escaping.current = false;
						}, 0);
					}}
					onKeyDown={onKeyDown}
					onInteractOutside={(event) => {
						// A click outside would drop a comment or description that is not saved yet.
						const drafts = content.current?.querySelectorAll("textarea") ?? [];
						if (Array.from(drafts).some((el) => el.value.trim() !== "")) {
							event.preventDefault();
							toast.show({ title: t("peek.unsaved"), tone: "info" });
						}
					}}
				>
					{body}
				</RadixDialog.Content>
			</RadixDialog.Portal>
		</RadixDialog.Root>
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
