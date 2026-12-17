import type { TaskDetailDTO } from "@ocicat/shared";
import * as RadixDialog from "@radix-ui/react-dialog";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useT } from "../../i18n";
import { Button } from "../../ui";
import { CloseIcon } from "../../ui/icons";
import { PresenceAvatars } from "../presence/PresenceAvatars";
import { ProjectBadge } from "../projects/ProjectBadge";
import { useShell } from "../shell/ShellContext";
import { BackLink } from "./BackLink";
import { SurfaceSwitch } from "./SurfaceSwitch";
import { ExpandIcon } from "./sheetIcons";
import { FROM_SHEET } from "./sheetNavigation";
import styles from "./TaskDetail.module.css";

/**
 * The top row of a task: where it lives (project · reference) and who else has it open. In the
 * sheet: the drawer/window switch, the way to the full page, the menu and the way out. On the
 * page: «Volver» first, then the copy link and the menu.
 */
export function TaskHeader({
	task,
	variant,
	menu,
	onCopyLink,
}: {
	task: TaskDetailDTO;
	variant: "page" | "peek";
	/** The ⋯ menu of the task. */
	menu: ReactNode;
	onCopyLink(): void;
}) {
	const t = useT();
	const { workspace } = useShell();
	const slug = workspace?.slug ?? "";
	const peek = variant === "peek";
	return (
		<div className={styles.top}>
			{peek ? null : <BackLink task={task} />}
			<div className={styles.crumbs}>
				<Link
					to={`/w/${slug}/p/${task.project.key}`}
					className={styles.projectLink}
				>
					<ProjectBadge project={task.project} />
				</Link>
				<span aria-hidden="true" className={styles.crumbSep} />
				<span className={styles.ref}>{task.ref}</span>
			</div>
			<div className={styles.topActions}>
				<PresenceAvatars
					scope={{ taskId: task.id }}
					projectId={task.projectId}
				/>
				{peek ? (
					<>
						<SurfaceSwitch />
						<Link
							to={`/w/${slug}/t/${task.ref}`}
							// The page's «Volver» can then go Back, to this sheet.
							state={{ [FROM_SHEET]: true }}
							className={styles.openFull}
							aria-label={t("peek.openFull")}
							title={t("peek.openFull")}
						>
							<ExpandIcon />
						</Link>
					</>
				) : (
					<Button size="sm" onClick={onCopyLink}>
						{t("task.copyLink")}
					</Button>
				)}
				{menu}
				{peek ? (
					<RadixDialog.Close asChild>
						<Button size="sm" variant="ghost" aria-label={t("peek.close")}>
							<CloseIcon />
						</Button>
					</RadixDialog.Close>
				) : null}
			</div>
		</div>
	);
}
