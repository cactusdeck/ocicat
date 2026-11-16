import {
	PROGRESS_CATEGORIES,
	type ProgressDTO,
} from "@cactusdeck/pulso-shared";
import { useT } from "../../i18n";
import styles from "./Cycles.module.css";

const sum = (tally: ProgressDTO["tasks"]) =>
	tally.unstarted + tally.started + tally.done;

/**
 * How far a cycle (or any set of tasks) is: a bar with one segment per status category, the line
 * "7 de 12 tareas · 18 de 30 puntos · 58 %" (canceled work does not count against it), and a list
 * with the number of tasks of each category for whoever cannot see the colors.
 */
export function CycleProgress({
	progress,
	name,
}: {
	progress: ProgressDTO;
	/** The cycle it belongs to: names the bar for screen readers. */
	name: string;
}) {
	const t = useT();
	const all = PROGRESS_CATEGORIES.reduce(
		(total, c) => total + progress.tasks[c],
		0,
	);
	return (
		<div className={styles.progress}>
			<div
				role="img"
				aria-label={t("cycles.progress.bar", { name })}
				className={styles.bar}
			>
				{PROGRESS_CATEGORIES.map((category) =>
					progress.tasks[category] === 0 ? null : (
						<span
							key={category}
							className={`${styles.segment} ${styles[category]}`}
							style={{ width: `${(100 * progress.tasks[category]) / all}%` }}
						/>
					),
				)}
			</div>
			<p className={styles.progressText}>
				{t("cycles.progress", {
					done: progress.tasks.done,
					total: sum(progress.tasks),
					pointsDone: progress.points.done,
					pointsTotal: sum(progress.points),
					percent: progress.percent,
				})}
			</p>
			<ul aria-label={t("cycles.progress.legend")} className={styles.legend}>
				{PROGRESS_CATEGORIES.map((category) => (
					<li key={category}>
						<span
							className={`${styles.dot} ${styles[category]}`}
							aria-hidden="true"
						/>
						{t("cycles.progress.category", {
							name: t(`statuses.category.${category}`),
							count: progress.tasks[category],
						})}
					</li>
				))}
			</ul>
		</div>
	);
}
