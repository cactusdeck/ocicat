import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { memo, type PointerEvent, useEffect, useRef } from "react";
import { useT } from "../../i18n";
import styles from "./Timeline.module.css";
import { useDropClick } from "./useDropClick";

/** The tray's heading: it takes the focus when a task placed from the tray has no bar to go to. */
export const TRAY_TITLE_ID = "timeline-tray-title";

/** A pointer must travel this far (px) before a press becomes a drag. */
const DRAG_FROM_PX = 3;

/**
 * The tasks with no date. Whoever can change them drags one onto the lanes (it starts on the day
 * under the pointer) or presses Enter on it to choose the day with the keyboard; for the rest each
 * one just opens its task.
 */
export const NoDatesTray = memo(function NoDatesTray({
	tasks,
	canEdit,
	placingId,
	onPick,
	onDrop,
	onOpen,
}: {
	tasks: readonly TaskSummaryDTO[];
	canEdit: boolean;
	/** The task whose day is being chosen with the keyboard. */
	placingId: string | null;
	onPick(task: TaskSummaryDTO): void;
	onDrop(task: TaskSummaryDTO, x: number, y: number): void;
	onOpen(ref: string, from: HTMLElement): void;
}) {
	const t = useT();
	const drops = useDropClick();
	const stop = useRef<(() => void) | null>(null);
	useEffect(() => () => stop.current?.(), []);

	function onPointerDown(
		event: PointerEvent<HTMLButtonElement>,
		task: TaskSummaryDTO,
	) {
		if (!canEdit || event.button !== 0) return;
		const x0 = event.clientX;
		const y0 = event.clientY;
		let active = false;
		const move = (e: globalThis.PointerEvent) => {
			if (
				Math.abs(e.clientX - x0) >= DRAG_FROM_PX ||
				Math.abs(e.clientY - y0) >= DRAG_FROM_PX
			)
				active = true;
		};
		const up = (e: globalThis.PointerEvent) => {
			end();
			if (!active) return;
			drops.dropped(task.id);
			onDrop(task, e.clientX, e.clientY);
		};
		function end() {
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
			window.removeEventListener("pointercancel", end);
			document.body.removeAttribute("data-timeline-dragging");
			stop.current = null;
		}
		stop.current?.();
		stop.current = end;
		document.body.setAttribute("data-timeline-dragging", "true");
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
		window.addEventListener("pointercancel", end);
	}

	if (tasks.length === 0) return null;
	return (
		<section className={styles.tray} aria-labelledby={TRAY_TITLE_ID}>
			<h2 id={TRAY_TITLE_ID} className={styles.trayTitle} tabIndex={-1}>
				{t("timeline.noDates", { count: tasks.length })}
			</h2>
			{canEdit ? (
				<p className={styles.meta}>{t("timeline.noDates.help")}</p>
			) : null}
			<ul className={styles.trayList}>
				{tasks.map((task) => (
					<li key={task.id}>
						<button
							type="button"
							className={styles.trayItem}
							data-tray-task={task.id}
							aria-pressed={canEdit ? placingId === task.id : undefined}
							onPointerDown={(event) => onPointerDown(event, task)}
							onClick={(event) => {
								if (drops.swallow(task.id)) return;
								if (canEdit) onPick(task);
								else onOpen(task.ref, event.currentTarget);
							}}
						>
							<span className={styles.ref}>{task.ref}</span> {task.title}
						</button>
					</li>
				))}
			</ul>
		</section>
	);
});
