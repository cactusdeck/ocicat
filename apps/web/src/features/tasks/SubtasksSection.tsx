import type { ProjectDetailDTO, TaskDetailDTO } from "@cactusdeck/pulso-shared";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useCreateTask } from "../../api/tasks";
import { useT } from "../../i18n";
import { Button, Input, useToast } from "../../ui";
import { CheckCircleIcon, PlusIcon } from "../../ui/icons";
import { TaskChip } from "./TaskChip";
import styles from "./TaskDetail.module.css";

/** The sub-tasks of a task with their progress, and a line to add one more. */
export function SubtasksSection({
	task,
	project,
	slug,
	readOnly,
}: {
	task: TaskDetailDTO;
	project: ProjectDetailDTO | undefined;
	slug: string;
	readOnly: boolean;
}) {
	const t = useT();
	const toast = useToast();
	const create = useCreateTask();
	const [adding, setAdding] = useState(false);
	const [title, setTitle] = useState("");
	const [pending, setPending] = useState(false);
	const input = useRef<HTMLInputElement>(null);
	const addButton = useRef<HTMLButtonElement>(null);
	const { total, done } = task.subtasks;

	// The input is disabled while a sub-task is created, which drops its focus: take it back after.
	const wasPending = useRef(false);
	useEffect(() => {
		if (wasPending.current && !pending) input.current?.focus();
		wasPending.current = pending;
	}, [pending]);

	async function add() {
		const clean = title.trim();
		if (clean === "" || pending) return;
		setPending(true);
		try {
			await create.mutateAsync({
				projectId: task.projectId,
				title: clean,
				parentId: task.id,
			});
			setTitle("");
		} catch (error) {
			toast.show({
				title: error instanceof Error ? error.message : t("errors.generic"),
				tone: "error",
			});
		} finally {
			setPending(false);
		}
	}

	function onKeyDown(event: KeyboardEvent) {
		if (event.key === "Enter") {
			event.preventDefault();
			void add();
		} else if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			if (pending) return;
			setAdding(false);
			setTitle("");
			// The button is mounted again by then.
			queueMicrotask(() => addButton.current?.focus());
		}
	}

	return (
		<section aria-labelledby="subtasks-title" className={styles.section}>
			<div className={styles.sectionHead}>
				<h2 id="subtasks-title" className={styles.sectionTitle}>
					{t("task.subtasks")}
					{total > 0 ? (
						<span className={styles.progress}>
							<span aria-hidden="true">
								{done}/{total}
							</span>
							<span className={styles.srOnly}>
								{t("task.subtasks.progress", { done, total })}
							</span>
						</span>
					) : null}
				</h2>
				{adding || project === undefined ? null : (
					<Button
						ref={addButton}
						size="sm"
						disabled={readOnly}
						onClick={() => setAdding(true)}
					>
						<PlusIcon />
						{t("task.subtasks.add")}
					</Button>
				)}
			</div>
			{task.subtaskRefs.length === 0 && !adding ? (
				<p className={styles.muted}>{t("task.subtasks.empty")}</p>
			) : (
				<ul className={styles.refList}>
					{task.subtaskRefs.map((sub) => (
						<li key={sub.id} className={styles.refItem}>
							<span
								className={styles.statusMark}
								data-done={sub.statusCategory === "done" || undefined}
								role="img"
								aria-label={t(`statuses.category.${sub.statusCategory}`)}
							>
								<CheckCircleIcon size={14} />
							</span>
							<Link to={`/w/${slug}/t/${sub.ref}`} className={styles.refLink}>
								<TaskChip task={sub} />
							</Link>
						</li>
					))}
				</ul>
			)}
			{adding ? (
				<div className={styles.inlineAdd}>
					<Input
						ref={input}
						value={title}
						disabled={pending}
						autoFocus
						autoComplete="off"
						aria-label={t("task.subtasks.placeholder")}
						placeholder={t("task.subtasks.placeholder")}
						onChange={(e) => setTitle(e.target.value)}
						onKeyDown={onKeyDown}
					/>
					<Button
						variant="primary"
						loading={pending}
						disabled={title.trim() === ""}
						onClick={() => void add()}
					>
						{t("task.subtasks.create")}
					</Button>
				</div>
			) : null}
		</section>
	);
}
