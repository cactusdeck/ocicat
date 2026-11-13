import type { ProjectDTO } from "@cactusdeck/pulso-shared";
import { useNavigate } from "react-router";
import {
	useCreateProject,
	useProjects,
	useUpdateProject,
} from "../../api/projects";
import { useT } from "../../i18n";
import { Dialog, useToast } from "../../ui";
import type { TargetDialog } from "../common/useTargetDialog";
import { useShell } from "../shell/ShellContext";
import { ProjectForm, type ProjectFormData } from "./ProjectForm";

/** Creates a project (no `project`) or edits one. Creating opens the new project. */
export function ProjectDialog({
	open,
	onOpenChange,
	returnFocusTo,
	project,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	returnFocusTo?: TargetDialog<ProjectDTO>["dialogProps"]["returnFocusTo"];
	project?: ProjectDTO | null;
}) {
	const t = useT();
	const toast = useToast();
	const navigate = useNavigate();
	const { workspace } = useShell();
	const ws = workspace?.id ?? "";
	const create = useCreateProject(ws);
	const update = useUpdateProject(ws);
	const active = useProjects(workspace?.id);
	const archived = useProjects(workspace?.id, { archived: true });
	const takenKeys = [...(active.data ?? []), ...(archived.data ?? [])].map(
		(p) => p.key,
	);
	if (!workspace) return null;

	async function submit(data: ProjectFormData) {
		if (!project) {
			const created = await create.mutateAsync(data);
			onOpenChange(false);
			navigate(`/w/${workspace?.slug}/p/${created.key}`);
			return;
		}
		// Only what changed goes out: a PATCH that repeats the key would look like a clash with itself.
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
		onOpenChange(false);
	}

	return (
		<Dialog
			open={open}
			onOpenChange={onOpenChange}
			{...(returnFocusTo ? { returnFocusTo } : {})}
			title={
				project ? t("projects.dialog.editTitle") : t("projects.dialog.newTitle")
			}
		>
			<ProjectForm
				key={project?.id ?? "new"}
				mode={project ? "edit" : "create"}
				{...(project
					? {
							initial: {
								name: project.name,
								key: project.key,
								color: project.color,
								icon: project.icon,
								description: project.description,
							},
						}
					: {})}
				takenKeys={takenKeys}
				onSubmit={submit}
				onCancel={() => onOpenChange(false)}
			/>
		</Dialog>
	);
}
