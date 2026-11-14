import type { NotificationDTO } from "@cactusdeck/pulso-shared";
import type { MessageKey } from "../../i18n";

type Translate = (
	key: MessageKey,
	params?: Record<string, string | number>,
) => string;

/** The sentence without the task: "Ana te mencionó en". An author who is gone reads "Alguien". */
export const actorName = (item: NotificationDTO, t: Translate) =>
	item.actor?.name ?? t("inbox.someone");
/** "cerró" / "canceló" for a status notice by the category the task is in now; the plain wording when it is in neither. */
export const verbOf = (item: NotificationDTO, t: Translate) =>
	item.kind === "status"
		? t(
				`inbox.verb.status.${item.task?.statusCategory ?? "changed"}` as MessageKey,
			)
		: t(`inbox.verb.${item.kind}`);

/** The whole notice as one line, as it is announced: "Ana te mencionó en PUL-3". */
export function lineOf(item: NotificationDTO, t: Translate): string {
	return item.task
		? `${actorName(item, t)} ${verbOf(item, t)} ${item.task.ref}`
		: t("inbox.goneTask");
}

/** Newest first: ids are ordered text, later notices sort later. */
export const byNewest = (a: NotificationDTO, b: NotificationDTO) =>
	a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
