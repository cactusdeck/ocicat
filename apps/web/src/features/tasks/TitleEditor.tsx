import * as RadixDialog from "@radix-ui/react-dialog";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useT } from "../../i18n";
import { Button, Input } from "../../ui";
import { PencilIcon } from "../../ui/icons";
import { DraftChanged, type DraftGuard } from "./DraftChanged";
import styles from "./TaskDetail.module.css";

const MAX_TITLE = 200;

/**
 * The task's heading (`h1` on the page, `h2` in the side panel, where it also names the dialog),
 * with an icon button that swaps it for an input: Enter saves, Escape cancels.
 */
export function TitleEditor({
	level,
	title,
	readOnly,
	guard,
	onSave,
}: {
	level: 1 | 2;
	title: string;
	readOnly: boolean;
	/** Says when the task changed behind the open draft; the draft itself is never replaced. */
	guard: DraftGuard;
	/** Resolves true once the server accepted the change. */
	onSave(title: string): Promise<boolean>;
}) {
	const t = useT();
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(title);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const button = useRef<HTMLButtonElement>(null);
	const wasEditing = useRef(false);

	// Whatever way editing ends, focus goes back to the control that started it.
	useEffect(() => {
		if (wasEditing.current && !editing) button.current?.focus();
		wasEditing.current = editing;
	}, [editing]);

	// A draft in the open: changes of the task made by others are told, not applied.
	const { begin, end, report } = guard;
	useEffect(
		() => report("title", editing && draft !== title ? draft : null),
		[editing, draft, title, report],
	);
	useEffect(() => {
		if (!editing) return;
		begin();
		return end;
	}, [editing, begin, end]);

	function start() {
		setDraft(title);
		setError(null);
		setEditing(true);
	}

	async function save() {
		if (pending) return;
		const clean = draft.trim();
		if (clean === "") return setError(t("validation.required"));
		if (clean.length > MAX_TITLE)
			return setError(t("validation.tooLong", { max: MAX_TITLE }));
		if (clean === title) return setEditing(false);
		setError(null);
		setPending(true);
		const ok = await onSave(clean);
		setPending(false);
		if (ok) setEditing(false);
	}

	function onKeyDown(event: KeyboardEvent) {
		if (event.key === "Enter") {
			event.preventDefault();
			void save();
		} else if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			if (!pending) setEditing(false);
		}
	}

	const Heading = level === 1 ? "h1" : "h2";
	const heading = (
		<Heading className={styles.title} tabIndex={-1}>
			<span className={editing ? styles.srOnly : undefined}>{title}</span>
			{editing ? (
				<Input
					value={draft}
					disabled={pending}
					autoFocus
					autoComplete="off"
					aria-label={t("task.title.label")}
					invalid={error !== null}
					aria-describedby={error ? "title-error" : undefined}
					className={styles.titleInput}
					onChange={(e) => setDraft(e.target.value)}
					onKeyDown={onKeyDown}
				/>
			) : null}
		</Heading>
	);

	return (
		<div className={styles.titleRow}>
			{level === 2 ? (
				<RadixDialog.Title asChild>{heading}</RadixDialog.Title>
			) : (
				heading
			)}
			{editing ? null : (
				<Button
					ref={button}
					size="sm"
					variant="ghost"
					disabled={readOnly}
					aria-label={t("task.title.edit")}
					onClick={start}
				>
					<PencilIcon />
				</Button>
			)}
			{editing && guard.changed ? <DraftChanged current={title} /> : null}
			{error ? (
				<p id="title-error" role="alert" className={styles.titleError}>
					{error}
				</p>
			) : null}
		</div>
	);
}
