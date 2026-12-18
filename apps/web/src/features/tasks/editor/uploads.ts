import type { Editor, JSONContent } from "@tiptap/core";

/** Where `text` is in the document (the first time), or null once it is gone. */
export function findText(
	editor: Editor,
	text: string,
): { from: number; to: number } | null {
	let found: { from: number; to: number } | null = null;
	editor.state.doc.descendants((node, pos) => {
		if (found) return false;
		const at = node.isText ? (node.text ?? "").indexOf(text) : -1;
		if (at >= 0) found = { from: pos + at, to: pos + at + text.length };
		return true;
	});
	return found;
}

/** What an uploaded file becomes in the description: an image, or a link to the file. */
export function uploadedContent(
	file: File,
	name: string,
	url: string,
): JSONContent {
	if (file.type.startsWith("image/"))
		return { type: "image", attrs: { src: url, alt: name } };
	return {
		type: "text",
		text: name,
		marks: [{ type: "link", attrs: { href: url, form: "brackets" } }],
	};
}

/** Replaces the "uploading…" text with what the file became, or takes it away when it failed. */
export function settleUpload(
	editor: Editor,
	marker: string,
	content: JSONContent | null,
): void {
	if (editor.isDestroyed) return;
	const at = findText(editor, marker);
	if (!at) return;
	const chain = editor.chain();
	if (content) chain.insertContentAt(at, content).run();
	else chain.deleteRange(at).run();
}

/** The image files among the ones pasted or dropped (others are left to the browser). */
export const imagesOf = (files: FileList | null | undefined): File[] =>
	[...(files ?? [])].filter((file) => file.type.startsWith("image/"));
