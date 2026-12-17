import { Navigate, useParams } from "react-router";
import { ApiError } from "../../api/client";
import { useTaskByRef } from "../../api/tasks";
import { useT } from "../../i18n";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import NotFound from "../shell/NotFound";
import { useShell } from "../shell/ShellContext";
import { DeletedPage, useDeletedByOther } from "./TaskDeleted";
import { TaskDetail } from "./TaskDetail";
import styles from "./TaskDetail.module.css";

/** `/w/:ws/t/:ref`: one task, whole. A previous reference in the URL is replaced by the current one. */
export default function TaskDetailPage() {
	const t = useT();
	const { workspace } = useShell();
	const { ref } = useParams();
	const query = useTaskByRef(workspace?.id, ref);
	const deletedBy = useDeletedByOther(query.isError ? query.data : undefined);
	useDocumentTitle(
		query.data ? `${query.data.ref} ${query.data.title}` : undefined,
		workspace?.name,
	);
	if (!workspace) return null;
	if (query.isError && deletedBy && query.data) {
		return (
			<DeletedPage
				message={deletedBy}
				to={`/w/${workspace.slug}/p/${query.data.project.key}`}
				taskId={query.data.id}
			/>
		);
	}
	if (query.isError) {
		// No access and no such task look the same on purpose.
		if (query.error instanceof ApiError && query.error.status === 404) {
			return <NotFound />;
		}
		return (
			<div className={styles.pageState}>
				<ErrorState
					message={t("task.loadError")}
					onRetry={() => query.refetch()}
				/>
			</div>
		);
	}
	if (!query.data) {
		return (
			<div className={styles.pageState} aria-busy="true">
				<Skeleton width="50%" height={32} />
			</div>
		);
	}
	if (query.data.ref !== ref) {
		return <Navigate to={`/w/${workspace.slug}/t/${query.data.ref}`} replace />;
	}
	return <TaskDetail task={query.data} variant="page" />;
}
