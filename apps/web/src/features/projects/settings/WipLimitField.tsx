import { WIP_LIMIT_MAX, WipLimit } from "@cactusdeck/pulso-shared";
import { useState } from "react";
import { useT } from "../../../i18n";
import { Input } from "../../../ui";
import styles from "./ProjectSettings.module.css";

/**
 * The WIP limit of one status: a number from 1 to 999, empty for no limit. It is saved when the box
 * loses focus or Enter is pressed, and only when the value changed. Whatever is refused (here or by
 * the server) puts the saved value back.
 */
export function WipLimitField({
	name,
	value,
	onSave,
	onInvalid,
}: {
	name: string;
	value: number | null;
	/** Saves the limit; rejects when the server refuses it (the page shows why). */
	onSave(limit: number | null): Promise<unknown>;
	/** Tells the page that what was typed is not a limit (null once it is fine again). */
	onInvalid(message: string | null): void;
}) {
	const t = useT();
	// A new key redraws the box with the saved value after a refusal.
	const [attempt, setAttempt] = useState(0);

	async function commit(raw: string) {
		const text = raw.trim();
		const next = text === "" ? null : Number(text);
		if (next === value) return onInvalid(null);
		if (next !== null && !WipLimit.safeParse(next).success)
			return onInvalid(t("statuses.wipInvalid", { max: WIP_LIMIT_MAX }));
		onInvalid(null);
		try {
			await onSave(next);
		} catch {
			setAttempt((n) => n + 1);
		}
	}

	return (
		<Input
			key={`${attempt}:${value ?? ""}`}
			className={styles.wip}
			type="number"
			inputMode="numeric"
			min={1}
			max={WIP_LIMIT_MAX}
			step={1}
			defaultValue={value ?? ""}
			placeholder={t("statuses.wipPlaceholder")}
			aria-label={t("statuses.wipOf", { name })}
			onBlur={(e) => void commit(e.currentTarget.value)}
			onKeyDown={(e) => {
				if (e.key === "Enter") e.currentTarget.blur();
			}}
		/>
	);
}
