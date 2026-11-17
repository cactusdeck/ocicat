import { addDays } from "@cactusdeck/pulso-shared";
import { memo } from "react";
import { useT } from "../../i18n";
import type { RoadmapWindow } from "../roadmap/roadmapModel";
import styles from "./Timeline.module.css";
import { isBroken, type Span, xOfDay } from "./timelineModel";

/** A "blocks" relation between two tasks of the project, with where its ends are drawn. */
export interface Link {
	id: string;
	fromRef: string;
	toRef: string;
	/** Row and dates of each end; null when that end has no bar (no dates, or filtered out). */
	from: { index: number; span: Span } | null;
	to: { index: number; span: Span } | null;
}

/** How far an arrow leaves the end of its blocker before it turns (px). */
const ELBOW = 8;

const brokenOf = (link: Link) =>
	link.from !== null &&
	link.to !== null &&
	isBroken(link.from.span, link.to.span);

/**
 * The arrows from the end of each blocker to the start of what it blocks, over the lanes (red,
 * by the danger token, when the blocked task starts before its blocker ends). Only the arrows that
 * touch the rows on screen are drawn; screen readers get every dependency as a sentence instead.
 */
export const DependencyLayer = memo(function DependencyLayer({
	links,
	win,
	dayPx,
	rows,
	rowPx,
	range,
}: {
	links: readonly Link[];
	win: RoadmapWindow;
	dayPx: number;
	rows: number;
	/** How tall each row is (the density's). */
	rowPx: number;
	range: { start: number; end: number };
}) {
	const width = win.days * dayPx;
	const height = rows * rowPx;
	const drawn = links.filter(
		(l): l is Link & { from: object; to: object } =>
			l.from !== null &&
			l.to !== null &&
			Math.min(l.from.index, l.to.index) < range.end &&
			Math.max(l.from.index, l.to.index) >= range.start,
	);
	return (
		<svg
			className={styles.links}
			width={width}
			height={height}
			viewBox={`0 0 ${width} ${height}`}
			aria-hidden="true"
		>
			<defs>
				<marker
					id="timeline-arrow"
					viewBox="0 0 8 8"
					refX="7"
					refY="4"
					markerWidth="7"
					markerHeight="7"
					orient="auto"
				>
					<path d="M0,0 L8,4 L0,8 z" className={styles.tip} />
				</marker>
				<marker
					id="timeline-arrow-broken"
					viewBox="0 0 8 8"
					refX="7"
					refY="4"
					markerWidth="7"
					markerHeight="7"
					orient="auto"
				>
					<path
						d="M0,0 L8,4 L0,8 z"
						className={`${styles.tip} ${styles.tipBroken}`}
					/>
				</marker>
			</defs>
			{drawn.map((link) => {
				const broken = brokenOf(link);
				const x1 = xOfDay(win, addDays(link.from.span.end, 1), dayPx);
				const y1 = link.from.index * rowPx + rowPx / 2;
				const x2 = xOfDay(win, link.to.span.start, dayPx);
				const y2 = link.to.index * rowPx + rowPx / 2;
				return (
					<path
						key={link.id}
						data-dependency={link.id}
						data-broken={String(broken)}
						className={broken ? `${styles.link} ${styles.broken}` : styles.link}
						d={`M${x1},${y1} h${ELBOW} V${y2} H${x2}`}
						markerEnd={`url(#${broken ? "timeline-arrow-broken" : "timeline-arrow"})`}
					/>
				);
			})}
		</svg>
	);
});

/** Every dependency of the project said in words, for screen readers ("PUL-3 bloquea a PUL-7; incumplida"). */
export const DependencyList = memo(function DependencyList({
	links,
}: {
	links: readonly Link[];
}) {
	const t = useT();
	if (links.length === 0) return null;
	return (
		<ul className={styles.srOnly} aria-label={t("timeline.dependencies")}>
			{links.map((link) => (
				<li key={link.id}>
					{t(
						brokenOf(link)
							? "timeline.dependency.broken"
							: "timeline.dependency.kept",
						{
							from: link.fromRef,
							to: link.toRef,
						},
					)}
				</li>
			))}
		</ul>
	);
});
