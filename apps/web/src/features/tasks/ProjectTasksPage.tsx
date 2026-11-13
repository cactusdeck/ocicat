import { useMemo, useState } from "react";
import { useLabels } from "../../api/labels";
import { useProjectPeople } from "../../api/projects";
import { useT } from "../../i18n";
import { Button } from "../../ui";
import { PlusIcon } from "../../ui/icons";
import { Notice } from "../common/Notice";
import { EmptyState } from "../common/states";
import { useCurrentProject } from "../projects/ProjectContext";
import { useShell } from "../shell/ShellContext";
import { CreateTaskDialog } from "./CreateTaskDialog";
import type { TaskLookups } from "./TaskRow";
import { TaskSection } from "./TaskSection";
import styles from "./Tasks.module.css";

/** The project's home: its tasks grouped by status, and the way to add one. */
export default function ProjectTasksPage() {
	const t = useT();
	const project = useCurrentProject();
	const { workspace, isGuest } = useShell();
	const people = useProjectPeople(project.id);
	const labels = useLabels(workspace?.id);
	const [creating, setCreating] = useState(false);
	const lookups = useMemo<TaskLookups>(
		() => ({
			slug: workspace?.slug ?? "",
			people: new Map((people.data ?? []).map((p) => [p.id, p])),
			labels: new Map((labels.data ?? []).map((l) => [l.id, l])),
		}),
		[workspace?.slug, people.data, labels.data],
	);
	const archived = project.archivedAt !== null;
	const canCreate = !isGuest && !archived;
	const statuses = [...project.statuses].sort((a, b) =>
		a.position < b.position ? -1 : a.position > b.position ? 1 : 0,
	);
	const empty = statuses.every((status) => status.taskCount === 0);
	const createButton = (
		<Button variant="primary" onClick={() => setCreating(true)}>
			<PlusIcon />
			{t("tasks.new")}
		</Button>
	);
	return (
		<div>
			{archived ? (
				<div className={styles.notice}>
					<Notice>{t("project.archivedNotice")}</Notice>
				</div>
			) : null}
			{canCreate ? <div className={styles.toolbar}>{createButton}</div> : null}
			{empty ? (
				<div className={styles.emptyCard}>
					<EmptyState
						title={t("tasks.empty.title")}
						description={t(
							canCreate ? "tasks.empty.create" : "tasks.empty.read",
						)}
					/>
				</div>
			) : (
				statuses.map((status) => (
					<TaskSection
						key={status.id}
						project={project}
						status={status}
						lookups={lookups}
					/>
				))
			)}
			{canCreate ? (
				<CreateTaskDialog
					open={creating}
					onOpenChange={setCreating}
					project={project}
				/>
			) : null}
		</div>
	);
}
