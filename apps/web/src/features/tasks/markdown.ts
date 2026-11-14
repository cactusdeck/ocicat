import { MENTION_SOURCE } from "@cactusdeck/pulso-shared";
import DOMPurify from "dompurify";
import { Marked, type Tokens } from "marked";

// This module (marked and DOMPurify) is only imported by the task detail chunk.

/** A mention at the start of the text, shaped exactly like the one the server stores. */
const MENTION_AT_START = new RegExp(`^${MENTION_SOURCE}`);

export interface MarkdownOptions {
	/** The name shown for `<@id>`; null when the person is unknown. */
	personName(id: string): string | null;
}

const escapeHtml = (text: string) =>
	text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");

/** Whitespace and control characters are dropped by browsers inside a scheme: `java\tscript:`. */
const stripControls = (href: string) =>
	// biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
	href.replace(/[\u0000- \u007f-\u009f]/g, "");

/** A backslash, written out or percent-encoded (marked encodes it, a browser still reads it as `/`). */
const hasBackslash = (href: string) => href.includes("\\") || /%5c/i.test(href);

type LinkKind = "external" | "mail" | "relative" | null;

function linkKind(href: string): LinkKind {
	const bare = stripControls(href);
	// Browsers read `\` as `/` in a URL, so `/\host` is another site: no backslash is accepted.
	if (hasBackslash(bare)) return null;
	const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(bare)?.[1]?.toLowerCase();
	if (scheme === "http" || scheme === "https") return "external";
	if (scheme === "mailto") return "mail";
	if (scheme !== undefined) return null;
	// `//host/path` is another site, not a path of this one.
	if (bare.startsWith("//")) return null;
	return "relative";
}

const ATTACHMENT_PATH = /^\/api\/v1\/attachments\/[A-Za-z0-9_-]+(\/.*)?$/;

/** An image is only loaded when it is one of this app's own attachments. */
function isAttachmentImage(src: string): boolean {
	if (hasBackslash(src)) return false;
	let url: URL;
	try {
		url = new URL(stripControls(src), window.location.origin);
		if (url.origin !== window.location.origin) return false;
		if (!ATTACHMENT_PATH.test(url.pathname)) return false;
		return !decodeURIComponent(url.pathname).split("/").includes("..");
	} catch {
		return false;
	}
}

// Marked renders synchronously, so the names of the call in progress can sit in a variable.
let currentNames: MarkdownOptions["personName"] = () => null;

const marked = new Marked({
	gfm: true,
	breaks: true,
	extensions: [
		{
			name: "mention",
			level: "inline",
			start: (src: string) => src.indexOf("<@"),
			tokenizer(src: string) {
				const match = MENTION_AT_START.exec(src);
				if (!match) return undefined;
				return { type: "mention", raw: match[0], id: match[1] };
			},
			renderer(token) {
				const name = currentNames(String(token.id));
				return `<span class="mention">@${escapeHtml(name ?? "?")}</span>`;
			},
		},
	],
	renderer: {
		// Raw HTML is shown as the text it is.
		html({ text, block }: Tokens.HTML | Tokens.Tag) {
			const shown = escapeHtml(text);
			return block ? `<p>${shown}</p>` : shown;
		},
		code({ text }: Tokens.Code) {
			return `<pre><code>${escapeHtml(text)}</code></pre>\n`;
		},
		heading({ tokens, depth }: Tokens.Heading) {
			// The page title is the only h1 and the sections are h2: descriptions start at h3.
			const level = Math.min(depth + 2, 6);
			return `<h${level}>${this.parser.parseInline(tokens)}</h${level}>\n`;
		},
		link({ href, title, tokens }: Tokens.Link) {
			const inner = this.parser.parseInline(tokens);
			const kind = linkKind(href);
			if (kind === null) return inner;
			const attrs = [`href="${escapeHtml(href)}"`];
			if (title) attrs.push(`title="${escapeHtml(title)}"`);
			if (kind === "external") {
				attrs.push('target="_blank"', 'rel="noopener noreferrer"');
			}
			return `<a ${attrs.join(" ")}>${inner}</a>`;
		},
		image({ href, title, text }: Tokens.Image) {
			if (isAttachmentImage(href)) {
				const attrs = [
					`src="${escapeHtml(href)}"`,
					`alt="${escapeHtml(text)}"`,
				];
				if (title) attrs.push(`title="${escapeHtml(title)}"`);
				return `<img ${attrs.join(" ")}>`;
			}
			// Nothing outside the attachments is fetched: the image becomes a link to where it was.
			const kind = linkKind(href);
			const label = escapeHtml(text || href);
			if (kind === null) return label;
			const external =
				kind === "external" ? ' target="_blank" rel="noopener noreferrer"' : "";
			return `<a href="${escapeHtml(href)}"${external}>${label}</a>`;
		},
	},
});

const PURIFY = {
	ALLOWED_TAGS: [
		"a",
		"blockquote",
		"br",
		"code",
		"del",
		"em",
		"h1",
		"h2",
		"h3",
		"h4",
		"h5",
		"h6",
		"hr",
		"img",
		"input",
		"li",
		"ol",
		"p",
		"pre",
		"span",
		"strong",
		"table",
		"tbody",
		"td",
		"th",
		"thead",
		"tr",
		"ul",
	],
	ALLOWED_ATTR: [
		"align",
		"alt",
		"checked",
		"class",
		"disabled",
		"href",
		"rel",
		"src",
		"target",
		"title",
		"type",
	],
	ALLOW_DATA_ATTR: false,
	ALLOWED_URI_REGEXP:
		/^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
};

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
	// The only class that may reach the page is the one a mention carries.
	if (
		node.hasAttribute("class") &&
		!(node.tagName === "SPAN" && node.getAttribute("class") === "mention")
	) {
		node.removeAttribute("class");
	}
	if (node.tagName === "A" && node.getAttribute("target") === "_blank") {
		node.setAttribute("rel", "noopener noreferrer");
	}
	if (node.tagName === "INPUT" && node.getAttribute("type") !== "checkbox") {
		node.remove();
	}
});

/** Markdown to HTML that is safe to put in the page: raw HTML shown as text, only our own images. */
export function renderMarkdown(source: string, opts: MarkdownOptions): string {
	currentNames = opts.personName;
	try {
		const dirty = marked.parse(source, { async: false });
		return DOMPurify.sanitize(dirty, PURIFY);
	} finally {
		currentNames = () => null;
	}
}
