import { useState } from "react";
import { useT } from "../../i18n";
import { Field, Input } from "../../ui";

const MAX_ESTIMATE = 100;

/** The estimate of a task: a whole number from 0 to 100, taken when the person leaves the box or presses Enter. */
export function EstimateField({
	value,
	readOnly,
	onChange,
}: {
	value: number | null;
	readOnly: boolean;
	onChange(value: number | null): void;
}) {
	const t = useT();
	const [draft, setDraft] = useState<string | null>(null);
	const [error, setError] = useState<string | undefined>();

	function commit() {
		if (draft === null) return;
		const text = draft.trim();
		setDraft(null);
		if (text === "") {
			setError(undefined);
			if (value !== null) onChange(null);
			return;
		}
		const n = Number(text);
		if (!Number.isInteger(n) || n < 0 || n > MAX_ESTIMATE) {
			return setError(t("task.estimate.invalid", { max: MAX_ESTIMATE }));
		}
		setError(undefined);
		if (n !== value) onChange(n);
	}

	return (
		<Field label={t("task.estimate")} error={error}>
			<Input
				type="number"
				inputMode="numeric"
				min={0}
				max={MAX_ESTIMATE}
				step={1}
				value={draft ?? (value === null ? "" : String(value))}
				disabled={readOnly}
				onChange={(e) => setDraft(e.target.value)}
				onBlur={commit}
				onKeyDown={(e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						commit();
					}
				}}
			/>
		</Field>
	);
}
