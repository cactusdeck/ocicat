import type { MilestoneDTO, RoadmapDTO } from "@cactusdeck/pulso-shared";
import { useState } from "react";
import { Link } from "react-router";
import { type Locale, useT } from "../../i18n";
import { colorVars } from "../../ui";
import { ChevronDownIcon } from "../../ui/icons";
import { ProjectBadge } from "../projects/ProjectBadge";
import { peekClick, usePeekOpener } from "../tasks/PeekProvider";
import styles from "./Roadmap.module.css";
import {
	columnGrid,
	hasBar,
	longDay,
	monthLabel,
	placeDay,
	placeSpan,
	type RoadmapWindow,
	rangeText,
	yearOf,
} from "./roadmapModel";
import { ScrollBox } from "./ScrollBox";

/** Drawn on a bar that goes on past the window, and on a diamond pinned to an edge. */
const ARROW_BEFORE = "‹";
const ARROW_AFTER = "›";

/** Milestones whose diamonds sit closer than this (percent of the window) go on separate tracks. */
const TRACK_GAP = 14;

type Group = RoadmapDTO["projects"][number];
type Epic = Group["epics"][number];

export interface TimelineProps {
	data: RoadmapDTO;
	win: RoadmapWindow;
	today: string;
	locale: Locale;
	slug: string;
}

/** A 1px line at each column start (percent of the lane), as one background: the lanes' month lines. */
function lineBackground(lines: readonly number[]): string {
	const stops = lines.map((at, i) => {
		const next = lines[i + 1] ?? 100;
		return `var(--border) ${at}% calc(${at}% + 1px), transparent calc(${at}% + 1px) ${next}%`;
	});
	return `linear-gradient(to right, ${stops.join(", ")})`;
}

/** The track (row) each dated milestone takes so that nearby diamonds do not cover each other. */
function tracks(placed: { left: number }[]): number[] {
	const lastOnTrack: number[] = [];
	return placed.map((p) => {
		let track = lastOnTrack.findIndex((last) => p.left - last >= TRACK_GAP);
		if (track === -1) track = lastOnTrack.length;
		lastOnTrack[track] = p.left;
		return track;
	});
}

/**
 * Epics as bars and milestones as diamonds on CSS-grid lanes, grouped by project. Everything is a link
 * (a bar or a diamond is the way in with the keyboard too); the box scrolls sideways by itself, so
 * the page never does.
 */
export function RoadmapTimeline({
	data,
	win,
	today,
	locale,
	slug,
}: TimelineProps) {
	const t = useT();
	const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
	const now = placeDay(win, today);
	const columns = columnGrid(win);
	const grid = {
		tracks: columns.tracks,
		background: lineBackground(columns.lines),
	};
	const dated = data.milestones.filter(
		(m): m is MilestoneDTO & { targetDate: string } => m.targetDate !== null,
	);
	const places = dated.map((m) => placeDay(win, m.targetDate));
	const track = tracks(places);
	const thisYear = yearOf(today);

	const toggle = (id: string) =>
		setFolded((prev) => {
			const next = new Set(prev);
			if (!next.delete(id)) next.add(id);
			return next;
		});

	return (
		<ScrollBox label={t("roadmap.view.timeline")}>
			<div
				className={styles.canvas}
				data-zoom={win.zoom}
				data-today={now.edge === null ? "in" : "out"}
				style={
					{
						"--cols": win.columns.length,
						"--tracks": grid.tracks,
						"--lines": grid.background,
						"--today": `${now.left}%`,
					} as React.CSSProperties
				}
			>
				<div className={styles.row}>
					<span className={styles.rowLabel} />
					<ol
						className={styles.scale}
						aria-label={t(
							win.zoom === "month"
								? "roadmap.scale.month"
								: "roadmap.scale.quarter",
						)}
					>
						{win.columns.map((c) => (
							<li key={c.start} className={styles.scaleCell}>
								{win.zoom === "month"
									? monthLabel(c.start, locale)
									: t("roadmap.quarter", { quarter: c.quarter, year: c.year })}
							</li>
						))}
					</ol>
				</div>

				{dated.length > 0 ? (
					<div className={styles.row}>
						<span className={styles.rowLabel}>
							<strong>{t("roadmap.milestones")}</strong>
						</span>
						<div
							className={styles.lane}
							style={{ height: `${(Math.max(...track) + 1) * 1.75}rem` }}
						>
							{dated.map((m, i) => (
								<MilestoneMark
									key={m.id}
									milestone={m}
									left={places[i]?.left ?? 0}
									edge={places[i]?.edge ?? null}
									track={track[i] ?? 0}
									slug={slug}
									locale={locale}
									thisYear={thisYear}
								/>
							))}
						</div>
					</div>
				) : null}

				<ul className={styles.projects}>
					{data.projects.map(({ project, epics }) => {
						const open = !folded.has(project.id);
						const bars = epics.filter(hasBar);
						return (
							<li key={project.id} className={styles.project}>
								<h2 className={styles.projectHead}>
									<button
										type="button"
										className={styles.fold}
										aria-expanded={open}
										onClick={() => toggle(project.id)}
									>
										<span className={styles.chevron} data-open={open}>
											<ChevronDownIcon size={14} />
										</span>
										<ProjectBadge project={project} />
									</button>
								</h2>
								{open ? (
									<ul className={styles.epics}>
										{bars.map((epic) => (
											<li key={epic.ref} className={styles.row}>
												<span className={styles.rowLabel} aria-hidden="true">
													<span className={styles.ref}>{epic.ref}</span>
													{epic.title}
												</span>
												<div className={styles.lane}>
													<EpicBar
														epic={epic}
														project={project}
														win={win}
														slug={slug}
														locale={locale}
														thisYear={thisYear}
													/>
												</div>
											</li>
										))}
									</ul>
								) : null}
							</li>
						);
					})}
				</ul>
			</div>
		</ScrollBox>
	);
}

