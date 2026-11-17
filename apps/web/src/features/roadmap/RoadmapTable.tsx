import type { RoadmapDTO } from "@cactusdeck/pulso-shared";
import { Link } from "react-router";
import { type Locale, useT } from "../../i18n";
import { ProjectBadge } from "../projects/ProjectBadge";
import { peekClick, usePeekOpener } from "../tasks/PeekProvider";
import styles from "./Roadmap.module.css";
import { longDay, yearOf } from "./roadmapModel";
import { ScrollBox } from "./ScrollBox";

/**
 * The same roadmap as a table: milestones first, then the epics of each project, with every date
 * and the progress written out. This is the way in for whoever cannot use the timeline, and it
 * holds what the timeline cannot draw (a milestone or an epic without dates).
 */
export function RoadmapTable({
	data,
	today,
	locale,
	slug,
}: {
	data: RoadmapDTO;
	today: string;
	locale: Locale;
	slug: string;
}) {
	const t = useT();
	const peek = usePeekOpener();
	const thisYear = yearOf(today);
	const day = (value: string | null) =>
		value === null ? t("roadmap.none") : longDay(value, locale, thisYear);
	return (
		<ScrollBox label={t("roadmap.view.table")}>
			<table className={styles.table} aria-label={t("roadmap.title")}>
				<thead>
					<tr>
						<th scope="col">{t("roadmap.table.name")}</th>
						<th scope="col">{t("roadmap.table.type")}</th>
						<th scope="col">{t("roadmap.table.project")}</th>
						<th scope="col">{t("roadmap.table.start")}</th>
						<th scope="col">{t("roadmap.table.end")}</th>
						<th scope="col">{t("roadmap.table.progress")}</th>
					</tr>
				</thead>
				<tbody>
					{data.milestones.map((m) => (
						<tr key={m.id}>
							<th scope="row">
								<Link to={`/w/${slug}/tasks?f=milestone:${m.id}`}>
									{m.name}
								</Link>
							</th>
							<td>{t("roadmap.type.milestone")}</td>
							<td>{t("roadmap.none")}</td>
							<td>{t("roadmap.none")}</td>
							<td>
								{m.targetDate === null
									? t("milestones.noTarget")
									: day(m.targetDate)}
							</td>
							<td>{t("roadmap.percent", { percent: m.progress.percent })}</td>
						</tr>
					))}
					{data.projects.flatMap(({ project, epics }) =>
						epics.map((epic) => (
							<tr key={epic.ref}>
								<th scope="row">
									<Link
										to={`/w/${slug}/t/${epic.ref}`}
										onClick={(event) => peekClick(event, peek, epic.ref)}
									>
										<span className={styles.ref}>{epic.ref}</span> {epic.title}
									</Link>
								</th>
								<td>{t("roadmap.type.epic")}</td>
								<td>
									<ProjectBadge project={project} />
								</td>
								<td>{day(epic.startDate)}</td>
								<td>{day(epic.dueDate)}</td>
								<td>
									{t("roadmap.percent", { percent: epic.progress.percent })}
								</td>
							</tr>
						)),
					)}
				</tbody>
			</table>
		</ScrollBox>
	);
}
