import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import {
	type KeyboardEvent,
	memo,
	type PointerEvent,
	useEffect,
	useRef,
	useState,
} from "react";
import { useT } from "../../i18n";
import { announce } from "../common/announce";
import type { RoadmapWindow } from "../roadmap/roadmapModel";
import styles from "./Timeline.module.css";
import {
	barBox,
	edgePx,
	MIN_BAR_PX,
	resizeSpan,
	type Span,
	sameSpan,
	shiftSpan,
} from "./timelineModel";
import { useDropClick } from "./useDropClick";

/** A pointer must travel this far (px) before a press becomes a drag. */
const DRAG_FROM_PX = 3;
/** Arrow keys change the bar at once; the dates are saved this long after the last key (or on blur). */
const KEY_SAVE_MS = 500;

export interface BarProps {
	task: TaskSummaryDTO;
	/** The dates shown: the task's, or the ones being saved. */
	span: Span;
	win: RoadmapWindow;
	dayPx: number;
	canEdit: boolean;
	epic?: boolean;
	helpId: string;
	/** "del 3 al 5 de marzo". */
	rangeOf(span: Span): string;
	onSave(task: TaskSummaryDTO, span: Span): void;
	onOpen(ref: string, from: HTMLElement): void;
	/** `from` now blocks `to` (dragged from the handle onto another bar). */
	onLink(fromId: string, toId: string): void;
	onLinking(on: boolean): void;
}

type Mode = "move" | "start" | "end";

/** Calls `onMove` and `onUp` with the pointer until it is released; returns how to stop early. */
function follow(
	onMove: (event: globalThis.PointerEvent) => void,
	onUp: (event: globalThis.PointerEvent | null) => void,
): () => void {
	const up = (event: globalThis.PointerEvent) => {
		stop();
		onUp(event);
	};
	const cancel = () => {
		stop();
		onUp(null);
	};
	function stop() {
		window.removeEventListener("pointermove", onMove);
		window.removeEventListener("pointerup", up);
		window.removeEventListener("pointercancel", cancel);
	}
	window.addEventListener("pointermove", onMove);
	window.addEventListener("pointerup", up);
	window.addEventListener("pointercancel", cancel);
	return stop;
}

/**
 * One task as a bar. Drag it to move both dates, an edge to change one (never past the other), or
 * the dot after it onto another bar to say it blocks that one. With the focus: arrows move a day,
 * Shift moves the end and Alt the start; each change is said and saved once the keys stop. While
 * a drag or the keys are at work the bar shows only what the person does: a change by someone else
 * arriving meanwhile does not move it, and the drop (sent with both dates) wins.
 */
