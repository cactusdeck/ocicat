import type { TaskDetailDTO } from "@cactusdeck/pulso-shared";
import * as RadixDialog from "@radix-ui/react-dialog";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useMembers } from "../../api/queries";
import { useT } from "../../i18n";
import { lastTaskChange } from "../../realtime/lastChange";
import { Button, useToast } from "../../ui";
import { announce } from "../common/announce";
import { FOCUS_HEADING_STATE } from "../common/useFocusHeadingOnArrival";
import { useShell } from "../shell/ShellContext";
import { type DraftField, draftsOf, forgetDrafts } from "./drafts";
import styles from "./TaskDetail.module.css";
import peek from "./TaskPeek.module.css";

/**
 * "Ana borró esta tarea", when the task that is open was deleted by somebody else (or by this person
 * in another tab): the live event said so before the next request answered 404. Null for any other
 * reason the task is not there (no access, never existed), which keeps its plain "not found".
 */
export function useDeletedByOther(
	task: TaskDetailDTO | undefined,
): string | null {
	const t = useT();
	const { me, workspace } = useShell();
	const change = task ? lastTaskChange(task.id) : undefined;
	const deleted = change?.op === "deleted";
	const members = useMembers(deleted ? workspace?.id : undefined);
	if (!deleted || !change) return null;
	if (change.actorId === me.user.id) return t("live.deletedByYou");
	const name = members.data?.find((m) => m.user.id === change.actorId)?.user
		.name;
	return t("live.deleted", { who: name ?? t("live.someone") });
}

/** Says it out loud once, whenever the message first appears (and again if it changes, e.g. the name arrives). */
function useAnnounced(message: string) {
	useEffect(() => announce(message), [message]);
}

/** The message is on screen to be read and copied; once it goes, so does what it kept. */
function useForgetDraftsOnLeave(taskId: string) {
	useEffect(() => () => forgetDrafts(taskId), [taskId]);
}

/** What the person had typed in the task that is gone: selectable, read only, with a way to copy it. */
function KeptDrafts({ taskId }: { taskId: string }) {
	const t = useT();
	const toast = useToast();
	// Taken once: the store is emptied when this goes away, and a re-render must not lose the text.
	const [kept] = useState(() => draftsOf(taskId));
	if (kept.length === 0) return null;
	const names: Record<DraftField, string> = {
		title: t("live.field.title"),
		description: t("live.field.description"),
		comment: t("live.field.comment"),
	};
	async function copy(text: string) {
		try {
			await navigator.clipboard.writeText(text);
			toast.show({ title: t("live.copied"), tone: "success" });
		} catch {
			toast.show({ title: t("live.copyManual"), tone: "info" });
		}
	}
	return (
		<section aria-label={t("live.draftTitle")} className={styles.kept}>
			<p className={styles.muted}>{t("live.draftTitle")}</p>
			{kept.map(([field, text]) => (
				<div key={field} className={styles.keptItem}>
					<textarea
						readOnly
						rows={4}
						value={text}
						aria-label={names[field]}
						className={styles.currentVersion}
					/>
					<Button
						size="sm"
						aria-label={t("live.copyField", { field: names[field] })}
						onClick={() => void copy(text)}
					>
						{t("live.copy")}
					</Button>
				</div>
			))}
		</section>
	);
}

/** The side panel when its task was deleted: the message names the dialog, "Cerrar" takes the focus. */
export function DeletedPanel({
	message,
	taskId,
}: {
	message: string;
	taskId: string;
}) {
	const t = useT();
	const close = useRef<HTMLButtonElement>(null);
	useAnnounced(message);
	useForgetDraftsOnLeave(taskId);
	// What had the focus (a field of the task) is gone: the way out is the next thing.
	useEffect(() => close.current?.focus(), []);
	return (
		<div>
			<div className={peek.bar}>
				<RadixDialog.Title className={peek.barTitle}>
					{message}
				</RadixDialog.Title>
			</div>
			<p className={peek.hint}>{t("live.deleted.hint")}</p>
			<div className={peek.hint}>
				<KeptDrafts taskId={taskId} />
			</div>
			<div className={peek.bar}>
				<RadixDialog.Close asChild>
					<Button ref={close} size="sm">
						{t("common.close")}
					</Button>
				</RadixDialog.Close>
			</div>
		</div>
	);
}

/** The full page of a task that was deleted: "Cerrar" goes to its project with the focus on the heading. */
export function DeletedPage({
	message,
	to,
	taskId,
}: {
	message: string;
	to: string;
	taskId: string;
}) {
	const t = useT();
	const close = useRef<HTMLAnchorElement>(null);
	useAnnounced(message);
	useForgetDraftsOnLeave(taskId);
	useEffect(() => close.current?.focus(), []);
	return (
		<div className={styles.page}>
			<h1 className={styles.title} tabIndex={-1}>
				{message}
			</h1>
			<p className={styles.muted}>{t("live.deleted.hint")}</p>
			<KeptDrafts taskId={taskId} />
			<p>
				<Link
					ref={close}
					to={to}
					state={FOCUS_HEADING_STATE}
					className={styles.closeLink}
				>
					{t("common.close")}
				</Link>
			</p>
		</div>
	);
}
