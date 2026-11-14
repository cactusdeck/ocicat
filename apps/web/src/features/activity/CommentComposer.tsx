import type { PersonDTO } from "@cactusdeck/pulso-shared";
import {
	type ChangeEvent,
	type KeyboardEvent,
	type SyntheticEvent,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useT } from "../../i18n";
import { Avatar, Button, Textarea } from "../../ui";
import styles from "./Activity.module.css";
import {
	activeMentionQuery,
	type MentionMap,
	mentionLabels,
	toWire,
} from "./mentionInput";

const MAX_SUGGESTIONS = 8;
const plain = (text: string) =>
	text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * A box for a comment: Ctrl/⌘ + Enter sends, and typing "@" offers the people who can see the project.
 * `onSubmit` gets the text to send (mentions as `<@id>`) and resolves true when the server took it.
 */
export function CommentComposer({
	people,
	label,
	submitLabel,
	initialText = "",
	initialMentions,
	initialLabels,
	clearOnSuccess = false,
	autoFocus = false,
	onSubmit,
	onCancel,
	onDraft,
}: {
	people: readonly PersonDTO[];
	label: string;
	submitLabel: string;
	initialText?: string;
	initialMentions?: MentionMap;
	/** The labels `initialText` was written with; they stay with their people while the box is open. */
	initialLabels?: ReadonlyMap<string, string>;
	/** A new comment starts over once sent; an edit is closed by whoever owns it. */
	clearOnSuccess?: boolean;
	autoFocus?: boolean;
	onSubmit(body: string): Promise<boolean>;
	onCancel?(): void;
	/** Tells the owner what is typed (for a draft that must survive the box). */
	onDraft?(text: string): void;
}) {
	const t = useT();
	const ids = useId();
	const listId = `${ids}-list`;
	const hintId = `${ids}-hint`;
	const [text, setText] = useState(initialText);
	const [mentions, setMentions] = useState<MentionMap>(
		() => new Map(initialMentions),
	);
	const reportDraft = useRef(onDraft);
	reportDraft.current = onDraft;
	// biome-ignore lint/correctness/useExhaustiveDependencies: reports each change of the text
	useEffect(() => reportDraft.current?.(text), [text]);
	const [caret, setCaret] = useState(initialText.length);
	const [active, setActive] = useState(0);
	/** The "@" the list was closed on with Escape; it stays closed until the text changes. */
	const [dismissed, setDismissed] = useState<number | null>(null);
	const [pending, setPending] = useState(false);
	const area = useRef<HTMLTextAreaElement>(null);
	const nextCaret = useRef<number | null>(null);

	// The table is frozen at open: someone who appears later gets a new free label, nobody's changes.
	const frozen = useRef<ReadonlyMap<string, string>>(
		initialLabels ?? new Map(),
	);
	const labels = useMemo(() => {
		const next = mentionLabels(people, frozen.current);
		frozen.current = next;
		return next;
	}, [people]);
	const labelOf = (person: PersonDTO) =>
		labels.get(person.id) ?? `@${person.name}`;
	const query = pending ? null : activeMentionQuery(text, caret);
	const open = query !== null && dismissed !== query.start;
	const candidates = open
		? people
				.filter(
					(p) =>
						p.hasAccess &&
						!p.disabled &&
						plain(p.name).includes(plain(query.query)),
				)
				.slice(0, MAX_SUGGESTIONS)
		: [];
	const current = Math.min(active, Math.max(candidates.length - 1, 0));
	const optionId = (i: number) => `${ids}-option-${i}`;

	// The box is disabled while sending, which drops its focus: take it back afterwards.
	const wasPending = useRef(false);
	useEffect(() => {
		if (wasPending.current && !pending) area.current?.focus();
		wasPending.current = pending;
	}, [pending]);
	useEffect(() => {
		if (autoFocus) area.current?.focus();
	}, [autoFocus]);
	// After inserting a name, the caret goes behind it once React has written the text.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs after every change of the text
	useLayoutEffect(() => {
		if (nextCaret.current !== null) {
			area.current?.setSelectionRange(nextCaret.current, nextCaret.current);
			nextCaret.current = null;
		}
	}, [text]);

	function track(event: SyntheticEvent<HTMLTextAreaElement>) {
		setCaret(event.currentTarget.selectionStart);
	}

	function onChange(event: ChangeEvent<HTMLTextAreaElement>) {
		setText(event.target.value);
		setCaret(event.target.selectionStart);
		setActive(0);
		setDismissed(null);
	}

	function insert(person: PersonDTO) {
		if (!query) return;
		const name = labelOf(person);
		const inserted = `${name} `;
		setText(text.slice(0, query.start) + inserted + text.slice(caret));
		setMentions((old) => new Map(old).set(name, person.id));
		const at = query.start + inserted.length;
		nextCaret.current = at;
		setCaret(at);
		setActive(0);
	}

	async function submit() {
		if (pending || text.trim() === "") return;
		setPending(true);
		let ok = false;
		try {
			ok = await onSubmit(toWire(text.trim(), mentions));
		} finally {
			setPending(false);
		}
		if (ok && clearOnSuccess) {
			setText("");
			setMentions(new Map());
			setCaret(0);
		}
	}

	function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
		if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
			event.preventDefault();
			void submit();
			return;
		}
		if (open && candidates.length > 0) {
			if (event.key === "ArrowDown" || event.key === "ArrowUp") {
				event.preventDefault();
				const step = event.key === "ArrowDown" ? 1 : -1;
				setActive((current + step + candidates.length) % candidates.length);
				return;
			}
			const chosen = candidates[current];
			if (
				chosen &&
				!event.shiftKey &&
				(event.key === "Enter" || event.key === "Tab")
			) {
				event.preventDefault();
				insert(chosen);
				return;
			}
		}
		if (event.key === "Escape") {
			if (open) {
				event.preventDefault();
				event.stopPropagation();
				setDismissed(query.start);
			} else if (onCancel && !pending) {
				event.preventDefault();
				event.stopPropagation();
				onCancel();
			}
		}
	}

	return (
		<div className={styles.composer}>
			<div className={styles.composerBox}>
				<Textarea
					ref={area}
					rows={3}
					value={text}
					disabled={pending}
					aria-label={label}
					aria-describedby={hintId}
					aria-autocomplete="list"
					aria-controls={open ? listId : undefined}
					aria-activedescendant={
						open && candidates.length > 0 ? optionId(current) : undefined
					}
					onChange={onChange}
					onKeyDown={onKeyDown}
					onSelect={track}
					onClick={track}
				/>
				{open ? (
					<div className={styles.mentions}>
						{candidates.length > 0 ? (
							<div
								id={listId}
								role="listbox"
								aria-label={t("activity.comment.mentions")}
								className={styles.mentionList}
							>
								{candidates.map((person, i) => (
									// biome-ignore lint/a11y/useFocusableInteractive: combobox pattern, the box keeps the focus and points here with aria-activedescendant
									// biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard is handled by the box (arrows, Enter, Tab)
									<div
										key={person.id}
										id={optionId(i)}
										role="option"
										aria-selected={i === current}
										className={styles.mentionOption}
										// The box keeps the focus: choosing with the pointer must not blur it first.
										onMouseDown={(e) => e.preventDefault()}
										onClick={() => insert(person)}
									>
										<Avatar
											name={person.name}
											src={person.avatarUrl}
											size="sm"
											decorative
										/>
										<span>{labelOf(person).slice(1)}</span>
									</div>
								))}
							</div>
						) : null}
						{/* Said aloud as the list changes; with nobody to offer it is also the visible note. */}
						<p
							role="status"
							className={
								candidates.length > 0 ? styles.srOnly : styles.mentionNone
							}
						>
							{candidates.length > 0
								? t("activity.comment.mentionsFound", {
										count: candidates.length,
									})
								: t("activity.comment.mentionsNone")}
						</p>
					</div>
				) : null}
			</div>
			<p id={hintId} className={styles.hint}>
				{t("activity.comment.hint")}
			</p>
			<div className={styles.composerActions}>
				{onCancel ? (
					<Button onClick={onCancel} disabled={pending}>
						{t("common.cancel")}
					</Button>
				) : null}
				<Button
					variant="primary"
					loading={pending}
					disabled={text.trim() === ""}
					onClick={() => void submit()}
				>
					{submitLabel}
				</Button>
			</div>
		</div>
	);
}