export const TimelineBar = memo(function TimelineBar({
	task,
	span,
	win,
	dayPx,
	canEdit,
	epic = false,
	helpId,
	rangeOf,
	onSave,
	onOpen,
	onLink,
	onLinking,
}: BarProps) {
	const t = useT();
	const [drag, setDrag] = useState<Span | null>(null);
	const [draft, setDraft] = useState<Span | null>(null);
	const latest = useRef({ task, span, onSave });
	latest.current = { task, span, onSave };
	const draftRef = useRef<Span | null>(null);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const stopDrag = useRef<(() => void) | null>(null);
	const drops = useDropClick();

	const commit = () => {
		if (timer.current) clearTimeout(timer.current);
		timer.current = null;
		const next = draftRef.current;
		draftRef.current = null;
		const now = latest.current;
		if (next && !sameSpan(next, now.span)) now.onSave(now.task, next);
		setDraft(null);
	};
	const commitRef = useRef(commit);
	commitRef.current = commit;
	// Keys pressed just before the bar leaves the screen are still saved; a drag in the air is dropped.
	useEffect(
		() => () => {
			stopDrag.current?.();
			if (draftRef.current) commitRef.current();
		},
		[],
	);

	const shown = drag ?? draft ?? span;
	const box = barBox(win, shown, dayPx);
	const total = win.days * dayPx;
	const left =
		box.edge === "before"
			? 0
			: box.edge === "after"
				? total - MIN_BAR_PX
				: box.left;
	const width = box.edge === null ? box.width : MIN_BAR_PX;

	function onPointerDown(event: PointerEvent<HTMLButtonElement>) {
		if (!canEdit || event.button !== 0) return;
		const edge = (event.target as HTMLElement)
			.closest<HTMLElement>("[data-edge]")
			?.getAttribute("data-edge");
		const mode: Mode = edge === "start" || edge === "end" ? edge : "move";
		const origin = draftRef.current ?? latest.current.span;
		const x0 = event.clientX;
		let current = origin;
		let active = false;
		stopDrag.current?.();
		stopDrag.current = follow(
			(move) => {
				const dx = move.clientX - x0;
				if (!active && Math.abs(dx) < DRAG_FROM_PX) return;
				active = true;
				const days = Math.round(dx / dayPx);
				current =
					mode === "move"
						? shiftSpan(origin, days)
						: resizeSpan(origin, mode, days);
				setDrag((prev) => (prev && sameSpan(prev, current) ? prev : current));
			},
			(up) => {
				stopDrag.current = null;
				if (!active) return;
				drops.dropped(latest.current.task.id);
				if (up && !sameSpan(current, latest.current.span))
					latest.current.onSave(latest.current.task, current);
				setDrag(null);
			},
		);
	}

	function onLinkDown(event: PointerEvent<HTMLSpanElement>) {
		if (event.button !== 0) return;
		event.preventDefault();
		onLinking(true);
		follow(
			() => {},
			(up) => {
				onLinking(false);
				if (!up || typeof document.elementFromPoint !== "function") return;
				const target = document
					.elementFromPoint(up.clientX, up.clientY)
					?.closest("[data-bar]")
					?.getAttribute("data-bar");
				if (target && target !== task.id) onLink(task.id, target);
			},
		);
	}

	function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
		if (!canEdit || (event.key !== "ArrowLeft" && event.key !== "ArrowRight"))
			return;
		event.preventDefault();
		const step = event.key === "ArrowRight" ? 1 : -1;
		const base = draftRef.current ?? span;
		const next = event.shiftKey
			? resizeSpan(base, "end", step)
			: event.altKey
				? resizeSpan(base, "start", step)
				: shiftSpan(base, step);
		draftRef.current = next;
		setDraft(next);
		announce(t("timeline.changed", { ref: task.ref, range: rangeOf(next) }));
		if (timer.current) clearTimeout(timer.current);
		timer.current = setTimeout(() => commitRef.current(), KEY_SAVE_MS);
	}

	const arrowBefore = box.clippedStart;
	const arrowAfter = box.clippedEnd;
	return (
		<>
			<button
				type="button"
				className={styles.bar}
				data-bar={task.id}
				data-kind={epic ? "epic" : "task"}
				data-dragging={drag ? "true" : undefined}
				data-clipped-start={String(box.clippedStart)}
				data-clipped-end={String(box.clippedEnd)}
				data-edit={canEdit ? "true" : undefined}
				style={{ left: `${left}px`, width: `${width}px` }}
				aria-label={t("timeline.bar", {
					ref: task.ref,
					title: task.title,
					range: rangeOf(shown),
				})}
				aria-describedby={helpId}
				onPointerDown={onPointerDown}
				onKeyDown={onKeyDown}
				onBlur={() => {
					if (draftRef.current) commit();
				}}
				onClick={(event) => {
					if (drops.swallow(task.id)) return;
					onOpen(task.ref, event.currentTarget);
				}}
			>
				{arrowBefore ? (
					<span className={styles.arrow} data-arrow="before" aria-hidden="true">
						‹
					</span>
				) : null}
				<span className={styles.barText} aria-hidden="true">
					{task.title}
				</span>
				{arrowAfter ? (
					<span
						className={`${styles.arrow} ${styles.arrowEnd}`}
						data-arrow="after"
						aria-hidden="true"
					>
						›
					</span>
				) : null}
				{canEdit && box.edge === null ? (
					<>
						<span
							className={styles.edge}
							data-edge="start"
							style={{ width: `${edgePx(width)}px` }}
							aria-hidden="true"
						/>
						<span
							className={`${styles.edge} ${styles.edgeEnd}`}
							data-edge="end"
							style={{ width: `${edgePx(width)}px` }}
							aria-hidden="true"
						/>
					</>
				) : null}
			</button>
			{canEdit && box.edge === null ? (
				<span
					className={styles.connect}
					data-connect={task.id}
					style={{ left: `${left + width}px` }}
					aria-hidden="true"
					onPointerDown={onLinkDown}
				/>
			) : null}
		</>
	);
});
