import { useState } from "react";
import { useNavigate } from "react-router";
import {
	useProjects,
	useSetProjectArchived,
	useUpdateProject,
} from "../../../api/projects";
import { useT } from "../../../i18n";
import { Button, useToast } from "../../../ui";
import { ConfirmDialog } from "../../common/ConfirmDialog";
import { SectionHeader } from "../../common/SectionHeader";
import { useDocumentTitle } from "../../common/useDocumentTitle";
import { FOCUS_HEADING_STATE } from "../../common/useFocusHeadingOnArrival";
import { useTargetDialog } from "../../common/useTargetDialog";
import { describeError } from "../../common/validation";
import { useShell } from "../../shell/ShellContext";
import { useCurrentProject } from "../ProjectContext";
import { ProjectForm, type ProjectFormData } from "../ProjectForm";
import { BoardBackgroundSection } from "./BoardBackgroundSection";
import styles from "./ProjectSettings.module.css";

/** Name, key, colour, icon and description of the project, its board's background, and the way to archive it. */
export default function GeneralPage() {
	const t = useT();
	const toast = useToast();
	const navigate = useNavigate();
	const project = useCurrentProject();
	const { workspace } = useShell();
	const ws = workspace?.id ?? "";
	const update = useUpdateProject(ws);
	// The page leaves right after: the lists refresh behind it.
	const archive = useSetProjectArchived(ws, { awaitRefresh: false });
	const confirm = useTargetDialog<true>();
	const [error, setError] = useState<string | null>(null);
	const active = useProjects(workspace?.id);
	const archived = useProjects(workspace?.id, { archived: true });
	useDocumentTitle(
		`${t("projectSettings.general")} · ${project.name}`,
		workspace?.name,
	);
	if (!workspace) return null;
	const takenKeys = [...(active.data ?? []), ...(archived.data ?? [])].map(
		(p) => p.key,
	);

	async function save(data: ProjectFormData) {
		// Only what changed goes out: repeating the key would look like a clash with itself.
		const patch = {
			...(data.name !== project.name ? { name: data.name } : {}),
			...(data.key !== project.key ? { key: data.key } : {}),
			...(data.color !== project.color ? { color: data.color } : {}),
			...(data.icon !== project.icon ? { icon: data.icon } : {}),
			...(data.description !== project.description
				? { description: data.description }
				: {}),
		};
		if (Object.keys(patch).length > 0)
			await update.mutateAsync({ id: project.id, ...patch });
		toast.show({ title: t("common.saved"), tone: "success" });
	}

	async function doArchive() {
		setError(null);
		try {
			await archive.mutateAsync({ id: project.id, archived: true });
			toast.show({
				title: t("projects.archivedDone", { name: project.name }),
				tone: "success",
			});
			confirm.finish();
			navigate(`/w/${workspace?.slug}`, { state: FOCUS_HEADING_STATE });
		} catch (e) {
			setError(describeError(e).form ?? null);
		}
	}

	return (
		<div className={styles.stack}>
			<section className={styles.card}>
				<SectionHeader
					title={t("projectSettings.general")}
					description={t("projectSettings.generalHelp")}
				/>
				<ProjectForm
					key={project.id}
					mode="edit"
					initial={{
						name: project.name,
						key: project.key,
						color: project.color,
						icon: project.icon,
						description: project.description,
					}}
					takenKeys={takenKeys}
					onSubmit={save}
				/>
			</section>
			<BoardBackgroundSection project={project} workspaceId={workspace.id} />
			<section className={styles.card}>
				<SectionHeader
					title={t("projectSettings.archive.title")}
					description={t("projectSettings.archive.help")}
				/>
				<div>
					<Button
						variant="danger"
						onClick={(e) =>
							confirm.openFor(true)({
								triggerRef: { current: e.currentTarget },
							})
						}
					>
						{t("projectSettings.archive.button")}
					</Button>
				</div>
			</section>
			<ConfirmDialog
				{...confirm.dialogProps}
				title={t("projectSettings.archive.confirmTitle", {
					name: project.name,
				})}
				description={t("projectSettings.archive.confirmHelp")}
				confirmLabel={t("projectSettings.archive.button")}
				pending={archive.isPending}
				error={error}
				onConfirm={doArchive}
			/>
		</div>
	);
}
