import { MENTION_SOURCE } from "@ocicat/shared";
import {
	Extension,
	type Extensions,
	type JSONContent,
	type MarkdownRendererHelpers,
	mergeAttributes,
	Node,
} from "@tiptap/core";
import { Bold } from "@tiptap/extension-bold";
import { HardBreak } from "@tiptap/extension-hard-break";
import { Image } from "@tiptap/extension-image";
import { Italic } from "@tiptap/extension-italic";
import { Link } from "@tiptap/extension-link";
import { ListItem, TaskItem, TaskList } from "@tiptap/extension-list";
import {
	Table,
	TableCell,
	TableHeader,
	TableRow,
} from "@tiptap/extension-table";
import { StarterKit } from "@tiptap/starter-kit";

/** A mention at the start of the text, shaped exactly like the one the server stores. */
const MENTION_AT_START = new RegExp(`^${MENTION_SOURCE}`);

export interface EditorExtensionOptions {
	/** The name shown for `<@id>`; null when the person is unknown. */
	personName(id: string): string | null;
}

/** A mention of a person: an atom that reads and writes `<@id>`, the way the server stores it. */
const Mention = Node.create<EditorExtensionOptions>({
	name: "mention",
	group: "inline",
	inline: true,
	atom: true,
	selectable: true,

	addOptions() {
		return { personName: () => null };
	},

	addAttributes() {
		return {
			id: {
				default: null,
				parseHTML: (element) => element.getAttribute("data-id"),
				renderHTML: (attributes) => ({ "data-id": attributes.id }),
			},
		};
	},

	parseHTML() {
		return [{ tag: "span[data-mention]" }];
	},

	renderHTML({ node, HTMLAttributes }) {
		const name = this.options.personName(String(node.attrs.id));
		return [
			"span",
			mergeAttributes(HTMLAttributes, { "data-mention": "", class: "mention" }),
			`@${name ?? "?"}`,
		];
	},

	renderText({ node }) {
		return `<@${node.attrs.id}>`;
	},

	markdownTokenName: "mention",
	markdownTokenizer: {
		name: "mention",
		level: "inline",
		start: (src: string) => src.indexOf("<@"),
		tokenize(src: string) {
			const match = MENTION_AT_START.exec(src);
			if (!match) return undefined;
			return { type: "mention", raw: match[0], id: match[1] };
		},
	},
	parseMarkdown: (token, helpers) =>
		helpers.createNode("mention", { id: String(token.id) }),
	renderMarkdown: (node) => `<@${node.attrs?.id}>`,
});

/**
 * A single newline is a line break (`breaks: true` in markdown.ts), written back as one `\n`.
 * Shift+Enter makes one; Ctrl/⌘+Enter is left to the description (it saves).
 */
const LineBreak = HardBreak.extend({
	renderMarkdown: () => "\n",
	addKeyboardShortcuts() {
		return { "Shift-Enter": () => this.editor.commands.setHardBreak() };
	},
});

/** The lines after the first of a list item are indented under it (`- a\n  b`), as people write them. */
const IndentedListItem = ListItem.extend({
	renderMarkdown(node, h, ctx) {
		const under = (text: string) =>
			text.replace(/\n(?=.)/g, `\n${h.indent("")}`);
		return (
			this.parent?.(
				node,
				{
					...h,
					renderChildren: (nodes, sep) => under(h.renderChildren(nodes, sep)),
				},
				ctx,
			) ?? ""
		);
	},
});

/** `<https://…>` and a bare `https://…` in the text are links too; each is written back as it was. */
export type LinkForm = "angle" | "bare" | "brackets";

/** A link whose text is its own web address goes out as the address alone, the way it is usually typed. */
export function isPlainAddress(
	text: string | undefined,
	href: string,
): boolean {
	return text === href && /^https?:\/\/\S+$/.test(href);
}

const KeptLink = Link.extend({
	addAttributes() {
		return {
			...this.parent?.(),
			form: { default: null, rendered: false, keepOnSplit: true },
		};
	},
	parseMarkdown: (token, helpers) => {
		const raw = String(token.raw ?? "");
		const form: LinkForm = raw.startsWith("<")
			? "angle"
			: raw.startsWith("[")
				? "brackets"
				: "bare";
		return helpers.applyMark("link", helpers.parseInline(token.tokens ?? []), {
			href: token.href,
			title: token.title || null,
			form,
		});
	},
	renderMarkdown: (node, h, ctx) => {
		const href = String(node.attrs?.href ?? "");
		const title = node.attrs?.title ? String(node.attrs.title) : "";
		const text = h.renderChildren(node);
		const form = node.attrs?.form as LinkForm | null;
		const markText = ctx?.meta?.markText as string | undefined;
		if (!title && form === "angle" && markText === href) return `<${text}>`;
		if (!title && form !== "brackets" && isPlainAddress(markText, href))
			return text;
		const escaped = href.replace(/[()\s]/g, (c) => encodeURIComponent(c));
		return title
			? `[${text}](${escaped} "${title.replace(/"/g, '\\"')}")`
			: `[${text}](${escaped})`;
	},
});

