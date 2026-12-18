import type { PersonDTO } from "@ocicat/shared";
import { EditorContent, useEditor } from "@tiptap/react";
import { type ReactNode, useEffect, useRef } from "react";
import { useT } from "../../../i18n";
import { EditorToolbar } from "./EditorToolbar";
import { editorExtensions, SubmitKeys } from "./extensions";
import { docToMarkdown, markdownToDoc } from "./markdownCodec";
import styles from "./RichEditor.module.css";
import { imagesOf, settleUpload, uploadedContent } from "./uploads";

export { normalizeMarkdown, roundTrips } from "./markdownCodec";

/** Tells this chunk apart in the build (scripts/check-bundle.mjs: it must never load at startup). */
export const CHUNK_MARKER = "ocicat-description-editor";

export interface RichEditorProps {
	initial: string;
	people: ReadonlyMap<string, PersonDTO>;
	readOnly: boolean;
	/** The Markdown of the document after each change (the text it started from while unchanged). */
	onChange(markdown: string): void;
	/** Uploads a file of the task and gives its address; rejects when it was refused (already told). */
	onUpload(file: File, name: string): Promise<{ url: string }>;
	/** The name of a pasted image without one ("imagen.png"). */
	unnamed: string;
	/** "Subiendo {name}…", shown where the file goes while it uploads. */
	uploadingText(name: string): string;
	autoFocus?: boolean;
	/** At the right of the toolbar (the switch to Markdown). */
	end?: ReactNode;
}

/**
 * The description, edited as it looks. It reads and writes the Markdown of `features/tasks/markdown.ts`;
 * paste, drop and «Imagen o archivo» upload files through `onUpload`.
 */
export function RichEditor({
	initial,
	people,
	readOnly,
	onChange,
	onUpload,
	unnamed,
	uploadingText,
	autoFocus = false,
	end,
}: RichEditorProps) {
	const t = useT();
	const latest = useRef({ onChange, onUpload, people, unnamed, uploadingText });
	latest.current = { onChange, onUpload, people, unnamed, uploadingText };
	const picker = useRef<HTMLInputElement>(null);
	// What the editor writes for the text it opened with: while it writes that, nothing changed.
	const base = useRef<{ text: string; markdown: string } | null>(null);
	if (base.current === null)
		base.current = {
			text: initial,
			markdown: docToMarkdown(markdownToDoc(initial)),
		};

	function upload(files: File[], at?: number) {
		const current = editor;
		for (const file of files) {
			const name = file.name || latest.current.unnamed;
			const marker = latest.current.uploadingText(name);
			if (at === undefined) current.chain().focus().insertContent(marker).run();
			else current.chain().focus().insertContentAt(at, marker).run();
			latest.current.onUpload(file, name).then(
				({ url }) =>
					settleUpload(current, marker, uploadedContent(file, name, url)),
				() => settleUpload(current, marker, null),
			);
		}
	}

	const editor = useEditor({
		extensions: [
			...editorExtensions({
				personName: (id) => latest.current.people.get(id)?.name ?? null,
			}),
			SubmitKeys,
		],
		content: markdownToDoc(initial),
		editable: !readOnly,
		autofocus: autoFocus ? "end" : false,
		immediatelyRender: true,
		shouldRerenderOnTransaction: false,
		editorProps: {
			attributes: {
				class: styles.content ?? "",
				role: "textbox",
				"aria-multiline": "true",
				"aria-label": t("task.description"),
			},
			handlePaste: (_view, event) => {
				const images = imagesOf(event.clipboardData?.files);
				if (images.length === 0) return false;
				event.preventDefault();
				upload(images);
				return true;
			},
			handleDrop: (view, event, _slice, moved) => {
				if (moved) return false;
				const images = imagesOf(event.dataTransfer?.files);
				if (images.length === 0) return false;
				event.preventDefault();
				const at = view.posAtCoords({
					left: event.clientX,
					top: event.clientY,
				})?.pos;
				upload(images, at);
				return true;
			},
		},
		onUpdate: ({ editor: changed }) => {
			const markdown = docToMarkdown(changed.getJSON());
			const start = base.current;
			latest.current.onChange(
				start && markdown === start.markdown ? start.text : markdown,
			);
		},
	});

	useEffect(() => {
		editor.setEditable(!readOnly);
	}, [editor, readOnly]);

	return (
		<div className={styles.rich} data-chunk={CHUNK_MARKER}>
			<EditorToolbar
				editor={editor}
				onAttach={() => picker.current?.click()}
				end={end}
			/>
			<EditorContent editor={editor} className={styles.scroll} />
			<input
				ref={picker}
				type="file"
				multiple
				hidden
				tabIndex={-1}
				onChange={(event) => {
					const files = [...(event.target.files ?? [])];
					event.target.value = "";
					if (files.length > 0) upload(files);
				}}
			/>
		</div>
	);
}

export default RichEditor;
