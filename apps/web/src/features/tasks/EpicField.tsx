import type { ProjectDetailDTO, TaskRefDTO } from "@ocicat/shared";
import { type KeyboardEvent, useId, useRef, useState } from "react";
import { type EpicInfo, useProjectEpics } from "../../api/search";
import { useT } from "../../i18n";
import { Input, Popover } from "../../ui";
import { TaskChip } from "./TaskChip";
import styles from "./TaskDetail.module.css";

const plain = (s: string) =>
	s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * The epic of a task: a search over the epics of its project (nothing else can be chosen) and
 * "Sin épica". The choice goes to `onChange` (a task changes at once; a new one keeps it). A
 * sub-task without an epic of its own shows its parent's, marked "de la tarea padre" (shown, not
 * stored; picking sets its own).
 */
export function EpicField({
	projectId,
	project,
	workspaceId,
	readOnly,
	epic: current,
	inheritedId = null,
	onChange,
}: {
	projectId: string;
	project: ProjectDetailDTO | undefined;
	workspaceId: string;
	readOnly: boolean;
	/** The epic now, or null. */
	epic: TaskRefDTO | null;
	/** Without an epic of its own: the parent's, shown and not stored. */
	inheritedId?: string | null;
	onChange(epic: TaskRefDTO | null): void;
}) {
	const t = useT();
	const labelId = useId();
	const valueId = useId();
	const list = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const inheritFrom = current ? null : inheritedId;
	const epics = useProjectEpics(
		workspaceId,
		projectId,
		open || inheritFrom !== null,
	);
	const inherited = epics.data?.find((e) => e.id === inheritFrom);
	const needle = plain(query.trim());
	const shown = (epics.data ?? []).filter(
		(e) => needle === "" || plain(`${e.ref} ${e.title}`).includes(needle),
	);

	function choose(epic: EpicInfo | null) {
		setOpen(false);
		setQuery("");
		if (epic === null) return onChange(null);
		if (!project) return;
		const status = project.statuses.find((s) => s.id === epic.statusId);
		onChange({
			id: epic.id,
			ref: epic.ref,
			title: epic.title,
			statusCategory: status?.category ?? "unstarted",
			project,
		});
	}

	function onKeyDown(event: KeyboardEvent) {
		const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
		if (step === undefined) return;
		event.preventDefault();
		const stops = [
			...(list.current?.querySelectorAll<HTMLElement>("input, button") ?? []),
		];
		const at = stops.indexOf(document.activeElement as HTMLElement);
		stops[at + step]?.focus();
	}

	return (
		<div className={styles.parentField}>
			<span id={labelId} className={styles.propLabel}>
				{t("task.epic")}
			</span>
			<Popover
				aria-label={t("task.epic")}
				open={open}
				onOpenChange={(next) => {
					setOpen(next);
					setQuery("");
				}}
				trigger={
					<button
						type="button"
						className={styles.parentTrigger}
						disabled={readOnly || project === undefined}
						aria-labelledby={`${labelId} ${valueId}`}
					>
						<span id={valueId} className={styles.parentValue}>
							{current ? (
								<TaskChip task={current} />
							) : inherited ? (
								<span className={styles.inheritedEpic}>
									<span className={styles.ref}>{inherited.ref}</span>{" "}
									{inherited.title} · {t("task.epic.fromParent")}
								</span>
							) : (
								<span className={styles.muted}>{t("task.epic.none")}</span>
							)}
						</span>
					</button>
				}
			>
				{/* biome-ignore lint/a11y/noStaticElementInteractions: arrow keys only move focus between real controls */}
				<div ref={list} className={styles.parentPanel} onKeyDown={onKeyDown}>
					<div className={styles.picker}>
						<Input
							type="text"
							value={query}
							autoFocus
							autoComplete="off"
							aria-label={t("task.epic.filter")}
							placeholder={t("task.epic.filter")}
							onChange={(e) => setQuery(e.target.value)}
						/>
						<ul className={styles.pickerList}>
							<li>
								<button
									type="button"
									className={styles.pickerItem}
									onClick={() => choose(null)}
								>
									{t("task.epic.none")}
								</button>
							</li>
							{shown.map((epic) => (
								<li key={epic.id}>
									<button
										type="button"
										className={styles.pickerItem}
										onClick={() => choose(epic)}
									>
										<span className={styles.ref}>{epic.ref}</span>
										<span className={styles.pickerTitle}>{epic.title}</span>
									</button>
								</li>
							))}
						</ul>
						{epics.isSuccess && shown.length === 0 ? (
							<p className={styles.pickerEmpty}>
								{t(
									(epics.data ?? []).length === 0
										? "task.epic.empty"
										: "task.epic.noMatch",
								)}
							</p>
						) : null}
					</div>
				</div>
			</Popover>
		</div>
	);
}