/**
 * `*x*` and `_x_` (`**x**` and `__x__`) mean the same; the mark remembers which one the text
 * had so it is written back the same way. New marks use the asterisk, which also works mid-word.
 */
const delimiterAttribute = {
	delimiter: { default: "*", rendered: false, keepOnSplit: true },
};
const delimiterOf = (token: { raw?: string }) =>
	token.raw?.startsWith("_") ? "_" : "*";

const KeptItalic = Italic.extend({
	addAttributes: () => delimiterAttribute,
	parseMarkdown: (token, helpers) =>
		helpers.applyMark("italic", helpers.parseInline(token.tokens ?? []), {
			delimiter: delimiterOf(token),
		}),
	renderMarkdown: (node, h) => {
		const mark = node.attrs?.delimiter === "_" ? "_" : "*";
		return `${mark}${h.renderChildren(node)}${mark}`;
	},
});

const KeptBold = Bold.extend({
	addAttributes: () => delimiterAttribute,
	parseMarkdown: (token, helpers) =>
		helpers.applyMark("bold", helpers.parseInline(token.tokens ?? []), {
			delimiter: delimiterOf(token),
		}),
	renderMarkdown: (node, h) => {
		const mark = node.attrs?.delimiter === "_" ? "__" : "**";
		return `${mark}${h.renderChildren(node)}${mark}`;
	},
});

/** A GFM table written compactly (`| a | b |`, `| --- |`), not padded into aligned columns. */
function renderTable(node: JSONContent, h: MarkdownRendererHelpers): string {
	const rows = (node.content ?? []).map((row) =>
		(row.content ?? []).map((cell) => ({
			text: h
				.renderChildren(cell.content ?? [])
				.replace(/\s*\n\s*/g, " ")
				.replace(/\|/g, "\\|")
				.trim(),
			header: cell.type === "tableHeader",
			align: cell.attrs?.align as string | null | undefined,
		})),
	);
	const columns = Math.max(0, ...rows.map((row) => row.length));
	if (columns === 0) return "";
	const line = (texts: string[]) => `| ${texts.join(" | ")} |`;
	const cellsOf = (row: { text: string }[]) =>
		Array.from({ length: columns }, (_, i) => row[i]?.text ?? "");
	const first = rows[0] ?? [];
	const hasHeader = first.some((cell) => cell.header);
	const header = cellsOf(hasHeader ? first : []);
	const rule = Array.from({ length: columns }, (_, i) => {
		const align = rows.find((row) => row[i]?.align)?.[i]?.align;
		if (align === "left") return ":---";
		if (align === "right") return "---:";
		if (align === "center") return ":---:";
		return "---";
	});
	const body = (hasHeader ? rows.slice(1) : rows).map((row) =>
		line(cellsOf(row)),
	);
	return [line(header), line(rule), ...body].join("\n");
}

const CompactTable = Table.extend({
	renderMarkdown: (node, h) => renderTable(node, h),
});

/**
 * Ctrl/⌘+Enter belongs to the description (it saves): the editor does nothing with it (TipTap would
 * leave a code block), and the key goes on to the description's own handler.
 */
export const SubmitKeys = Extension.create({
	name: "submitKeys",
	priority: 1000,
	addKeyboardShortcuts() {
		return { "Mod-Enter": () => true };
	},
});

/** What the description editor understands: the Markdown dialect of `features/tasks/markdown.ts`. */
export function editorExtensions(opts: EditorExtensionOptions): Extensions {
	return [
		StarterKit.configure({
			heading: { levels: [1, 2, 3, 4, 5, 6] },
			hardBreak: false,
			bold: false,
			italic: false,
			link: false,
			listItem: false,
			// Markdown has no underline: `<u>` would be raw HTML, which the dialect shows as text.
			underline: false,
		}),
		KeptLink.configure({
			openOnClick: false,
			autolink: true,
			// Only a typed `https://…` becomes a link on its own: Markdown links it the same way, so
			// the text is written back as typed (`example.com` stays text, as it reads).
			shouldAutoLink: (url) => /^https?:\/\//i.test(url),
			linkOnPaste: true,
			defaultProtocol: "https",
			HTMLAttributes: { rel: "noopener noreferrer", target: null },
		}),
		IndentedListItem,
		LineBreak,
		KeptBold,
		KeptItalic,
		Image.configure({ inline: true }),
		TaskList,
		TaskItem.configure({ nested: true }),
		CompactTable,
		TableRow,
		TableHeader,
		TableCell,
		Mention.configure({ personName: opts.personName }),
	];
}
