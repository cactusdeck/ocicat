import type { JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { editorExtensions, isPlainAddress } from "./extensions";

/**
 * Markdown in and out of the editor's document, in the dialect of `features/tasks/markdown.ts`:
 * GFM, a single newline is a line break, `<@id>` is a mention and raw HTML is literal text.
 */

type MarkedToken = { text?: string; raw?: string; block?: boolean };

/** The few spots where TipTap's Markdown manager differs from the dialect. */
interface ManagerInternals {
	parseHTMLToken(token: MarkedToken): JSONContent | JSONContent[] | null;
	htmlAsLiteralText(html: string, isBlock: boolean): JSONContent | null;
	encodeTextForMarkdown(
		text: string,
		node: JSONContent,
		parentNode?: JSONContent,
	): string;
	escapeMarkdownSyntax(text: string): string;
	codeTypes: Set<string>;
}

let manager: MarkdownManager | null = null;

function getManager(): MarkdownManager {
	if (manager) return manager;
	const created = new MarkdownManager({
		markedOptions: { gfm: true, breaks: true },
		extensions: editorExtensions({ personName: () => null }),
	});
	const internals = created as unknown as ManagerInternals;
	// Raw HTML is shown as the text it is (markdown.ts), never turned into marks or nodes.
	internals.parseHTMLToken = (token) =>
		internals.htmlAsLiteralText(token.text || token.raw || "", !!token.block);
	// Text goes back as typed: `<`, `>` and `&` are not turned into entities (raw HTML is text),
	// and a web address written as itself is not escaped (`a_b` in it is not emphasis).
	internals.encodeTextForMarkdown = (text, node, parentNode) => {
		const marks = node.marks ?? [];
		const inCode =
			(parentNode?.type != null && internals.codeTypes.has(parentNode.type)) ||
			marks.some((mark) => internals.codeTypes.has(mark.type));
		const address = marks.some(
			(mark) =>
				mark.type === "link" &&
				mark.attrs?.form !== "brackets" &&
				isPlainAddress(text, String(mark.attrs?.href ?? "")),
		);
		return inCode || address ? text : internals.escapeMarkdownSyntax(text);
	};
	manager = created;
	return created;
}

const isEmptyParagraph = (node: JSONContent) =>
	node.type === "paragraph" && (node.content ?? []).length === 0;

/** Empty paragraphs between blocks are blank lines: Markdown has no other way to keep them. */
function withoutEmptyParagraphs(doc: JSONContent): JSONContent {
	return {
		...doc,
		content: (doc.content ?? []).filter((child) => !isEmptyParagraph(child)),
	};
}

/** Nodes that live inside a paragraph (images are inline here: `Text ![a](…)` keeps its line). */
const INLINE = new Set(["text", "image", "mention", "hardBreak"]);
/** Nodes whose children are blocks. */
const HOLDS_BLOCKS = new Set([
	"doc",
	"blockquote",
	"listItem",
	"taskItem",
	"tableCell",
	"tableHeader",
]);

const LIST_ITEMS = new Set(["listItem", "taskItem"]);

/**
 * TipTap lifts an image that is alone on its line out of its paragraph; with inline images that
 * would leave an image where a block must be. Inline nodes among blocks go back into a paragraph.
 */
function wrapStrayInline(node: JSONContent): JSONContent {
	if (!node.content) return node;
	const content = node.content.map(wrapStrayInline);
	if (!HOLDS_BLOCKS.has(node.type ?? "")) return { ...node, content };
	const blocks: JSONContent[] = [];
	for (const child of content) {
		const last = blocks.at(-1);
		if (!INLINE.has(child.type ?? "")) blocks.push(child);
		else if (last?.type === "paragraph" && last.wrapped)
			last.content = [...(last.content ?? []), child];
		else blocks.push({ type: "paragraph", wrapped: true, content: [child] });
	}
	// An empty list item (`1. ` with nothing after it) still holds a paragraph, as the editor's
	// schema wants: without one the item can be neither shown nor written back.
	if (blocks.length === 0 && LIST_ITEMS.has(node.type ?? ""))
		blocks.push({ type: "paragraph" });
	return {
		...node,
		content: blocks.map(({ wrapped: _, ...block }) => block),
	};
}

export function markdownToDoc(md: string): JSONContent {
	const doc = wrapStrayInline(getManager().parse(md));
	return doc.content && doc.content.length > 0
		? doc
		: { type: "doc", content: [{ type: "paragraph" }] };
}

export function docToMarkdown(doc: JSONContent): string {
	return normalizeMarkdown(
		getManager().serialize(withoutEmptyParagraphs(doc)),
	).replace(/^\n+/, "");
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** A heading at the start of a line (not one indented inside a list item). */
const ATX_HEADING = /^#{1,6}(\s|$)/;

/**
 * Differences that do not change what a description says: line endings, trailing spaces, runs
 * of blank lines, and whether a heading has a blank line around it (a heading is one line, so
 * `## Goal\nText` and `## Goal\n\nText` read the same). Code blocks are left alone.
 */
export function normalizeMarkdown(md: string): string {
	const lines = md
		.replace(/\r\n?/g, "\n")
		.replace(/[ \t]+$/gm, "")
		.split("\n");
	const out: string[] = [];
	let fence: string | null = null;
	let afterHeading = false;
	for (const line of lines) {
		const opens = FENCE.exec(line)?.[1];
		if (fence !== null) {
			out.push(line);
			if (opens && opens[0] === fence[0] && opens.length >= fence.length)
				fence = null;
			continue;
		}
		const heading = ATX_HEADING.test(line);
		const blank = line === "";
		const previous = out.at(-1);
		if (!blank && (heading || afterHeading) && previous) out.push("");
		out.push(line);
		afterHeading = heading;
		if (opens) fence = opens;
	}
	return out
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trimEnd();
}

/** True when the editor would give the description back unchanged (save for `normalizeMarkdown`). */
export function roundTrips(md: string): boolean {
	return docToMarkdown(markdownToDoc(md)) === normalizeMarkdown(md);
}
