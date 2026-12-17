import type { TaskDetailDTO } from "@ocicat/shared";
import { Link, useLocation, useNavigate } from "react-router";
import { useT } from "../../i18n";
import { useShell } from "../shell/ShellContext";
import { ArrowLeftIcon } from "./sheetIcons";
import { FROM_SHEET, PEEK_PARAM } from "./sheetNavigation";
import styles from "./TaskDetail.module.css";

/**
 * «← Volver» at the top of the full task page. Opened from the sheet, it goes Back (the list or
 * board, with the sheet open again); from anywhere else (a shared link, a new tab) it opens the
 * project's board with this task in the sheet.
 */
export function BackLink({ task }: { task: TaskDetailDTO }) {
	const t = useT();
	const navigate = useNavigate();
	const location = useLocation();
	const { workspace } = useShell();
	const fromSheet =
		(location.state as Record<string, unknown> | null)?.[FROM_SHEET] === true;
	const board = `/w/${workspace?.slug}/p/${task.project.key}/board?${PEEK_PARAM}=${encodeURIComponent(task.ref)}`;
	return (
		<Link
			to={board}
			className={styles.back}
			onClick={(event) => {
				if (!fromSheet || event.button !== 0) return;
				if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
					return;
				event.preventDefault();
				navigate(-1);
			}}
		>
			<ArrowLeftIcon />
			{t("task.back")}
		</Link>
	);
}
