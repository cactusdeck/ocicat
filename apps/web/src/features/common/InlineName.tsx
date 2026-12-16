import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Input } from "../../ui";
import styles from "./InlineName.module.css";

/**
 * A name edited in place: Enter (or leaving the field) saves, Escape puts the saved name back.
 * `onSave` may reject; the field then shows the saved name again and the caller shows the error.
 * With `onDone` the field is a passing one (a heading being renamed): it starts focused with the
 * name selected, and says when the edit is over (saved, refused, unchanged or cancelled).
 */
export function InlineName({
	value,
	label,
	onSave,
	maxLength,
	onDone,
	className,
}: {
	value: string;
	label: string;
	onSave(next: string): Promise<void>;
	maxLength: number;
	onDone?: () => void;
	className?: string;
}) {
	const [draft, setDraft] = useState(value);
	const saving = useRef(false);
	const cancelled = useRef(false);
	const ref = useRef<HTMLInputElement>(null);
	// A passing field starts with the name selected, ready to be typed over.
	// biome-ignore lint/correctness/useExhaustiveDependencies: only when it appears
	useEffect(() => {
		if (!onDone) return;
		ref.current?.focus();
		ref.current?.select();
	}, []);
	useEffect(() => setDraft(value), [value]);

	async function commit() {
		const next = draft.trim();
		if (saving.current) return;
		if (next === "" || next === value) {
			setDraft(value);
			onDone?.();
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
		onDone?.();
	}

	function onKeyDown(event: KeyboardEvent) {
		if (event.key === "Enter") {
			event.preventDefault();
			void commit();
		} else if (event.key === "Escape") {
			setDraft(value);
			if (onDone) {
				// Leaving would save what is typed: the name is put back first.
				event.preventDefault();
				cancelled.current = true;
				onDone();
			}
		}
	}

	return (
		<Input
			ref={ref}
			className={className ?? styles.input}
			aria-label={label}
			value={draft}
			maxLength={maxLength}
			autoComplete="off"
			onChange={(e) => setDraft(e.target.value)}
			onKeyDown={onKeyDown}
			onBlur={() => {
				if (!cancelled.current) void commit();
			}}
		/>
	);
}
