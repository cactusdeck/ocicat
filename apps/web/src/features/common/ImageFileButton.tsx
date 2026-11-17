import type { ChangeEvent } from "react";
import { useT } from "../../i18n";
import { useFieldControl } from "../../ui";
import styles from "./ImageFileButton.module.css";
import { checkImageFile, type ImageFileProblem } from "./imageFile";
import { describeError } from "./validation";

export interface ImageFileButtonProps {
	/** The button's text ("Elegir archivo", "Cambiar", "Subiendo…"). */
	text: string;
	/** While true the button is dimmed and takes no file. */
	busy: boolean;
	/** The server's rules: largest size and the types allowed (by their bytes). */
	maxBytes: number;
	types: readonly string[];
	/** What to say when the file is refused here, or cannot be read. */
	messages: Record<ImageFileProblem | "readError", string>;
	/** A message for the field (null clears it): a refusal here or the server's answer. */
	onProblem(message: string | null): void;
	/** Sends a file that passed the checks; a rejection is shown through `onProblem`. */
	onFile(file: File): Promise<void>;
}

/**
 * An image chooser for a `Field`: the label is the button and the real input sits inside it,
 * invisible but focusable. The file is checked (size, type by its bytes) before `onFile` runs, and
 * the same file can be chosen again.
 */
export function ImageFileButton({
	text,
	busy,
	maxBytes,
	types,
	messages,
	onProblem,
	onFile,
}: ImageFileButtonProps) {
	const t = useT();
	const control = useFieldControl();

	async function onChange(event: ChangeEvent<HTMLInputElement>) {
		const input = event.target;
		const file = input.files?.[0];
		// Choosing the same file again must fire a change.
		input.value = "";
		if (!file) return;
		onProblem(null);
		let rejected: ImageFileProblem | null;
		try {
			rejected = await checkImageFile(file, { maxBytes, types });
		} catch {
			return onProblem(messages.readError);
		}
		if (rejected) return onProblem(messages[rejected]);
		try {
			await onFile(file);
		} catch (error) {
			onProblem(describeError(error).form ?? t("errors.generic"));
		}
	}

	return (
		<label className={styles.button} data-busy={busy || undefined}>
			<span>{text}</span>
			<input
				type="file"
				id={control.id}
				className={styles.input}
				accept={types.join(",")}
				disabled={busy}
				aria-describedby={control.describedBy}
				aria-invalid={control.invalid || undefined}
				onChange={(e) => void onChange(e)}
			/>
		</label>
	);
}
