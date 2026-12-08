import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./markdown";

const names = (id: string) => (id === "u1" ? "Ana Perez" : null);
const html = (source: string) => {
	const box = document.createElement("div");
	box.innerHTML = renderMarkdown(source, { personName: names });
	return box;
};

describe("renderMarkdown", () => {
	it("never produces a script element", () => {
		const box = html("<script>alert(1)</script>");
		expect(box.querySelector("script")).toBeNull();
		expect(box.textContent).toContain("<script>alert(1)</script>");
	});

	it("shows raw HTML as text, even inside a sentence", () => {
		const box = html("hello <b onclick=alert(1)>bold</b> goodbye");
		expect(box.querySelector("b")).toBeNull();
		expect(box.textContent).toContain("<b onclick=alert(1)>");
	});

	it("drops javascript: links but keeps their text", () => {
		const box = html("[x](javascript:alert(1))");
		expect(box.querySelector("a")).toBeNull();
		expect(box.innerHTML).not.toContain("javascript:");
		expect(box.textContent).toContain("x");
	});

	it("drops obfuscated schemes too", () => {
		const box = html("[x](java&#x09;script:alert(1)) [y](data:text/html,hi)");
		// The entity stays literal text in a relative path, which no browser runs.
		const protocols = [...box.querySelectorAll("a")].map((a) => a.protocol);
		expect(protocols.every((p) => p === "http:" || p === "https:")).toBe(true);
		expect(box.innerHTML).not.toContain("data:");
	});

	it("shows an image tag with an onerror handler as text", () => {
		const box = html("<img src=x onerror=alert(1)>");
		expect(box.querySelector("img")).toBeNull();
		expect(box.textContent).toContain("<img src=x onerror=alert(1)>");
	});

	it("turns an external image into a link and loads nothing", () => {
		const box = html("![a](https://evil.example/x.png)");
		expect(box.querySelector("img")).toBeNull();
		const link = box.querySelector("a");
		expect(link?.getAttribute("href")).toBe("https://evil.example/x.png");
	});

	it("renders an image that lives in the task attachments", () => {
		const box = html("![a](/api/v1/attachments/abc/content)");
		expect(box.querySelector("img")?.getAttribute("src")).toBe(
			"/api/v1/attachments/abc/content",
		);
	});

	it.each([
		["a traversal", "/api/v1/attachments/../auth/me"],
		["an encoded traversal", "/api/v1/attachments/%2e%2e/auth/me"],
		["a traversal after an id", "/api/v1/attachments/abc/../../auth/me"],
		["an encoded slash traversal", "/api/v1/attachments/abc/..%2f..%2fauth/me"],
		["another origin", "https://evil.example/api/v1/attachments/abc/content"],
		[
			"a protocol-relative url",
			"//evil.example/api/v1/attachments/abc/content",
		],
		["a javascript url", "javascript:alert(1)"],
		["another path", "/api/v1/auth/me"],
	])("does not render an image for %s", (_name, src) => {
		const box = html(`![a](${src})`);
		expect(box.querySelector("img")).toBeNull();
		expect(box.innerHTML).not.toContain("javascript:");
	});

	it("opens external links safely and leaves relative ones alone", () => {
		const box = html(
			"[a](https://example.com) [b](/w/acme/t/PUL-1) [c](mailto:a@b.co)",
		);
		const [external, relative, mail] = [...box.querySelectorAll("a")];
		expect(external?.getAttribute("target")).toBe("_blank");
		expect(external?.getAttribute("rel")).toBe("noopener noreferrer");
		expect(relative?.getAttribute("href")).toBe("/w/acme/t/PUL-1");
		expect(relative?.hasAttribute("target")).toBe(false);
		expect(mail?.getAttribute("href")).toBe("mailto:a@b.co");
	});

	it("renders a fenced block as pre and code without highlighting", () => {
		const box = html("```ts\nconst a = <b>1</b>;\n```");
		const code = box.querySelector("pre > code");
		expect(code?.textContent).toContain("const a = <b>1</b>;");
		expect(code?.hasAttribute("class")).toBe(false);
		expect(box.querySelector("b")).toBeNull();
	});

	it("writes a mention with the person's name, or @? when unknown", () => {
		const box = html("Hello <@u1> and <@zz>");
		const mentions = [...box.querySelectorAll(".mention")];
		expect(mentions.map((m) => m.textContent)).toEqual(["@Ana Perez", "@?"]);
		expect(mentions[0]?.tagName).toBe("SPAN");
	});

	it("reads a mention the way the server stores it: ids with an underscore are text", () => {
		const box = html("hello <@a_b> and <@u1>");
		expect(box.querySelectorAll(".mention")).toHaveLength(1);
		expect(box.textContent).toContain("<@a_b>");
	});

	it("leaves a mention inside code as written", () => {
		const box = html("`<@u1>`");
		expect(box.querySelector(".mention")).toBeNull();
		expect(box.querySelector("code")?.textContent).toBe("<@u1>");
	});

	it("escapes the name of a mention", () => {
		const box = document.createElement("div");
		box.innerHTML = renderMarkdown("<@u1>", {
			personName: () => "<img src=x onerror=alert(1)>",
		});
		expect(box.querySelector("img")).toBeNull();
		expect(box.querySelector(".mention")?.textContent).toBe(
			"@<img src=x onerror=alert(1)>",
		);
	});

	it("keeps headings below the page title", () => {
		const box = html("# One\n\n###### Six");
		expect(box.querySelector("h1")).toBeNull();
		expect(box.querySelector("h3")?.textContent).toBe("One");
		expect(box.querySelector("h6")?.textContent).toBe("Six");
	});

	it.each([
		["a slash then a backslash", "/\\evil.example"],
		["two backslashes", "\\\\evil.example"],
		["a backslash in the path", "/a\\b"],
	])("does not make a link for %s", (_name, href) => {
		const box = html(`[x](${href})`);
		expect(box.querySelector("a")).toBeNull();
		expect(box.textContent).toContain("x");
	});

	it.each([
		["a backslash traversal", "/api/v1/attachments\\..\\x"],
		["a backslash after an id", "/api/v1/attachments/abc\\..\\..\\auth"],
		[
			"a slash-backslash host",
			"/\\evil.example/api/v1/attachments/abc/content",
		],
	])("does not render an image for %s", (_name, src) => {
		const box = html(`![a](${src})`);
		expect(box.querySelector("img")).toBeNull();
		expect(box.querySelector("a")).toBeNull();
	});
});
