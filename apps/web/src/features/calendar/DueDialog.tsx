import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { type FormEvent, type RefObject, useId, useRef, useState } from "react";
import { useT } from "../../i18n";
import { Button, Dialog, Field, Input } from "../../ui";
import { FormError } from "../common/FormError";
import styles from "./Calendar.module.css";
import type { DayNames } from "./CalendarGrid";
import { moveDue } from "./calendarModel";

/**
 * "Cambiar fecha límite…": the keyboard's way to move a card. Saving closes at once (the card moves
 * as it does when dragged) and the focus follows the card to its new day.
 */
export function DueDialog({
	task,
	names,
	onClose,
	returnFocusTo,
	onSave,
}: {
	task: TaskSummaryDTO | null;
	names: DayNames;
	onClose(): void;
	returnFocusTo: RefObject<HTMLElement | null>;
	onSave(task: TaskSummaryDTO, to: string): void;
}) {
	const t = useT();
	const [value, setValue] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [shown, setShown] = useState<TaskSummaryDTO | null>(null);
	const moved = useRef<TaskSummaryDTO | null>(null);
	const open = task !== null;
	// Every opening starts from the task's own date (the title stays while the dialog closes).
	const [wasOpen, setWasOpen] = useState(false);
	if (open !== wasOpen) {
		setWasOpen(open);
		if (task) {
			setShown(task);
			setValue(task.dueDate ?? "");
			setError(null);
		}
	}
	const valid = /^\d{4}-\d{2}-\d{2}$/.test(value);
	const startMoves = task && valid ? moveDue(task, value).startDate : undefined;

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (!task) return;
		if (!valid) {
			setError(t("calendar.changeDue.required"));
			return;
		}
		moved.current = task;
		onSave(task, value);
		onClose();
	};
	const formId = useId();

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
			returnFocusTo={returnFocusTo}
			title={shown ? t("calendar.changeDue.title", { ref: shown.ref }) : ""}
			afterClose={() => {
				const task = moved.current;
				moved.current = null;
				if (task) focusCard(task.id, value);
			}}
			footer={
				<>
					<Button variant="secondary" onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button type="submit" form={formId}>
						{t("common.save")}
					</Button>
				</>
			}
		>
			<form id={formId} onSubmit={submit} noValidate>
				<FormError message={error} />
				<Field label={t("calendar.changeDue.field")}>
					<Input
						type="date"
						value={value}
						required
						onChange={(e) => setValue(e.target.value)}
					/>
				</Field>
				{startMoves ? (
					<p className={styles.meta}>
						{t("calendar.changeDue.startMoves", {
							start: names.day(startMoves),
						})}
					</p>
				) : null}
			</form>
		</Dialog>
	);
}

/**
 * After a move from the keyboard the focus follows the card: its menu in the new day, else that
 * day's "+N más", else (narrow) the day's button, else the month's heading (another month).
 */
function focusCard(taskId: string, day: string) {
	const target =
		document.querySelector<HTMLElement>(
			`td[data-day] [data-card="${taskId}"] [data-card-menu]`,
		) ??
		document.querySelector<HTMLElement>(`[data-more="${day}"]`) ??
		// A narrow screen draws no cards in the days: the day's own button.
		document.querySelector<HTMLElement>(`td[data-day="${day}"] > button`) ??
		document.querySelector<HTMLElement>("[data-calendar-month]");
	target?.focus();
}
