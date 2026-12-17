import {
	type KeyboardEvent,
	type ReactNode,
	useId,
	useRef,
	useState,
} from "react";
import { useFieldControl } from "./Field";
import { ChevronDownIcon } from "./icons";
import styles from "./MultiPicker.module.css";
import { Popover } from "./Popover";

export interface MultiPickerItem {
	id: string;
	label: string;
	/** A quieter second line of text, such as an email. */
	hint?: string;
	/** Something drawn before the label, such as an avatar (decorative). */
	leading?: ReactNode;
}

export interface MultiPickerProps {
	items: MultiPickerItem[];
	selected: string[];
	onToggle(id: string, on: boolean): void;
	/** Names the control and the panel; shown as the placeholder while nothing is picked. */
	label: string;
	filterPlaceholder: string;
	/** Shown when the filter matches nothing. */
	emptyText: string;
	/** The trigger cannot open the panel. */
	disabled?: boolean;
	/** At most this many can be picked: once reached, the rest cannot be added (removing still works). */
	max?: number | undefined;
	/** Says why the rest are disabled; shown at the top of the panel while the limit is reached. */
	maxText?: string | undefined;
}

/** The closed control shows at most this many marks, then "+N". */
const MAX_MARKS = 4;

const plain = (s: string) =>
	s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * Several choices from a list: a button that opens a panel with a text filter and a checkbox per
 * item. ↓ from the filter enters the list, ↑/↓ move between rows, Space toggles, Esc closes. Closed,
 * it shows the picked items' marks (avatars stacked, label dots) when every one has a mark, and
 * their names otherwise.
 */
export function MultiPicker({
	items,
	selected,
	onToggle,
	label,
	filterPlaceholder,
	emptyText,
	disabled = false,
	max,
	maxText,
}: MultiPickerProps) {
	const field = useFieldControl();
	const summaryId = useId();
	const panel = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const needle = plain(query.trim());
	const shown = items.filter(
		(item) =>
			needle === "" ||
			plain(`${item.label} ${item.hint ?? ""}`).includes(needle),
	);
	const picked = items.filter((item) => selected.includes(item.id));
	// Picked items that all have a mark show the marks; their names stay for assistive tech.
	const marked =
		picked.length > 0 && picked.every((item) => item.leading != null);
	const names = picked.map((item) => item.label).join(", ");
	const full = max !== undefined && selected.length >= max;

	function onKeyDown(event: KeyboardEvent) {
		const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
		if (step === undefined) return;
		const stops = [
			...(panel.current?.querySelectorAll<HTMLElement>(
				"input[type='text'], input[type='checkbox']:not(:disabled)",
			) ?? []),
		];
		const at = stops.indexOf(document.activeElement as HTMLElement);
		const next = stops[at + step];
		event.preventDefault();
		next?.focus();
	}

	return (
		<Popover
			aria-label={label}
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				setQuery("");
			}}
			trigger={
				<button
					type="button"
					id={field.id}
					disabled={disabled}
					aria-keyshortcuts={field.keyShortcuts}
					className={styles.trigger}
					// Marks alone do not say which: the names show on hover.
					title={marked ? names : undefined}
					aria-describedby={
						[summaryId, field.describedBy].filter(Boolean).join(" ") ||
						undefined
					}
				>
					{picked.length === 0 ? null : (
						<span className={styles.srOnly}>{label}: </span>
					)}
					{marked ? (
						<span className={styles.marks} aria-hidden="true">
							{picked.slice(0, MAX_MARKS).map((item) => (
								<span key={item.id} className={styles.mark}>
									{item.leading}
								</span>
							))}
							{picked.length > MAX_MARKS ? (
								<span className={styles.more}>
									+{picked.length - MAX_MARKS}
								</span>
							) : null}
						</span>
					) : null}
					<span
						id={summaryId}
						className={marked ? styles.srOnly : styles.summary}
						data-empty={picked.length === 0 || undefined}
					>
						{picked.length === 0 ? label : names}
					</span>
					<ChevronDownIcon />
				</button>
			}
		>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: arrow keys only move focus between real controls */}
			<div ref={panel} onKeyDown={onKeyDown}>
				<div className={styles.filter}>
					<input
						type="text"
						className={styles.filterInput}
						value={query}
						placeholder={filterPlaceholder}
						aria-label={filterPlaceholder}
						autoComplete="off"
						onChange={(e) => setQuery(e.target.value)}
					/>
				</div>
				{full && maxText ? <p className={styles.limit}>{maxText}</p> : null}
				{shown.length === 0 ? (
					<p className={styles.empty}>{emptyText}</p>
				) : (
					<div className={styles.list}>
						{shown.map((item) => (
							<label key={item.id} className={styles.row}>
								<input
									type="checkbox"
									className={styles.box}
									checked={selected.includes(item.id)}
									disabled={full && !selected.includes(item.id)}
									onChange={(e) => onToggle(item.id, e.target.checked)}
								/>
								{item.leading}
								<span className={styles.text}>{item.label}</span>
								{item.hint ? (
									<>
										{" "}
										<span className={styles.hint}>{item.hint}</span>
									</>
								) : null}
							</label>
						))}
					</div>
				)}
			</div>
		</Popover>
	);
}
