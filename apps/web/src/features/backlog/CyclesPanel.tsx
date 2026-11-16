import type { CycleDTO } from "@cactusdeck/pulso-shared";
import { useDroppable } from "@dnd-kit/core";
import { Link } from "react-router";
import { useCycle } from "../../api/cycles";
import { useLocale, useT } from "../../i18n";
import { cycleDates, cycleLabel } from "../cycles/cycleModel";
import styles from "./Backlog.module.css";
import { cycleDropId } from "./BacklogDnd";

const sum = (tally: { unstarted: number; started: number; done: number }) =>
	tally.unstarted + tally.started + tally.done;

function Destination({
	projectId,
	cycle,
	enabled,
}: {
	projectId: string;
	cycle: CycleDTO;
	enabled: boolean;
}) {
	const t = useT();
	const { locale } = useLocale();
	const detail = useCycle(projectId, cycle.id);
	const { setNodeRef, isOver } = useDroppable({
		id: cycleDropId(cycle.id),
		data: { type: "cycle", cycleId: cycle.id },
		disabled: !enabled,
	});
	const name = cycleLabel(cycle, t);
	const tasks = detail.data ? sum(detail.data.progress.tasks) : null;
	const points = detail.data ? sum(detail.data.progress.points) : null;
	return (
		<li
			ref={setNodeRef}
			aria-label={name}
			data-cycle-id={cycle.id}
			data-drop-target={isOver || undefined}
			className={styles.destination}
		>
			<span className={styles.destinationName}>{name}</span>
			{cycle.state === "active" ? (
				<span className={styles.badge}>{t("backlog.cycle.active")}</span>
			) : null}
			<span className={styles.meta}>{cycleDates(cycle, t, locale)}</span>
			{tasks !== null && points !== null ? (
				<span className={styles.meta}>
					{[
						tasks === 1
							? t("backlog.cycle.task")
							: t("backlog.cycle.tasks", { count: tasks }),
						points === 1
							? t("backlog.cycle.point")
							: t("backlog.cycle.points", { count: points }),
					].join(" · ")}
				</span>
			) : null}
		</li>
	);
}

/** The cycles a task can be sent to: the active one and the next ones, each a place to drop. */
export function CyclesPanel({
	projectId,
	cycles,
	canMove,
	cyclesLink,
}: {
	projectId: string;
	cycles: readonly CycleDTO[];
	canMove: boolean;
	/** Where the cycles are managed, for whoever may. */
	cyclesLink: string | null;
}) {
	const t = useT();
	return (
		<aside aria-label={t("backlog.cycles.label")} className={styles.panel}>
			<h3 className={styles.panelTitle}>{t("backlog.cycles.title")}</h3>
			{cycles.length === 0 ? (
				<p className={styles.meta}>
					{t("backlog.cycles.none")}{" "}
					{cyclesLink ? (
						<Link to={cyclesLink}>{t("backlog.cycles.manage")}</Link>
					) : null}
				</p>
			) : (
				<ul className={styles.destinations}>
					{cycles.map((cycle) => (
						<Destination
							key={cycle.id}
							projectId={projectId}
							cycle={cycle}
							enabled={canMove}
						/>
					))}
				</ul>
			)}
		</aside>
	);
}
