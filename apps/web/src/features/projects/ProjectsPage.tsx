import type { ProjectDTO } from "@cactusdeck/pulso-shared";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useProjects, useSetProjectArchived } from "../../api/projects";
import { publicLinkQuery } from "../../api/publicLinks";
import { useT } from "../../i18n";
import { Button, colorVars, Menu, useToast } from "../../ui";
import {
	ChevronDownIcon,
	MoreIcon,
	PlusIcon,
	PROJECT_ICON_COMPONENTS,
} from "../../ui/icons";
import { focusHeading } from "../common/focusHeading";
import { Skeleton } from "../common/Skeleton";
import { EmptyState, ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useFocusHeadingOnArrival } from "../common/useFocusHeadingOnArrival";
import { useTargetDialog } from "../common/useTargetDialog";
import { describeError } from "../common/validation";
import shell from "../shell/Shell.module.css";
import { useShell } from "../shell/ShellContext";
import { ProjectDialog } from "./ProjectDialog";
import styles from "./Projects.module.css";

/** The workspace home: active projects, a folded list of archived ones, and the way to start a new one. */
export default function ProjectsPage() {
	const t = useT();
	const toast = useToast();
	const { workspace, isAdmin, canCreateProjects, isGuest } = useShell();
	const ws = workspace?.id;
	const active = useProjects(ws);
	const archived = useProjects(ws, { archived: true });
	const setArchived = useSetProjectArchived(ws ?? "");
	const qc = useQueryClient();
	const navigate = useNavigate();
	const [creating, setCreating] = useState(false);
	const [showArchived, setShowArchived] = useState(false);
	const edit = useTargetDialog<ProjectDTO>();
	useDocumentTitle(t("shell.nav.home"), workspace?.name);
	useFocusHeadingOnArrival();
	if (!workspace) return null;

	async function toggleArchived(project: ProjectDTO, archive: boolean) {
		try {
			await setArchived.mutateAsync({ id: project.id, archived: archive });
			toast.show({
				title: t(archive ? "projects.archivedDone" : "projects.restored", {
					name: project.name,
				}),
				tone: "success",
			});
			// The control that did this is gone with the row: the heading takes focus.
			focusHeading();
		} catch (error) {
			toast.show({
				title: describeError(error).form || t("errors.generic"),
				tone: "error",
			});
			return;
		}
		if (!archive && isAdmin) await warnIfShared(project);
	}

	/**
	 * Archiving turns a public link off and restoring brings it back: after a restore, an admin
	 * (who may manage the link) hears that it works again, with the way to Compartir.
	 */
	async function warnIfShared(project: ProjectDTO) {
		if (!workspace) return;
		let live: boolean;
		try {
			const { link } = await qc.fetchQuery({
				...publicLinkQuery(project.id),
				staleTime: 0,
			});
			live = link !== null;
		} catch {
			// The project is restored all the same; only this reminder is lost.
			return;
		}
		if (!live) return;
		const share = `/w/${workspace.slug}/p/${project.key}/settings/share`;
		toast.show({
			title: t("projects.restoredShared", { name: project.name }),
			description: t("projects.restoredShared.help"),
			tone: "info",
			action: {
				label: t("projectSettings.share"),
				onSelect: () => navigate(share),
			},
		});
	}

	const createButton = (
		<Button variant="primary" onClick={() => setCreating(true)}>
			<PlusIcon />
			{t("projects.new")}
		</Button>
	);
	const projects = active.data;
	const archivedProjects = archived.data ?? [];

	return (
		<div className={shell.page}>
			<div className={styles.head}>
				<h1 className={shell.pageTitle} tabIndex={-1}>
					{workspace.name}
				</h1>
				{canCreateProjects && projects?.length ? createButton : null}
			</div>
			{active.isError ? (
				<div className={shell.emptyCard}>
					<ErrorState
						message={t("projects.loadError")}
						onRetry={() => active.refetch()}
					/>
				</div>
			) : projects === undefined ? (
				<div className={styles.list} aria-busy="true">
					{[0, 1, 2].map((n) => (
						<div key={n} className={styles.row}>
							<Skeleton width="50%" height={32} />
						</div>
					))}
				</div>
			) : projects.length === 0 ? (
				<div className={shell.emptyCard}>
					<EmptyState
						title={t("projects.empty.title")}
						description={t(
							canCreateProjects
								? "projects.empty.create"
								: isGuest
									? "projects.empty.guest"
									: "projects.empty.ask",
						)}
						action={
							canCreateProjects ? (
								<>
									{createButton}
									{isAdmin ? (
										<Link
											className={shell.textLink}
											to={`/w/${workspace.slug}/settings/invitations`}
										>
											{t("projects.empty.invite")}
										</Link>
									) : null}
								</>
							) : undefined
						}
					/>
				</div>
			) : (
				<ul className={styles.list} aria-label={t("projects.list")}>
					{projects.map((project) => {
						const Glyph = PROJECT_ICON_COMPONENTS[project.icon];
						return (
							<li key={project.id} className={styles.row}>
								<Link
									to={`/w/${workspace.slug}/p/${project.key}`}
									className={styles.rowLink}
								>
									<span
										className={styles.tile}
										style={colorVars(project.color)}
									>
										<Glyph size={16} />
									</span>
									<span className={styles.rowText}>
										<span className={styles.rowTitle}>
											<span className={styles.rowName}>{project.name}</span>
											<span className={styles.badgeKey}>{project.key}</span>
										</span>
										{project.description ? (
											<span className={styles.rowDescription}>
												{project.description}
											</span>
										) : null}
									</span>
								</Link>
								{canCreateProjects ? (
									<Menu
										align="end"
										trigger={
											<Button
												variant="ghost"
												size="sm"
												aria-label={t("projects.actionsOf", {
													name: project.name,
												})}
											>
												<MoreIcon />
											</Button>
										}
										items={[
											{
												id: "edit",
												label: t("projects.edit"),
												onSelect: edit.openFor(project),
											},
											{
												id: "archive",
												label: t("projects.archive"),
												onSelect: () => {
													void toggleArchived(project, true);
												},
											},
										]}
									/>
								) : null}
							</li>
						);
					})}
				</ul>
			)}
			{archived.isError ? (
				<div className={styles.archived} role="alert">
					<span>{t("projects.archivedLoadError")}</span>{" "}
					<Button size="sm" onClick={() => archived.refetch()}>
						{t("common.retry")}
					</Button>
				</div>
			) : null}
			{archivedProjects.length > 0 ? (
				<section className={styles.archived}>
					<button
						type="button"
						className={styles.archivedToggle}
						aria-expanded={showArchived}
						aria-controls="archived-projects"
						onClick={() => setShowArchived((v) => !v)}
					>
						<ChevronDownIcon size={14} />
						{t("projects.archived", { count: archivedProjects.length })}
					</button>
					{showArchived ? (
						<ul id="archived-projects" className={styles.list}>
							{archivedProjects.map((project) => {
								const Glyph = PROJECT_ICON_COMPONENTS[project.icon];
								return (
									<li key={project.id} className={styles.row} data-archived>
										<span className={styles.rowLink}>
											<span
												className={styles.tile}
												style={colorVars(project.color)}
											>
												<Glyph size={16} />
											</span>
											<span className={styles.rowText}>
												<span className={styles.rowTitle}>
													<span className={styles.rowName}>{project.name}</span>
													<span className={styles.badgeKey}>{project.key}</span>
												</span>
												{project.description ? (
													<span className={styles.rowDescription}>
														{project.description}
													</span>
												) : null}
											</span>
										</span>
										{canCreateProjects ? (
											<Button
												size="sm"
												aria-label={t("projects.restoreOf", {
													name: project.name,
												})}
												onClick={() => {
													void toggleArchived(project, false);
												}}
											>
												{t("projects.restore")}
											</Button>
										) : null}
									</li>
								);
							})}
						</ul>
					) : null}
				</section>
			) : null}
			<ProjectDialog open={creating} onOpenChange={setCreating} />
			<ProjectDialog {...edit.dialogProps} project={edit.item} />
		</div>
	);
}