function EpicBar({
	epic,
	project,
	win,
	slug,
	locale,
	thisYear,
}: {
	epic: Epic;
	project: Group["project"];
	win: RoadmapWindow;
	slug: string;
	locale: Locale;
	thisYear: number;
}) {
	const t = useT();
	const peek = usePeekOpener();
	const { startDate, dueDate } = epic;
	if (startDate === null || dueDate === null) return null;
	const place = placeSpan(win, startDate, dueDate);
	const text = rangeText(startDate, dueDate, locale, thisYear);
	const range =
		text.kind === "sameMonth"
			? t("roadmap.range.sameMonth", text)
			: t("roadmap.range", text);
	const percent = epic.progress.percent;
	return (
		<Link
			to={`/w/${slug}/t/${epic.ref}`}
			className={styles.bar}
			style={{
				...colorVars(project.color),
				left: `${place.left}%`,
				width: `${place.width}%`,
			}}
			aria-label={t("roadmap.epicName", {
				ref: epic.ref,
				range,
				percent,
				title: epic.title,
			})}
			data-kind="epic"
			data-edge={place.edge ?? undefined}
			data-clipped-start={String(place.clippedStart)}
			data-clipped-end={String(place.clippedEnd)}
			onClick={(event) => peekClick(event, peek, epic.ref)}
		>
			<span
				className={styles.fill}
				style={{ width: `${percent}%` }}
				aria-hidden="true"
			/>
			{place.clippedStart ? (
				<span className={styles.arrow} aria-hidden="true">
					{ARROW_BEFORE}
				</span>
			) : null}
			<span className={styles.barText} aria-hidden="true">
				{epic.title}
			</span>
			{place.clippedEnd ? (
				<span
					className={`${styles.arrow} ${styles.arrowEnd}`}
					aria-hidden="true"
				>
					{ARROW_AFTER}
				</span>
			) : null}
		</Link>
	);
}

function MilestoneMark({
	milestone,
	left,
	edge,
	track,
	slug,
	locale,
	thisYear,
}: {
	milestone: MilestoneDTO & { targetDate: string };
	left: number;
	edge: "before" | "after" | null;
	track: number;
	slug: string;
	locale: Locale;
	thisYear: number;
}) {
	const t = useT();
	return (
		<Link
			to={`/w/${slug}/tasks?f=milestone:${milestone.id}`}
			className={styles.diamond}
			style={{ left: `${left}%`, top: `${track * 1.75}rem` }}
			aria-label={t("roadmap.milestoneName", {
				name: milestone.name,
				date: longDay(milestone.targetDate, locale, thisYear),
				percent: milestone.progress.percent,
			})}
			data-kind="milestone"
			data-edge={edge ?? undefined}
		>
			{edge === "before" ? (
				<span className={styles.arrow} aria-hidden="true">
					{ARROW_BEFORE}
				</span>
			) : null}
			<span className={styles.rhombus} aria-hidden="true" />
			<span className={styles.diamondText} aria-hidden="true">
				{milestone.name}
			</span>
			{edge === "after" ? (
				<span className={styles.arrow} aria-hidden="true">
					{ARROW_AFTER}
				</span>
			) : null}
		</Link>
	);
}
