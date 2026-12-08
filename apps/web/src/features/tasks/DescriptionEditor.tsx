import type { AttachmentDTO, PersonDTO } from "@cactusdeck/pulso-shared";
import {
	type ClipboardEvent,
	type KeyboardEvent,
	useEffect,
	useRef,
	useState,
} from "react";
import { useT } from "../../i18n";
import { Button, Tabs, Textarea, useToast } from "../../ui";
import { DraftChanged, type DraftGuard } from "./DraftChanged";
import { MarkdownView } from "./MarkdownView";
import styles from "./TaskDetail.module.css";

/** A file name as Markdown link text: brackets, parentheses and backslashes cannot end it early. */
const linkText = (name: string) => name.replace(/[\\[\]()]/g, "\\$&");

/** Same limit as the server (`ATTACHMENT_MAX_BYTES`); duplicated so the shared runtime stays out of this chunk. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/** Write / preview tabs for the description. Pasting an image uploads it and writes its Markdown. */
export function DescriptionEditor({
	initial,
	current,
	guard,
	people,
	onSave,
	onCancel,
	onUpload,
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
	onUpload(file: File, name: string): Promise<AttachmentDTO>;
}) {
	const t = useT();
	const toast = useToast();
	const [mode, setMode] = useState("write");
	const [draft, setDraft] = useState(initial);
	const [pending, setPending] = useState(false);
	const [uploading, setUploading] = useState(0);
	const area = useRef<HTMLTextAreaElement>(null);
	const busy = pending || uploading > 0;
	const { begin, end, report } = guard;
	useEffect(
		() => report("description", draft === initial ? null : draft),
		[draft, initial, report],
	);
	useEffect(() => {
		begin();
		return end;
	}, [begin, end]);

	async function save() {
		if (busy) return;
		setPending(true);
		const ok = await onSave(draft);
		setPending(false);
		if (!ok) area.current?.focus();
	}

	function onKeyDown(event: KeyboardEvent) {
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

	async function uploadOne(file: File, at: { start: number; end: number }) {
		const name = file.name || t("task.description.pastedImage");
		if (file.size > MAX_UPLOAD_BYTES) {
			toast.show({ title: t("task.upload.tooBig", { name }), tone: "error" });
			return;
		}
		const marker = t("task.description.uploading", { name });
		setDraft((text) => text.slice(0, at.start) + marker + text.slice(at.end));
		setUploading((n) => n + 1);
		try {
			const attachment = await onUpload(file, name);
			// A function replacer: a name like `a$&b` must not be read as a replacement pattern.
			setDraft((text) =>
				text.replace(marker, () => `![${linkText(name)}](${attachment.url})`),
			);
		} catch (error) {
			setDraft((text) => text.replace(marker, () => ""));
			toast.show({
				title: error instanceof Error ? error.message : t("errors.generic"),
				tone: "error",
			});
		} finally {
			setUploading((n) => n - 1);
		}
	}

	function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
		const images = [...event.clipboardData.files].filter((f) =>
			f.type.startsWith("image/"),
		);
		if (images.length === 0) return;
		event.preventDefault();
		const { selectionStart, selectionEnd } = event.currentTarget;
		let at = { start: selectionStart, end: selectionEnd };
		for (const file of images) {
			void uploadOne(file, at);
			// Several images in one paste go one after another at the same spot.
			at = { start: at.start, end: at.start };
		}
	}

	return (
		<div className={styles.descEditor}>
			<Tabs
				aria-label={t("task.description.tabs")}
				value={mode}
				onValueChange={setMode}
				tabs={[
					{ id: "write", label: t("task.description.write") },
					{ id: "preview", label: t("task.description.preview") },
				]}
			>
				{mode === "write" ? (
					<Textarea
						ref={area}
						rows={10}
						value={draft}
						readOnly={pending}
						autoFocus
						aria-label={t("task.description")}
						onChange={(e) => setDraft(e.target.value)}
						onKeyDown={onKeyDown}
						onPaste={onPaste}
					/>
				) : draft.trim() === "" ? (
					<p className={styles.muted}>{t("task.description.previewEmpty")}</p>
				) : (
					<MarkdownView source={draft} people={people} />
				)}
			</Tabs>
			{guard.changed ? <DraftChanged current={current} /> : null}
			<p className={styles.hint}>{t("task.description.hint")}</p>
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
		</div>
	);
}
