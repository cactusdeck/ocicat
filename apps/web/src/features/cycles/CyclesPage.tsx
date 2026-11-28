import type { CycleDTO } from "@cactusdeck/pulso-shared";
import { Link } from "react-router";
import { useCycle, useCycles } from "../../api/cycles";
import { todayISO } from "../../api/today";
import { useLocale, useT } from "../../i18n";
import { Button } from "../../ui";
import { PlusIcon } from "../../ui/icons";
import { Notice } from "../common/Notice";
import { SectionHeader } from "../common/SectionHeader";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useCurrentProject } from "../projects/ProjectContext";
import { useProjectRights } from "../projects/useProjectRights";
import { useShell } from "../shell/ShellContext";
import { CycleDialogs, triggerOf, useCycleDialogs } from "./CycleDialogs";
import { CycleProgress } from "./CycleProgress";
import styles from "./Cycles.module.css";
import { cycleDates, cycleLabel, timing } from "./cycleModel";

/** The "Ciclos" tab: the active cycle with its progress on top, then what waits to close, the next ones and the closed ones. */
export default function CyclesPage() {
	const t = useT();
	const project = useCurrentProject();
	const { workspace } = useShell();
	const rights = useProjectRights(project);
	const cycles = useCycles(project.id);
	const controls = useCycleDialogs();
	useDocumentTitle(`${t("cycles.title")} · ${project.name}`, workspace?.name);
	if (!workspace) return null;
	const list = cycles.data ?? [];
	const canWrite = rights.write && project.archivedAt === null;
	const by = (...states: CycleDTO["state"][]) =>
		list.filter((c) => states.includes(c.state));
	const sections: { id: string; title: string; cycles: CycleDTO[] }[] = [
		{ id: "active", title: t("cycles.section.active"), cycles: by("active") },
		{ id: "ended", title: t("cycles.section.ended"), cycles: by("ended") },
		{
			id: "upcoming",
			title: t("cycles.section.upcoming"),
			cycles: by("upcoming"),
		},
		// The newest closed cycle first.
		{
			id: "closed",
			title: t("cycles.section.closed"),
			cycles: by("closed").reverse(),
		},
	];

	let body: React.ReactNode;
	if (cycles.isError) {
		body = (
			<ErrorState
				message={t("cycles.loadError")}
				onRetry={() => cycles.refetch()}
			/>
		);
	} else if (!cycles.data) {
		body = <Skeleton width="60%" height={20} />;
	} else if (list.length === 0 && project.cyclesEnabled) {
		body = <p className={styles.meta}>{t("cycles.empty")}</p>;
	} else {
		body = sections.map((section) =>
			section.cycles.length === 0 ? null : (
				<section key={section.id} className={styles.section}>
					<h3 className={styles.sectionTitle}>{section.title}</h3>
					<ul className={styles.list}>
						{section.cycles.map((cycle) => (
							<CycleItem
								key={cycle.id}
								cycle={cycle}
								projectId={project.id}
								base={`/w/${workspace.slug}/p/${project.key}`}
								canWrite={canWrite}
								controls={controls}
							/>
						))}
					</ul>
				</section>
			),
		);
	}

	return (
		<div className={styles.page}>
			<SectionHeader
				title={t("cycles.title")}
				actions={
					canWrite && project.cyclesEnabled ? (
						<Button
							variant="primary"
							onClick={(e) => controls.edit.openFor(null)(triggerOf(e))}
						>
							<PlusIcon />
							{t("cycles.new")}
						</Button>
					) : null
				}
			/>
			{project.cyclesEnabled ? null : (
				<div className={styles.off}>
					<Notice>{t("cycles.off")}</Notice>
					{/* Turning cycles on changes the project: `project.manage`. */}
					{rights.manage ? (
						<Link
							to={`/w/${workspace.slug}/p/${project.key}/settings/cycles`}
							className={styles.back}
						>
							{t("cycles.off.enable")}
						</Link>
					) : null}
				</div>
			)}
			{body}
			<CycleDialogs project={project} cycles={list} controls={controls} />
		</div>
	);
}

function CycleItem({
	cycle,
	projectId,
	base,
	canWrite,
	controls,
}: {
	cycle: CycleDTO;
	projectId: string;
	base: string;
	canWrite: boolean;
	controls: ReturnType<typeof useCycleDialogs>;
}) {
	const t = useT();
	const { locale } = useLocale();
	const name = cycleLabel(cycle, t);
	const open = cycle.state !== "closed";
	const running = cycle.state === "active" || cycle.state === "ended";
	const note = timing(cycle, todayISO(), t, locale);
	return (
		<li
			aria-label={name}
			className={`${styles.item} ${cycle.state === "active" ? styles.active : ""}`}
		>
			<div className={styles.row}>
				<Link to={`${base}/cycles/${cycle.number}`} className={styles.name}>
					{name}
				</Link>
				<span className={styles.meta}>{cycleDates(cycle, t, locale)}</span>
				{note ? <span className={styles.meta}>{note}</span> : null}
				<span className={styles.grow} />
				{open && canWrite ? (
					<span className={styles.actions}>
						<Button
							size="sm"
							variant="ghost"
							aria-label={t("cycles.editOf", { name })}
							onClick={(e) => controls.edit.openFor(cycle)(triggerOf(e))}
						>
							{t("cycles.edit")}
						</Button>
						<Button
							size="sm"
							variant="ghost"
							aria-label={t("cycles.closeOf", { name })}
							onClick={(e) => controls.close.openFor(cycle)(triggerOf(e))}
						>
							{t("common.close")}
						</Button>
						<Button
							size="sm"
							variant="ghost"
							aria-label={t("cycles.deleteOf", { name })}
							onClick={(e) => controls.remove.openFor(cycle)(triggerOf(e))}
						>
							{t("cycles.delete")}
						</Button>
					</span>
				) : null}
			</div>
			{running ? (
				<CycleItemProgress projectId={projectId} cycle={cycle} name={name} />
			) : null}
			{cycle.summary ? <CycleSummaryLine summary={cycle.summary} /> : null}
		</li>
	);
}

/** The progress of one cycle: asked for only by the cycles that are running. */
function CycleItemProgress({
	projectId,
	cycle,
	name,
}: {
	projectId: string;
	cycle: CycleDTO;
	name: string;
}) {
	const detail = useCycle(projectId, cycle.id);
	return detail.data ? (
		<CycleProgress progress={detail.data.progress} name={name} />
	) : null;
}

export function CycleSummaryLine({
	summary,
}: {
	summary: NonNullable<CycleDTO["summary"]>;
}) {
	const t = useT();
	return (
		<p className={styles.summary}>
			{t("cycles.summary", {
				done: summary.done,
				canceled: summary.canceled,
				carried: summary.carried,
				pointsDone: summary.points.done,
				pointsTotal: summary.points.total,
			})}
		</p>
	);
}
