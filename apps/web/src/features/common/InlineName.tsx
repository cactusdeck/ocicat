import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Input } from "../../ui";
import styles from "./InlineName.module.css";

/**
 * A name edited in place: Enter (or leaving the field) saves, Escape puts the saved name back.
 * `onSave` may reject; the field then shows the saved name again and the caller shows the error.
 */
export function InlineName({
	value,
	label,
	onSave,
	maxLength,
}: {
	value: string;
	label: string;
	onSave(next: string): Promise<void>;
	maxLength: number;
}) {
	const [draft, setDraft] = useState(value);
	const saving = useRef(false);
	useEffect(() => setDraft(value), [value]);

	async function commit() {
		const next = draft.trim();
		if (saving.current) return;
		if (next === "" || next === value) {
			setDraft(value);
			return;
		}
		saving.current = true;
		try {
			await onSave(next);
		} catch {
			setDraft(value);
		} finally {
			saving.current = false;
		}
	}

	function onKeyDown(event: KeyboardEvent) {
		if (event.key === "Enter") {
			event.preventDefault();
			void commit();
		} else if (event.key === "Escape") {
			setDraft(value);
		}
	}

	return (
		<Input
			className={styles.input}
			aria-label={label}
			value={draft}
			maxLength={maxLength}
			autoComplete="off"
			onChange={(e) => setDraft(e.target.value)}
			onKeyDown={onKeyDown}
			onBlur={() => void commit()}
		/>
	);
}
