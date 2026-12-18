import { readFileSync } from "node:fs";
import { getSchema } from "@tiptap/core";
import { Node } from "@tiptap/pm/model";
import { describe, expect, it } from "vitest";
import corpus from "./corpus.json";
import { editorExtensions } from "./extensions";
import {
	docToMarkdown,
	markdownToDoc,
	normalizeMarkdown,
	roundTrips,
} from "./markdownCodec";

// The gate the editor had to pass: a description goes into the editor and comes back as the
// same Markdown (whitespace aside). OCICAT_MD_CORPUS points at a JSON array of real descriptions.

const back = (md: string) =>
	normalizeMarkdown(docToMarkdown(markdownToDoc(md)));

const schema = getSchema(editorExtensions({ personName: () => null }));
/** The editor refuses (or breaks on) a document its schema does not allow. */
const fitsSchema = (md: string) =>
	expect(() => Node.fromJSON(schema, markdownToDoc(md)).check()).not.toThrow();

describe("committed corpus", () => {
	it.each(corpus.map((entry) => [entry._source, entry.md]))(
		"round-trips %s: %j",
		(_source, md) => {
			expect(back(md)).toBe(normalizeMarkdown(md));
			fitsSchema(md);
		},
	);

	it("keeps an image alone on its line inside a paragraph", () => {
		fitsSchema("Text\n\n![c.png](/api/v1/attachments/a/content)\n\n- ![d](/x)");
	});
});

const ownerCorpus = process.env.OCICAT_MD_CORPUS;

describe.skipIf(!ownerCorpus)("owner corpus", () => {
	const entries: string[] = ownerCorpus
		? JSON.parse(readFileSync(ownerCorpus, "utf8"))
		: [];
	it.each(entries.map((md, index) => [index, md.slice(0, 40), md]))(
		"round-trips #%i %j",
		(_index, _head, md) => {
			expect(back(md)).toBe(normalizeMarkdown(md));
			fitsSchema(md);
		},
	);
});

describe("roundTrips", () => {
	it("is false for a description it would rewrite", () => {
		expect(roundTrips("* item")).toBe(false);
	});

	it("is false for HTML, reference links and setext headings", () => {
		expect(roundTrips("[r][1]\n\n[1]: https://e.com")).toBe(false);
		expect(roundTrips("Title\n=====")).toBe(false);
	});

	it("is false for the description of the review focus (HTML, `*` bullets, reference links)", () => {
		expect(
			roundTrips("<details>x</details>\n\n* a\n\n[r][1]\n\n[1]: https://e.com"),
		).toBe(false);
	});

	it("is true for the dialect's constructs", () => {
		expect(roundTrips("## Goal\n\n- [ ] one\n- [x] two")).toBe(true);
	});

	it("keeps a mention as a node and writes it back as <@id>", () => {
		const doc = markdownToDoc("Ask <@user-1> now.");
		expect(JSON.stringify(doc)).toContain('"type":"mention"');
		expect(docToMarkdown(doc)).toBe("Ask <@user-1> now.");
	});

	it("reads a single newline as a line break and writes one newline back", () => {
		const doc = markdownToDoc("one\ntwo");
		expect(JSON.stringify(doc)).toContain('"type":"hardBreak"');
		expect(docToMarkdown(doc)).toBe("one\ntwo");
	});

	it("keeps raw HTML as literal text", () => {
		const doc = markdownToDoc("a <b>x</b> b");
		expect(JSON.stringify(doc)).not.toContain('"type":"bold"');
		expect(docToMarkdown(doc)).toBe("a <b>x</b> b");
	});

	it("escapes Markdown typed as text, so it stays text", () => {
		const doc = {
			type: "doc",
			content: [
				{ type: "paragraph", content: [{ type: "text", text: "2 * 3 _x_" }] },
			],
		};
		expect(docToMarkdown(doc)).toBe("2 \\* 3 \\_x\\_");
	});

	it("drops empty paragraphs instead of writing &nbsp;", () => {
		const doc = {
			type: "doc",
			content: [
				{ type: "paragraph", content: [{ type: "text", text: "a" }] },
				{ type: "paragraph" },
				{ type: "paragraph" },
				{ type: "paragraph", content: [{ type: "text", text: "b" }] },
			],
		};
		expect(docToMarkdown(doc)).toBe("a\n\nb");
	});

	it("keeps empty list items (a template's «1. » waiting to be filled) without breaking", () => {
		for (const md of ["Steps:\n\n1. \n2. ", "1. a\n2. ", "- a\n- "]) {
			fitsSchema(md);
			expect(() => back(md)).not.toThrow();
		}
		expect(back("Steps:\n\n1. \n2. ")).toBe(
			normalizeMarkdown("Steps:\n\n1. \n2. "),
		);
	});
});

describe("normalizeMarkdown", () => {
	it("puts a blank line around headings, but not inside code blocks", () => {
		expect(normalizeMarkdown("## Goal\nText\n## Next")).toBe(
			"## Goal\n\nText\n\n## Next",
		);
		expect(normalizeMarkdown("```sh\n# comment\nls\n```")).toBe(
			"```sh\n# comment\nls\n```",
		);
	});

	it("drops trailing spaces, CRLF and runs of blank lines", () => {
		expect(normalizeMarkdown("a  \r\n\r\n\r\nb\n\n")).toBe("a\n\nb");
	});
});
