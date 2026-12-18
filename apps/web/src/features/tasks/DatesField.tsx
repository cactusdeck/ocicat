import {
	type KeyboardEvent,
	type ReactNode,
	useId,
	useRef,
	useState,
} from "react";
import { useLocale, useT } from "../../i18n";
import { Field, Input, Popover, useFieldControl } from "../../ui";
import { CalendarIcon, ChevronDownIcon } from "../../ui/icons";
import { keysOf } from "../palette/shortcuts";
import styles from "./Tasks.module.css";
import { formatCalendarDate } from "./taskDates";

export interface DatesPatch {
	startDate?: string | null;
	dueDate?: string | null;
}

/**
 * The start and due dates of a task in one control: closed it shows the range, open it holds a
 * native date input for each. A start after the due is refused with a message and nothing is sent.
 * The keyboard (↓, or the `d` shortcut) opens it on the due date; a click, on the start.
 */
export function DatesField({
	start,
	due,
	readOnly,
	onChange,
	shortcut = true,
}: {
	start: string | null;
	due: string | null;
	readOnly: boolean;
	onChange(patch: DatesPatch): void;
	/** Shows and declares the `d` key (false where it does not reach the control: a task being created). */
	shortcut?: boolean;
}) {
	const t = useT();
	const { locale } = useLocale();
	const valueId = useId();
	const [open, setOpen] = useState(false);
	const [draft, setDraft] = useState({ start, due });
	const [invalid, setInvalid] = useState(false);
	const dueInput = useRef<HTMLInputElement>(null);
	const toDue = useRef(false);

	function show(next: boolean) {
		if (next) {
			setDraft({ start, due });
			setInvalid(false);
		} else toDue.current = false;
		setOpen(next);
	}

	function onTriggerKeyDown(event: KeyboardEvent) {
		if (event.key !== "ArrowDown" || readOnly) return;
		event.preventDefault();
		toDue.current = true;
		show(true);
	}

	function change(next: { start: string | null; due: string | null }) {
		setDraft(next);
		if (next.start !== null && next.due !== null && next.start > next.due) {
			setInvalid(true);
			return;
		}
		setInvalid(false);
		const patch: DatesPatch = {};
		if (next.start !== start) patch.startDate = next.start;
		if (next.due !== due) patch.dueDate = next.due;
		if (Object.keys(patch).length > 0) onChange(patch);
	}

	const day = (value: string) => formatCalendarDate(value, locale);
	const summary =
		start !== null && due !== null
			? t("task.dates.range", { start: day(start), due: day(due) })
			: start !== null
				? t("task.dates.from", { start: day(start) })
				: due !== null
					? t("task.dates.until", { due: day(due) })
					: t("task.dates.none");

	return (
		<div data-property="due">
			<Field
				label={t("task.dates")}
				{...(shortcut ? { shortcut: keysOf("due") } : {})}
			>
				<DatesTrigger
					valueId={valueId}
					summary={summary}
					empty={start === null && due === null}
					open={open}
					readOnly={readOnly}
					onOpenChange={show}
					onKeyDown={onTriggerKeyDown}
					onOpenAutoFocus={(event) => {
						if (!toDue.current) return;
						event.preventDefault();
						dueInput.current?.focus();
					}}
				>
					<div className={styles.datesPanel}>
						<Field label={t("task.startDate")}>
							<Input
								type="date"
								value={draft.start ?? ""}
								onChange={(e) =>
									change({ ...draft, start: e.target.value || null })
								}
							/>
						</Field>
						<Field
							label={t("task.dueDate")}
							error={invalid ? t("task.dates.invalid") : undefined}
						>
							<Input
								ref={dueInput}
								type="date"
								value={draft.due ?? ""}
								onChange={(e) =>
									change({ ...draft, due: e.target.value || null })
								}
							/>
						</Field>
					</div>
				</DatesTrigger>
			</Field>
		</div>
	);
}

/** The closed control: the range after a calendar, inside its Field (which names it). */
function DatesTrigger({
	valueId,
	summary,
	empty,
	open,
	readOnly,
	onOpenChange,
	onKeyDown,
	onOpenAutoFocus,
	children,
}: {
	valueId: string;
	summary: string;
	empty: boolean;
	open: boolean;
	readOnly: boolean;
	onOpenChange(open: boolean): void;
	onKeyDown(event: KeyboardEvent): void;
	onOpenAutoFocus(event: Event): void;
	children: ReactNode;
}) {
	const t = useT();
	const field = useFieldControl();
	return (
		<Popover
			aria-label={t("task.dates")}
			open={open}
			onOpenChange={onOpenChange}
			onOpenAutoFocus={onOpenAutoFocus}
			trigger={
				<button
					type="button"
					id={field.id}
					className={styles.datesTrigger}
					disabled={readOnly}
					aria-keyshortcuts={field.keyShortcuts}
					aria-describedby={valueId}
					onKeyDown={onKeyDown}
				>
					<CalendarIcon size={14} className={styles.datesIcon} />
					<span
						id={valueId}
						className={styles.datesValue}
						data-empty={empty || undefined}
					>
						{summary}
					</span>
					<ChevronDownIcon className={styles.datesIcon} />
				</button>
			}
		>
			{children}
		</Popover>
	);
}
