import type {
	CustomFieldDTO,
	FieldValue,
	PersonDTO,
} from "@cactusdeck/pulso-shared";
import { FIELD_NUMBER_ABS_MAX, FIELD_TEXT_MAX } from "@cactusdeck/pulso-shared";
import { useEffect, useRef, useState } from "react";
import { useT } from "../../i18n";
import { Avatar, colorVars, Field, Input, Select } from "../../ui";
import styles from "./FieldControl.module.css";

/** Radix cannot hold an empty value: "no value" travels under this name inside the select. */
const NONE = "__none__";

/** Whoever can be picked in a person field: assignable people, plus the one already chosen. */
export function pickablePeople(
	people: readonly PersonDTO[],
	current: FieldValue | undefined,
): PersonDTO[] {
	return people.filter(
		(p) =>
			p.id === current || (p.hasAccess && p.role !== "guest" && !p.disabled),
	);
}

/**
 * The control of one custom field, by its kind. Text and number keep what is being typed until the
 * person leaves the field or presses Enter, so a refresh from outside never erases it; the rest
 * save as soon as they change. `onCommit` gets the new value (null clears).
 */
export function FieldControl({
	field,
	value,
	people,
	disabled,
	onCommit,
	submitOnEnter = false,
	onValidity,
}: {
	field: CustomFieldDTO;
	value: FieldValue | undefined;
	people: readonly PersonDTO[];
	disabled: boolean;
	onCommit(value: FieldValue): void;
	/** In a form: Enter keeps its job (sending the form) after saving what was typed, unless it is not valid. */
	submitOnEnter?: boolean;
	/** Told whether what is typed can be saved (false while a number is not valid). */
	onValidity?(valid: boolean): void;
}) {
	const t = useT();
	const current = value ?? null;
	switch (field.kind) {
		case "text":
		case "number":
			return (
				<TypedInput
					field={field}
					value={current}
					disabled={disabled}
					onCommit={onCommit}
					submitOnEnter={submitOnEnter}
					{...(onValidity ? { onValidity } : {})}
				/>
			);
		case "date":
			return (
				<Field label={field.name}>
					<Input
						type="date"
						value={typeof current === "string" ? current : ""}
						disabled={disabled}
						onChange={(e) => onCommit(e.target.value || null)}
					/>
				</Field>
			);
		case "select":
			return (
				<Field label={field.name}>
					<Select
						value={typeof current === "string" ? current : NONE}
						disabled={disabled}
						onValueChange={(next) => onCommit(next === NONE ? null : next)}
						options={[
							{ value: NONE, label: t("fields.noValue") },
							...field.options.map((o) => ({
								value: o.id,
								label: o.name,
								icon: (
									<span
										className={styles.dot}
										style={colorVars(o.color)}
										aria-hidden="true"
									/>
								),
							})),
						]}
					/>
				</Field>
			);
		case "person": {
			const pickable = pickablePeople(
				people,
				typeof current === "string" ? current : undefined,
			);
			return (
				<Field label={field.name}>
					<Select
						value={typeof current === "string" ? current : NONE}
						disabled={disabled}
						onValueChange={(next) => onCommit(next === NONE ? null : next)}
						options={[
							{ value: NONE, label: t("fields.noPerson") },
							...pickable.map((p) => ({
								value: p.id,
								label: p.name,
								icon: (
									<Avatar
										name={p.name}
										src={p.avatarUrl}
										size="sm"
										decorative
										agent={p.kind === "agent"}
										color={p.avatarColor}
									/>
								),
							})),
						]}
					/>
				</Field>
			);
		}
	}
}

function TypedInput({
	field,
	value,
	disabled,
	onCommit,
	submitOnEnter,
	onValidity,
}: {
	field: CustomFieldDTO;
	value: FieldValue;
	disabled: boolean;
	onCommit(value: FieldValue): void;
	submitOnEnter: boolean;
	onValidity?(valid: boolean): void;
}) {
	const t = useT();
	const isNumber = field.kind === "number";
	const [draft, setDraft] = useState<string | null>(null);
	const [error, setError] = useState<string | undefined>();
	const shown = value === null ? "" : String(value);
	// A control that goes away (folded under "Más campos", field deleted) takes its draft with it.
	const report = useRef(onValidity);
	report.current = onValidity;
	useEffect(() => () => report.current?.(true), []);

	function saved(next: FieldValue | undefined) {
		setDraft(null);
		setError(undefined);
		onValidity?.(true);
		if (next !== undefined) onCommit(next);
	}

	/** Saves what was typed; false (keeping it on screen, with the reason) when it is not valid. */
	function commit(): boolean {
		if (draft === null) return true;
		const text = draft.trim();
		if (!isNumber) {
			saved(text === shown ? undefined : text === "" ? null : text);
			return true;
		}
		if (text === "") {
			saved(value === null ? undefined : null);
			return true;
		}
		const n = Number(text);
		if (!Number.isFinite(n) || Math.abs(n) > FIELD_NUMBER_ABS_MAX) {
			setError(t("fields.number.invalid"));
			onValidity?.(false);
			return false;
		}
		saved(n === value ? undefined : n);
		return true;
	}

	return (
		<Field label={field.name} error={error}>
			<Input
				type={isNumber ? "number" : "text"}
				{...(isNumber ? { inputMode: "decimal" as const, step: "any" } : {})}
				{...(isNumber ? {} : { maxLength: FIELD_TEXT_MAX })}
				autoComplete="off"
				value={draft ?? shown}
				disabled={disabled}
				onChange={(e) => setDraft(e.target.value)}
				onBlur={commit}
				onKeyDown={(e) => {
					if (e.key === "Enter") {
						// A number that is not valid never sends the form without it.
						if (!commit() || !submitOnEnter) e.preventDefault();
					}
				}}
			/>
		</Field>
	);
}
