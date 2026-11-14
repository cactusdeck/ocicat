import type { NotificationDTO } from "@cactusdeck/pulso-shared";
import { Link } from "react-router";
import { type Locale, useT } from "../../i18n";
import { Avatar, Button } from "../../ui";
import { formatAbsolute, formatRelative } from "../activity/time";
import { ProjectBadge } from "../projects/ProjectBadge";
import { peekClick, usePeekOpener } from "../tasks/PeekProvider";
import styles from "./Inbox.module.css";
import { actorName, lineOf, verbOf } from "./notice";

/** One notice: who did what, to which task, how long ago. Opening it opens the task in the side panel and marks it read. */
export function InboxItem({
	item,
	slug,
	now,
	locale,
	onOpen,
	onMark,
}: {
	item: NotificationDTO;
	slug: string;
	now: number;
	locale: Locale;
	/** The notice was opened (click or Enter on its link). */
	onOpen(item: NotificationDTO): void;
	/** "Marcar como leído" on its own: the row keeps the focus. */
	onMark(item: NotificationDTO, row: HTMLElement): void;
}) {
	const t = useT();
	const peek = usePeekOpener();
	const unread = item.readAt === null;
	const { task } = item;
	return (
		<li
			className={styles.item}
			data-unread={unread || undefined}
			data-notice-id={item.id}
		>
			<Avatar
				name={actorName(item, t)}
				src={item.actor?.avatarUrl ?? null}
				size="sm"
				decorative
			/>
			<div className={styles.body}>
				<p className={styles.line}>
					{unread ? (
						<span className={styles.srOnly}>{t("inbox.unreadMark")}. </span>
					) : null}
					{task ? (
						<>
							<strong>{actorName(item, t)}</strong> {verbOf(item, t)}
						</>
					) : (
						<span className={styles.gone}>{t("inbox.goneTask")}</span>
					)}
				</p>
				{task ? (
					<p className={styles.target}>
						<ProjectBadge project={task.project} />
						<span className={styles.ref}>{task.ref}</span>
						<Link
							to={`/w/${slug}/t/${task.ref}`}
							className={styles.title}
							data-task-link
							onClick={(event) => {
								onOpen(item);
								peekClick(event, peek, task.ref);
							}}
						>
							{task.title}
						</Link>
					</p>
				) : null}
			</div>
			<time
				className={styles.age}
				dateTime={new Date(item.createdAt).toISOString()}
				title={formatAbsolute(item.createdAt, locale)}
			>
				{formatRelative(item.createdAt, now, locale)}
			</time>
			{unread ? (
				<Button
					size="sm"
					variant="ghost"
					className={styles.mark}
					aria-label={t("inbox.markOneNamed", { text: lineOf(item, t) })}
					onClick={(event) => {
						const row = event.currentTarget.closest("li");
						if (row) onMark(item, row);
					}}
				>
					{t("inbox.markOne")}
				</Button>
			) : null}
		</li>
	);
}
