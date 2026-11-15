import {
	type ColorName,
	normalizeHex,
	PALETTE,
} from "@cactusdeck/pulso-shared";
import { useT } from "../../i18n";
import { Field, Input } from "../../ui";
import { CheckIcon } from "../../ui/icons";
import { COLOR_OPTIONS } from "../../ui/options";
import { useRadioKeys } from "../../ui/useRadioKeys";
import styles from "./Appearance.module.css";

export interface AccentFieldProps {
	/** What is in the text box (it may be half-typed). */
	text: string;
	/** The color the preview shows: the last valid one, or the installation's while a space inherits. */
	accent: string;
	/** A space may leave it empty to inherit; the installation may not. */
	inheritedFrom?: string | undefined;
	error?: string | undefined;
	onTextChange(text: string): void;
}

const SUGGESTIONS = COLOR_OPTIONS.map((name) => ({
	name,
	hex: PALETTE.light[name as ColorName].color,
}));

/** Color picker, hex box and the twelve palette colors as suggestions; all three say the same thing. */
export function AccentField({
	text,
	accent,
	inheritedFrom,
	error,
	onTextChange,
}: AccentFieldProps) {
	const t = useT();
	const chosen =
		SUGGESTIONS.find((s) => s.hex === normalizeHex(text))?.name ?? null;
	const { group, onKeyDown } = useRadioKeys(
		COLOR_OPTIONS,
		chosen ?? COLOR_OPTIONS[0],
		(name) => onTextChange(PALETTE.light[name].color),
	);
	return (
		<div className={styles.accent}>
			<Field
				label={t("appearance.accent")}
				error={error}
				hint={
					inheritedFrom !== undefined && text === ""
						? t("appearance.accent.inherited")
						: t("appearance.accent.hint")
				}
			>
				<div className={styles.accentRow}>
					<input
						type="color"
						className={styles.colorInput}
						aria-label={t("appearance.accent.picker")}
						value={accent}
						onChange={(e) => onTextChange(e.target.value)}
					/>
					<Input
						name="accent"
						className={styles.hexInput}
						value={text}
						placeholder={inheritedFrom}
						autoCapitalize="none"
						autoComplete="off"
						spellCheck={false}
						onChange={(e) => onTextChange(e.target.value.trim())}
					/>
				</div>
			</Field>
			<div
				ref={group}
				role="radiogroup"
				aria-label={t("appearance.accent.suggestions")}
				className={styles.suggestions}
				onKeyDown={onKeyDown}
			>
				{SUGGESTIONS.map(({ name, hex }) => {
					const checked = name === chosen;
					return (
						// biome-ignore lint/a11y/useSemanticElements: a swatch button in a roving-tabindex radiogroup (native radios cannot be styled as swatches)
						<button
							key={name}
							type="button"
							role="radio"
							aria-checked={checked}
							aria-label={`${t(`color.${name}`)} ${hex}`}
							title={`${t(`color.${name}`)} ${hex}`}
							tabIndex={(chosen ?? COLOR_OPTIONS[0]) === name ? 0 : -1}
							className={styles.suggestion}
							style={{ background: hex }}
							onClick={() => onTextChange(hex)}
						>
							{checked ? <CheckIcon size={14} strokeWidth={2} /> : null}
						</button>
					);
				})}
			</div>
		</div>
	);
}
