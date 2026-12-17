import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { LOADING_PIECES, LOADING_SEAL } from "../ui/LoadingMark";

const pages = {
	web: resolve(import.meta.dirname, "../../index.html"),
	demo: resolve(import.meta.dirname, "../../../demo/index.html"),
};

function load(path: string) {
	const html = readFileSync(path, "utf8");
	const doc = new DOMParser().parseFromString(html, "text/html");
	const css = [...doc.querySelectorAll("style")]
		.map((s) => s.textContent ?? "")
		.join("\n");
	return { doc, css };
}

describe.each(Object.entries(pages))("the boot loader of %s", (_name, path) => {
	it("index.html carries the boot loader with the same five pieces", () => {
		const { doc } = load(path);
		const boot = doc.querySelector("#root [data-boot][role=status]");
		expect(boot).not.toBeNull();
		// Shown before the locale is known, like <html lang="en">.
		expect(boot?.getAttribute("aria-label")).toBe("Loading");
		const mark = boot?.querySelector("svg[data-boot-mark]");
		expect(mark?.getAttribute("viewBox")).toBe("0 0 24 24");
		expect(mark?.querySelectorAll("rect")).toHaveLength(1);
		expect(
			[...(mark?.querySelectorAll("polygon") ?? [])].map((p) =>
				p.getAttribute("points"),
			),
		).toEqual([...LOADING_PIECES]);
		expect(mark?.lastElementChild?.getAttribute("d")).toBe(LOADING_SEAL);
	});

	it("the boot loader respects reduced motion", () => {
		const { css } = load(path);
		expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
	});

	it("waits 300 ms before it shows", () => {
		const { css } = load(path);
		expect(css).toMatch(/\.boot \{[^}]*animation: boot-in [^;]*\b0\.3s/);
	});
});

describe("the demo's boot loader", () => {
	it("the demo's boot loader has color fallbacks", () => {
		// The demo links /theme.css later (src/register.ts), so the first paint has no accent.
		const { css } = load(pages.demo);
		expect(css).toContain("var(--accent, #1a7f55)");
		expect(css).toContain("var(--accent-contrast, #ffffff)");
	});
});
