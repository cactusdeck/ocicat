import type { CommentDTO, PersonDTO, Reaction } from "@cactusdeck/pulso-shared";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { type Locale, useT } from "../../i18n";
import { Avatar, Button } from "../../ui";
import { MarkdownView } from "../tasks/MarkdownView";
import styles from "./Activity.module.css";
import { CommentComposer } from "./CommentComposer";
import { fromWire, mentionLabels } from "./mentionInput";
import { Reactions } from "./Reactions";
import { formatAbsolute, formatRelative } from "./time";

/** One comment: who wrote it, its text, reactions, and the actions its reader is allowed. */
export function CommentItem({
	comment,
	people,
	peopleById,
	meId,
	canEdit,
	canDelete,
	locked,
	reactionBusy,
	now,
	locale,
	onSave,
	onDelete,
	onReact,
}: {
	comment: CommentDTO;
	people: readonly PersonDTO[];
	peopleById: ReadonlyMap<string, PersonDTO>;
	meId: string;
	canEdit: boolean;
	canDelete: boolean;
	/** The project is archived: nothing here can change. */
	locked: boolean;
	reactionBusy: boolean;
	now: number;
	locale: Locale;
	onSave(comment: CommentDTO, body: string): Promise<boolean>;
	onDelete(comment: CommentDTO, trigger: HTMLElement): void;
	onReact(comment: CommentDTO, reaction: Reaction, on: boolean): void;
}) {
	const t = useT();
	const nameId = useId();
	const [editing, setEditing] = useState(false);
	const editButton = useRef<HTMLButtonElement>(null);
	const addReaction = useRef<HTMLButtonElement>(null);
	const author = comment.authorId
		? peopleById.get(comment.authorId)
		: undefined;
	const name =
		comment.authorId === null
			? t("activity.system")
			: (author?.name ?? t("activity.deleted"));
	const when = formatRelative(comment.createdAt, now, locale);
	// The labels are fixed when the editor opens and kept until it closes.
	const labelsAtOpen = useRef<Map<string, string> | null>(null);
	const draft = useMemo(() => {
		if (!editing) {
			labelsAtOpen.current = null;
			return null;
		}
		const labels = labelsAtOpen.current ?? mentionLabels(people);
		labelsAtOpen.current = labels;
		return { ...fromWire(comment.body, people, labels), labels };
	}, [editing, comment.body, people]);

	// Closing the editor removes the focused control: the Edit button, back in place, takes the focus.
	const wasEditing = useRef(false);
	useEffect(() => {
		if (wasEditing.current && !editing) editButton.current?.focus();
		wasEditing.current = editing;
	}, [editing]);

	return (
		<li
			className={styles.comment}
			data-activity-id={`comment-${comment.id}`}
			aria-labelledby={nameId}
		>
			<Avatar
				name={name}
				src={author?.avatarUrl}
				decorative
				agent={author?.kind === "agent"}
				color={author?.avatarColor}
			/>
			<div className={styles.commentBody}>
				<div className={styles.commentHead}>
					<span id={nameId} className={styles.author}>
						{name}
					</span>
					<time
						className={styles.time}
						dateTime={new Date(comment.createdAt).toISOString()}
						title={formatAbsolute(comment.createdAt, locale)}
					>
						{when}
					</time>
					{comment.editedAt !== null ? (
						<span
							className={styles.time}
							title={t("activity.comment.editedAt", {
								when: formatAbsolute(comment.editedAt, locale),
							})}
						>
							{t("activity.comment.edited")}
						</span>
					) : null}
					<span className={styles.grow} />
					{locked || editing ? null : (
						<>
							{canEdit ? (
								<Button
									ref={editButton}
									size="sm"
									variant="ghost"
									onClick={() => setEditing(true)}
								>
									{t("activity.comment.edit")}
								</Button>
							) : null}
							{canDelete ? (
								<Button
									size="sm"
									variant="ghost"
									onClick={(e) => onDelete(comment, e.currentTarget)}
								>
									{t("activity.comment.delete")}
								</Button>
							) : null}
						</>
					)}
				</div>
				{editing && draft ? (
					<CommentComposer
						people={people}
						label={t("activity.comment.editLabel")}
						submitLabel={t("activity.comment.save")}
						initialText={draft.text}
						initialMentions={draft.mentions}
						initialLabels={draft.labels}
						autoFocus
						onCancel={() => setEditing(false)}
						onSubmit={async (body) => {
							// Nothing changed: no request, no "(editado)".
							const ok = body === comment.body || (await onSave(comment, body));
							if (ok) setEditing(false);
							return ok;
						}}
					/>
				) : (
					<MarkdownView source={comment.body} people={peopleById} />
				)}
				<Reactions
					comment={comment}
					people={peopleById}
					meId={meId}
					locked={locked}
					busy={reactionBusy}
					addRef={addReaction}
					onToggle={(reaction, on) => onReact(comment, reaction, on)}
				/>
			</div>
		</li>
	);
}
