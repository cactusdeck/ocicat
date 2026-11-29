import { useRef, useState } from "react";
import { useProject, useProjects } from "../../api/projects";
import { useT } from "../../i18n";
import { Dialog } from "../../ui";
import { Notice } from "../common/Notice";
import { ProjectBadge } from "../projects/ProjectBadge";
import { useShell } from "../shell/ShellContext";
import { CreateTaskDialog } from "../tasks/CreateTaskDialog";
import styles from "./Shortcuts.module.css";

/**
 * "Nueva tarea" from the keyboard (`c`) or the palette, wherever the person is: in a project it
 * opens that project's form at once; anywhere else it first asks which project.
 */
export default function NewTaskFlow({
	projectKey,
	onClose,
}: {
	/** The project whose pages are open, if any. */
	projectKey: string | undefined;
	onClose(): void;
}) {
	const t = useT();
	const { workspace } = useShell();
	// Where focus goes when the dialogs are gone: whoever had it when this started.
	const origin = useRef<HTMLElement | null>(
		document.activeElement instanceof HTMLElement
			? document.activeElement
			: null,
	);
	const [picked, setPicked] = useState<string | null>(null);
	const projects = useProjects(workspace?.id);
	const open = useProject(workspace?.id, picked ?? projectKey);
	const key = picked ?? projectKey;
	const target = open.data?.archivedAt === null ? open.data : undefined;
	// Where the person may not write (`rights.write`), say so and ask for another project.
	const closed = target?.rights?.write === false ? target : null;
	const usable = target && !closed ? target : null;

	if (key && usable) {
		return (
			<CreateTaskDialog
				open
				onOpenChange={(next) => {
					if (!next) onClose();
				}}
				project={usable}
				returnFocusTo={origin}
			/>
		);
	}
	// A project that is open but archived or closed to the person, or none: ask. While it loads, wait.
	if (key && open.isPending) return null;
	const choices = (projects.data ?? []).filter((p) => p.archivedAt === null);
	return (
		<Dialog
			open
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
			title={t("newTask.pick.title")}
			description={t("newTask.pick.description")}
			returnFocusTo={origin}
		>
			{closed ? (
				<Notice>{t("newTask.pick.closed", { name: closed.name })}</Notice>
			) : null}
			{choices.length === 0 ? (
				<p className={styles.help}>{t("newTask.pick.none")}</p>
			) : (
				<ul className={styles.choices}>
					{choices.map((project) => (
						<li key={project.id}>
							<button
								type="button"
								className={styles.choice}
								onClick={() => setPicked(project.key)}
							>
								<ProjectBadge project={project} showKey />
							</button>
						</li>
					))}
				</ul>
			)}
		</Dialog>
	);
}
