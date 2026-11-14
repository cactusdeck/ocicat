import type { CommentDTO, PersonDTO, Reaction } from "@cactusdeck/pulso-shared";
import { type RefObject, useId } from "react";
import { type MessageKey, useT } from "../../i18n";
import { Button, Menu } from "../../ui";
import { PlusIcon } from "../../ui/icons";
import styles from "./Activity.module.css";

/** The closed list the server accepts, in the order the menu shows it. */
export const REACTION_EMOJI: Record<Reaction, string> = {
	"+1": "👍",
	"-1": "👎",
	laugh: "😄",
	hooray: "🎉",
	confused: "😕",
	heart: "❤️",
	rocket: "🚀",
	eyes: "👀",
};
const REACTION_ORDER = Object.keys(REACTION_EMOJI) as Reaction[];
const nameKey = (reaction: Reaction) => `reaction.${reaction}` as MessageKey;

/**
 * The reactions of a comment as toggle buttons (pressed when mine), and a menu with the rest.
 * The add button is the focus fallback when pressing the last of a reaction takes its button away.
 */
export function Reactions({
	comment,
	people,
	meId,
	locked,
	busy,
	addRef,
	onToggle,
}: {
	comment: CommentDTO;
	people: ReadonlyMap<string, PersonDTO>;
	meId: string;
	/** No reacting (archived project): the existing ones are still shown. */
	locked: boolean;
	/** A change is on its way: further clicks wait. */
	busy: boolean;
	addRef: RefObject<HTMLButtonElement | null>;
	onToggle(reaction: Reaction, on: boolean): void;
}) {
	const t = useT();
	const idPrefix = useId();
	const mine = new Set(
		comment.reactions
			.filter((r) => r.userIds.includes(meId))
			.map((r) => r.reaction),
	);
	const toggle = (reaction: Reaction) => {
		if (busy) return;
		onToggle(reaction, !mine.has(reaction));
	};
	return (
		<div className={styles.reactions}>
			{comment.reactions.map((r) => {
				const pressed = mine.has(r.reaction);
				const names = r.userIds
					.map((id) => people.get(id)?.name ?? t("activity.deleted"))
					.join(", ");
				const countId = `${idPrefix}-${r.reaction}`;
				return (
					<button
						key={r.reaction}
						type="button"
						className={styles.reaction}
						aria-pressed={pressed}
						aria-describedby={`${countId} ${countId}-by`}
						aria-disabled={busy || undefined}
						disabled={locked}
						title={t("activity.reaction.by", { names })}
						onClick={() => {
							// Taking back the only one removes this button: the add button takes the focus first.
							if (pressed && r.userIds.length === 1) {
								addRef.current?.focus();
							}
							toggle(r.reaction);
						}}
					>
						<span aria-hidden="true">{REACTION_EMOJI[r.reaction]}</span>
						{/* The name comes from the content, so it includes the visible count (WCAG 2.5.3). */}
						<span className={styles.srOnly}>{t(nameKey(r.reaction))} </span>
						<span id={countId} className={styles.reactionCount}>
							{r.userIds.length}
						</span>
						{/* Hidden from the name (it is the description), still readable as one. */}
						<span
							id={`${countId}-by`}
							className={styles.srOnly}
							aria-hidden="true"
						>
							{t("activity.reaction.by", { names })}
						</span>
					</button>
				);
			})}
			{locked ? null : (
				<Menu
					trigger={
						<Button
							ref={addRef}
							size="sm"
							variant="ghost"
							aria-label={t("activity.addReaction")}
						>
							<PlusIcon size={14} />
						</Button>
					}
					items={REACTION_ORDER.map((reaction) => ({
						id: reaction,
						label: t(nameKey(reaction)),
						icon: <span aria-hidden="true">{REACTION_EMOJI[reaction]}</span>,
						checked: mine.has(reaction),
						onSelect: () => toggle(reaction),
					}))}
				/>
			)}
		</div>
	);
}
