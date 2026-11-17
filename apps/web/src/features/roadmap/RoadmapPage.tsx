import { useState } from "react";
import { Link } from "react-router";
import { useRoadmap } from "../../api/roadmap";
import { todayISO } from "../../api/today";
import { useLocale, useT } from "../../i18n";
import {
	type RoadmapView,
	readRoadmapView,
	readRoadmapZoom,
	writeRoadmapView,
	writeRoadmapZoom,
} from "../../storage/roadmapPrefs";
import { Button } from "../../ui";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useFocusHeadingOnArrival } from "../common/useFocusHeadingOnArrival";
import NotFound from "../shell/NotFound";
import shell from "../shell/Shell.module.css";
import { useShell } from "../shell/ShellContext";
import { PeekProvider, peekClick, usePeekOpener } from "../tasks/PeekProvider";
import styles from "./Roadmap.module.css";
import { RoadmapTable } from "./RoadmapTable";
import { RoadmapTimeline } from "./RoadmapTimeline";
import { hasBar, windowOf, ZOOMS, type Zoom } from "./roadmapModel";
import { ButtonGroup } from "./ScrollBox";

/**
 * `/w/:ws/roadmap`: the workspace's epics (bars from start to due date, with their progress) and
 * milestones (diamonds on their target date), by project, read-only. A month or quarter scale and
 * a table that says the same; both choices are remembered by the browser.
 */
export default function RoadmapPage() {
	const { workspace } = useShell();
	if (!workspace) return <NotFound />;
	return (
		<PeekProvider>
			<Roadmap workspaceId={workspace.id} slug={workspace.slug} />
		</PeekProvider>
	);
}

function Roadmap({ workspaceId, slug }: { workspaceId: string; slug: string }) {
	const t = useT();
	const { locale } = useLocale();
	const { workspace, isGuest } = useShell();
	const roadmap = useRoadmap(workspaceId);
	const [view, setView] = useState<RoadmapView>(readRoadmapView);
	const [zoom, setZoom] = useState<Zoom>(readRoadmapZoom);
	const [offset, setOffset] = useState(0);
	useDocumentTitle(t("roadmap.title"), workspace?.name);
	useFocusHeadingOnArrival();
	const today = todayISO();

	const chooseView = (next: RoadmapView) => {
		setView(next);
		writeRoadmapView(next);
	};
	const chooseZoom = (next: Zoom) => {
		setZoom(next);
		setOffset(0);
		writeRoadmapZoom(next);
	};

	const data = roadmap.data;
	const undated = (data?.projects ?? []).flatMap(({ project, epics }) =>
		epics.filter((e) => !hasBar(e)).map((epic) => ({ project, epic })),
	);

	let body: React.ReactNode;
	if (roadmap.isError) {
		body = (
			<ErrorState
				message={t("roadmap.loadError")}
				onRetry={() => roadmap.refetch()}
			/>
		);
	} else if (!data) {
		body = <Skeleton width="60%" height={20} />;
	} else if (data.projects.length === 0 && data.milestones.length === 0) {
		body = (
			<p className={styles.meta}>
				{t(isGuest ? "roadmap.empty.guest" : "roadmap.empty")}
			</p>
		);
	} else if (view === "table") {
		body = (
			<RoadmapTable data={data} today={today} locale={locale} slug={slug} />
		);
	} else {
		body = (
			<>
				<RoadmapTimeline
					data={data}
					win={windowOf(zoom, today, offset)}
					today={today}
					locale={locale}
					slug={slug}
				/>
				{undated.length > 0 ? (
					<section className={styles.undated}>
						<h2 className={styles.sectionTitle}>{t("roadmap.noDates")}</h2>
						<p className={styles.meta}>{t("roadmap.noDates.help")}</p>
						<ul className={styles.undatedList}>
							{undated.map(({ project, epic }) => (
								<UndatedEpic
									key={epic.ref}
									slug={slug}
									projectName={project.name}
									epic={epic}
								/>
							))}
						</ul>
					</section>
				) : null}
			</>
		);
	}

	return (
		<div className={shell.page}>
			<h1 className={shell.pageTitle} tabIndex={-1}>
				{t("roadmap.title")}
			</h1>
			<p className={styles.meta}>
				{t(isGuest ? "roadmap.help.guest" : "roadmap.help")}
			</p>
			<div className={styles.toolbar}>
				<ButtonGroup label={t("roadmap.view")}>
					{(["timeline", "table"] as const).map((v) => (
						<Button
							key={v}
							size="sm"
							variant={view === v ? "primary" : "secondary"}
							aria-pressed={view === v}
							onClick={() => chooseView(v)}
						>
							{t(
								v === "timeline"
									? "roadmap.view.timeline"
									: "roadmap.view.table",
							)}
						</Button>
					))}
				</ButtonGroup>
				{view === "timeline" ? (
					<>
						<ButtonGroup label={t("roadmap.zoom")}>
							{ZOOMS.map((z) => (
								<Button
									key={z}
									size="sm"
									variant={zoom === z ? "primary" : "secondary"}
									aria-pressed={zoom === z}
									onClick={() => chooseZoom(z)}
								>
									{t(
										z === "month"
											? "roadmap.zoom.month"
											: "roadmap.zoom.quarter",
									)}
								</Button>
							))}
						</ButtonGroup>
						<ButtonGroup label={t("roadmap.move")}>
							<Button size="sm" onClick={() => setOffset((o) => o - 1)}>
								{t("roadmap.move.prev")}
							</Button>
							<Button size="sm" onClick={() => setOffset(0)}>
								{t("roadmap.move.today")}
							</Button>
							<Button size="sm" onClick={() => setOffset((o) => o + 1)}>
								{t("roadmap.move.next")}
							</Button>
						</ButtonGroup>
					</>
				) : null}
			</div>
			{body}
		</div>
	);
}

function UndatedEpic({
	slug,
	projectName,
	epic,
}: {
	slug: string;
	projectName: string;
	epic: { ref: string; title: string; progress: { percent: number } };
}) {
	const t = useT();
	const peek = usePeekOpener();
	return (
		<li className={styles.undatedItem}>
			<Link
				to={`/w/${slug}/t/${epic.ref}`}
				onClick={(event) => peekClick(event, peek, epic.ref)}
			>
				<span className={styles.ref}>{epic.ref}</span> {epic.title}
			</Link>
			<span className={styles.meta}>{projectName}</span>
			<span className={styles.meta}>
				{t("roadmap.percent", { percent: epic.progress.percent })}
			</span>
		</li>
	);
}
