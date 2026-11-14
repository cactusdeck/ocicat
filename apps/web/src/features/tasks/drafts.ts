export type DraftField = "title" | "description" | "comment";

/**
 * What the person has typed and not saved, per task, outside React: when somebody else deletes the
 * open task the screen (and the editors with it) goes away, and this is what is left to show.
 * Editors report on every change and clear it when they save or cancel; nothing is cleared on unmount.
 */
const drafts = new Map<string, Partial<Record<DraftField, string>>>();

export function reportDraft(
	taskId: string,
	field: DraftField,
	text: string | null,
): void {
	const entry = drafts.get(taskId) ?? {};
	if (text === null || text.trim() === "") delete entry[field];
	else entry[field] = text;
	if (Object.keys(entry).length === 0) drafts.delete(taskId);
	else drafts.set(taskId, entry);
}

/** The unsaved texts of a task, in the order title, description, comment. */
export function draftsOf(taskId: string): [DraftField, string][] {
	const entry = drafts.get(taskId) ?? {};
	return (["title", "description", "comment"] as const).flatMap((field) =>
		entry[field] ? [[field, entry[field]] as [DraftField, string]] : [],
	);
}

export function forgetDrafts(taskId: string): void {
	drafts.delete(taskId);
}
