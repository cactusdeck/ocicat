import type { TaskDetailDTO, TaskLinkDTO } from "@cactusdeck/pulso-shared";
import { useId } from "react";
import { type MessageKey, useT } from "../../i18n";
import {
	CommitIcon,
	PullRequestClosedIcon,
	PullRequestIcon,
	PullRequestMergedIcon,
} from "../../ui/icons";
import styles from "./TaskDetail.module.css";

/** The words for a link's state: a pull request's, or where a commit stands. */
export const LINK_STATE_KEYS: Record<
	TaskLinkDTO["kind"],
	Record<TaskLinkDTO["state"], MessageKey>
> = {
	pr: {
		open: "task.dev.pr.open",
		merged: "task.dev.pr.merged",
		closed: "task.dev.pr.closed",
	},
	commit: {
		open: "task.dev.commit.open",
		merged: "task.dev.commit.merged",
		closed: "task.dev.commit.closed",
	},
};

type Translate = ReturnType<typeof useT>;
type LinkParts = Pick<TaskLinkDTO, "repo" | "number" | "sha">;

/** "acme/web#12" for a pull request, "acme/web@abc1234" for a commit. */
export function linkName(t: Translate, link: LinkParts): string {
	if (link.number !== null)
		return t("task.dev.prName", { repo: link.repo, number: link.number });
	return t("task.dev.commitName", {
		repo: link.repo,
		sha: (link.sha ?? "").slice(0, 7),
	});
}

function StateIcon({ link }: { link: TaskLinkDTO }) {
	if (link.kind === "commit") return <CommitIcon />;
	if (link.state === "merged") return <PullRequestMergedIcon />;
	if (link.state === "closed") return <PullRequestClosedIcon />;
	return <PullRequestIcon />;
}

/**
 * "Desarrollo": the pull requests and commits GitHub linked to the task, oldest first, each
 * with its state in words (the icon and its colour only repeat it), where it lives, its title
 * as a link out to GitHub, and who made it. Not there while nothing is linked.
 */
export function DevelopmentSection({ task }: { task: TaskDetailDTO }) {
	const t = useT();
	const titleId = useId();
	if (task.links.length === 0) return null;
	return (
		<section aria-labelledby={titleId} className={styles.section}>
			<div className={styles.sectionHead}>
				<h2 id={titleId} className={styles.sectionTitle}>
					{t("task.dev")}
				</h2>
			</div>
			<ul aria-label={t("task.dev.list")} className={styles.refList}>
				{task.links.map((link) => (
					<li key={link.id} className={styles.devItem}>
						<span className={styles.devState} data-state={link.state}>
							<StateIcon link={link} />
							{t(LINK_STATE_KEYS[link.kind][link.state])}
						</span>
						<div className={styles.fileInfo}>
							{/* Only an https address becomes a link: the page never opens anything else. */}
							{link.url.startsWith("https://") ? (
								<a
									href={link.url}
									target="_blank"
									rel="noopener noreferrer"
									className={styles.fileName}
								>
									{link.title}
									<span className={styles.srOnly}> {t("task.dev.newTab")}</span>
								</a>
							) : (
								<span className={styles.fileName}>{link.title}</span>
							)}
							<span className={styles.muted}>
								<span className={styles.devRef}>{linkName(t, link)}</span>
								{link.author ? (
									<> · {t("task.dev.by", { author: link.author })}</>
								) : null}
							</span>
						</div>
					</li>
				))}
			</ul>
		</section>
	);
}
