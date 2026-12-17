import { type DragEvent, type Ref, useRef, useState } from "react";
import { useT } from "../../i18n";
import { Button } from "../../ui";
import styles from "./AttachmentDropZone.module.css";
import { UploadIcon } from "./sheetIcons";

const carriesFiles = (event: DragEvent) =>
	[...event.dataTransfer.types].includes("Files");

/**
 * Where files are dropped to attach them, with a button that opens the file chooser. It hands the
 * files over in the order they came; the caller uploads them and says which ones it refused (a file
 * too big is named, never dropped in silence).
 */
export function AttachmentDropZone({
	onFiles,
	disabled = false,
	busy = false,
	buttonRef,
}: {
	onFiles(files: File[]): void;
	disabled?: boolean;
	/** Files are on their way: the button says so and takes no more for now. */
	busy?: boolean;
	buttonRef?: Ref<HTMLButtonElement>;
}) {
	const t = useT();
	const picker = useRef<HTMLInputElement>(null);
	// Entering a child fires enter before the parent's leave: count, so the highlight does not flicker.
	const depth = useRef(0);
	const [over, setOver] = useState(false);
	const off = disabled || busy;

	function onDragEnter(event: DragEvent) {
		if (!carriesFiles(event)) return;
		event.preventDefault();
		depth.current++;
		if (!off) setOver(true);
	}
	function onDragOver(event: DragEvent) {
		if (!carriesFiles(event)) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = off ? "none" : "copy";
	}
	function onDragLeave(event: DragEvent) {
		if (!carriesFiles(event)) return;
		depth.current = Math.max(0, depth.current - 1);
		if (depth.current === 0) setOver(false);
	}
	function onDrop(event: DragEvent) {
		if (!carriesFiles(event)) return;
		event.preventDefault();
		depth.current = 0;
		setOver(false);
		const files = [...event.dataTransfer.files];
		if (!off && files.length > 0) onFiles(files);
	}

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: dropping is a pointer extra; the button inside does the same from the keyboard
		<div
			className={styles.zone}
			data-over={over || undefined}
			data-testid="attachment-drop"
			onDragEnter={onDragEnter}
			onDragOver={onDragOver}
			onDragLeave={onDragLeave}
			onDrop={onDrop}
		>
			<UploadIcon className={styles.icon} aria-hidden="true" />
			<span className={styles.text}>{t("task.attachments.drop")}</span>
			<Button
				ref={buttonRef}
				size="sm"
				loading={busy}
				disabled={disabled}
				className={styles.choose}
				onClick={() => picker.current?.click()}
			>
				{t("task.attachments.choose")}
			</Button>
			<input
				ref={picker}
				type="file"
				multiple
				hidden
				tabIndex={-1}
				aria-hidden="true"
				data-testid="attachment-input"
				onChange={(event) => {
					const files = [...(event.target.files ?? [])];
					event.target.value = "";
					if (files.length > 0) onFiles(files);
				}}
			/>
		</div>
	);
}
