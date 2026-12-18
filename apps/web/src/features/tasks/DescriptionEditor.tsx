import type { PersonDTO } from "@ocicat/shared";
import {
	type ClipboardEvent,
	type DragEvent,
	type KeyboardEvent,
	type ReactNode,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import { Notice } from "../common/Notice";
import frame from "./DescriptionEditor.module.css";
import { DraftChanged, type DraftGuard } from "./DraftChanged";
import { useEditorModule } from "./editor/load";
import { AttachIcon, MarkdownIcon } from "./editor/toolbarIcons";
import styles from "./TaskDetail.module.css";

/** A file name as Markdown link text: brackets, parentheses and backslashes cannot end it early. */
const linkText = (name: string) => name.replace(/[\\[\]()]/g, "\\$&");

/** Same limit as the server (`ATTACHMENT_MAX_BYTES`); duplicated so the shared runtime stays out of this chunk. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/** The visual editor, or the Markdown source. */
export type DescriptionMode = "rich" | "markdown";

/** Thrown to the visual editor for a file that was refused here (the person was told already). */
class UploadRefused extends Error {}

/**
 * The description being edited: visually (the default) or as Markdown, with the switch always there.
 * A description the visual editor would write back differently opens as Markdown with a note, so it
 * is never rewritten behind the person's back. Pasting, dropping or attaching a file uploads it.
 * `use: "draft"` (a task being created) has no Save/Cancel and leaves Ctrl/⌘+Enter and Escape alone.
 */
export function DescriptionEditor({
	initial,
	current,
	guard,
	people,
	onSave,
	onCancel,
	onUpload,
	onChange,
	use = "edit",
}: {
	/** The text the draft started from; later changes of the task never replace the draft. */
	initial: string;
	/** What the task says now (it can differ from `initial` when somebody else changed it). */
	current: string;
	guard: DraftGuard;
	people: ReadonlyMap<string, PersonDTO>;
	/** Resolves true once the server accepted the change. */
	onSave(text: string): Promise<boolean>;
	onCancel(): void;
	onUpload(file: File, name: string): Promise<{ url: string }>;
	/** Every change of the draft (for a form that saves it with something else). */
	onChange?(text: string): void;
	use?: "edit" | "draft";
}) {
	const t = useT();
	const toast = useToast();
	const editorModule = useEditorModule();
	const loaded = editorModule.module;
	const [draft, setDraft] = useState(initial);
	const latestDraft = useRef(initial);
	const [chosen, setChosen] = useState(null as DescriptionMode | null);
	const [pending, setPending] = useState(false);
	const [uploading, setUploading] = useState(0);
	const box = useRef<HTMLDivElement>(null);
	const area = useRef<HTMLTextAreaElement>(null);
	const picker = useRef<HTMLInputElement>(null);
	const busy = pending || uploading > 0;
	const { begin, end, report } = guard;

	// Decided once the editor is here: only what it gives back unchanged opens in it.
	const sourceOnly = useMemo(
		() => (loaded ? !loaded.roundTrips(initial) : false),
		[loaded, initial],
	);
	const mode: DescriptionMode | null = editorModule.failed
		? "markdown"
		: (chosen ?? (loaded ? (sourceOnly ? "markdown" : "rich") : null));

	useEffect(
		() => report("description", draft === initial ? null : draft),
		[draft, initial, report],
	);
	useEffect(() => {
		begin();
		return end;
	}, [begin, end]);
	// The text takes the focus when it can be typed in (the visual editor focuses itself). A task
	// being created keeps it on its title until the person turns to the description.
	const takeFocus = use === "edit" || chosen !== null;
	useEffect(() => {
		if (mode === "markdown" && takeFocus) area.current?.focus();
	}, [mode, takeFocus]);

	function change(next: string | ((text: string) => string)) {
		const text = typeof next === "function" ? next(latestDraft.current) : next;
		latestDraft.current = text;
		setDraft(text);
		onChange?.(text);
	}

	function focusText() {
		const text = box.current?.querySelector(
			"textarea, [contenteditable='true']",
		) as HTMLElement | null | undefined;
		text?.focus();
	}

	async function save() {
		if (busy) return;
		setPending(true);
		const ok = await onSave(latestDraft.current);
		setPending(false);
		if (!ok) focusText();
	}

	function onKeyDown(event: KeyboardEvent) {
		// Keys from the link panel (in a portal) are the panel's own.
		if (!event.currentTarget.contains(event.target as Node)) return;
		if (use === "draft") return;
		if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
			event.preventDefault();
			void save();
		}
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			if (!pending) onCancel();
		}
	}

	/** Size check, the count of uploads in flight and the error toast, for both modes. */
	async function upload(file: File, name: string) {
		if (file.size > MAX_UPLOAD_BYTES) {
			toast.show({ title: t("task.upload.tooBig", { name }), tone: "error" });
			throw new UploadRefused();
		}
		setUploading((n) => n + 1);
		try {
			return await onUpload(file, name);
		} catch (error) {
			toast.show({
				title: error instanceof Error ? error.message : t("errors.generic"),
				tone: "error",
			});
			throw error;
		} finally {
			setUploading((n) => n - 1);
		}
	}

	/** Markdown mode: "Subiendo…" at the cursor, then the file's Markdown in its place. */
	async function uploadAt(file: File, at: { start: number; end: number }) {
		const name = file.name || t("task.description.pastedImage");
		if (file.size > MAX_UPLOAD_BYTES) {
			toast.show({ title: t("task.upload.tooBig", { name }), tone: "error" });
			return;
		}
		const marker = t("task.description.uploading", { name });
		change((text) => text.slice(0, at.start) + marker + text.slice(at.end));
		const image = file.type.startsWith("image/") ? "!" : "";
		try {
			const { url } = await upload(file, name);
			// A function replacer: a name like `a$&b` must not be read as a replacement pattern.
			change((text) =>
				text.replace(marker, () => `${image}[${linkText(name)}](${url})`),
			);
		} catch {
			change((text) => text.replace(marker, () => ""));
		}
	}

	function uploadAtCursor(files: File[]) {
		const field = area.current;
		let at = {
			start: field?.selectionStart ?? latestDraft.current.length,
			end: field?.selectionEnd ?? latestDraft.current.length,
		};
		for (const file of files) {
			void uploadAt(file, at);
			// Several files at once go one after another at the same spot.
			at = { start: at.start, end: at.start };
		}
	}

	function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
		const images = [...event.clipboardData.files].filter((f) =>
			f.type.startsWith("image/"),
		);
		if (images.length === 0) return;
		event.preventDefault();
		uploadAtCursor(images);
	}

	function onDrop(event: DragEvent<HTMLTextAreaElement>) {
		const images = [...event.dataTransfer.files].filter((f) =>
			f.type.startsWith("image/"),
		);
		if (images.length === 0) return;
		event.preventDefault();
		uploadAtCursor(images);
	}

	// One toggle, always at the right of the bar: pressed, the text is the Markdown source.
	const modeSwitch =
		mode === null || editorModule.failed ? null : (
			<button
				type="button"
				className={frame.modeToggle}
				aria-pressed={mode === "markdown"}
				onClick={() => setChosen(mode === "markdown" ? "rich" : "markdown")}
			>
				<MarkdownIcon />
				{t("task.description.markdown")}
			</button>
		);

	let body: ReactNode;
	if (mode === "rich" && loaded) {
		body = (
			<loaded.RichEditor
				initial={draft}
				people={people}
				readOnly={pending}
				onChange={change}
				onUpload={(file, name) => upload(file, name)}
				unnamed={t("task.description.pastedImage")}
				uploadingText={(name) => t("task.description.uploading", { name })}
				autoFocus={takeFocus}
				end={modeSwitch}
			/>
		);
	} else {
		const ready = mode === "markdown";
		body = (
			<>
				<div className={frame.bar}>
					<div className={frame.tools}>
						{ready ? (
							<button
								type="button"
								className={frame.tool}
								aria-label={t("editor.attach")}
								title={t("editor.attach")}
								disabled={pending}
								onClick={() => picker.current?.click()}
							>
								<AttachIcon />
							</button>
						) : null}
					</div>
					{modeSwitch}
				</div>
				<textarea
					ref={area}
					className={frame.source}
					rows={10}
					value={draft}
					// While the visual editor loads, the text is there to read, not yet to change.
					readOnly={!ready || pending}
					spellCheck={ready}
					aria-label={t("task.description")}
					onChange={(e) => change(e.target.value)}
					onPaste={onPaste}
					onDrop={onDrop}
				/>
				<input
					ref={picker}
					type="file"
					multiple
					hidden
					tabIndex={-1}
					onChange={(event) => {
						const files = [...(event.target.files ?? [])];
						event.target.value = "";
						if (files.length > 0) uploadAtCursor(files);
					}}
				/>
			</>
		);
	}

	return (
		<div className={styles.descEditor}>
			{sourceOnly ? (
				<div className={frame.note}>
					<Notice>{t("task.description.sourceNote")}</Notice>
				</div>
			) : null}
			{/* biome-ignore lint/a11y/noStaticElementInteractions: Ctrl/⌘+Enter and Escape from the text inside */}
			<div ref={box} className={frame.frame} onKeyDown={onKeyDown}>
				{body}
			</div>
			{guard.changed ? <DraftChanged current={current} /> : null}
			<p className={styles.hint}>{t("task.description.hint")}</p>
			{use === "edit" ? (
				<div className={styles.actions}>
					<Button onClick={onCancel} disabled={pending}>
						{t("common.cancel")}
					</Button>
					<Button
						variant="primary"
						loading={pending}
						disabled={busy}
						onClick={() => void save()}
					>
						{t("task.description.save")}
					</Button>
				</div>
			) : null}
		</div>
	);
}
