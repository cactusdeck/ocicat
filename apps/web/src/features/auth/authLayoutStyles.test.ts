import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "AuthLayout.module.css"), "utf8")
	// Comments may name the variable; only rules count.
	.replace(/\/\*[\s\S]*?\*\//g, "");

/** The body of `@media (min-width: 900px) { … }`, braces balanced. */
function wideBlock(): string {
	const start = css.search(/@media\s*\(min-width:\s*900px\)\s*\{/);
	if (start < 0) return "";
	const open = css.indexOf("{", start);
	let depth = 0;
	for (let i = open; i < css.length; i++) {
		if (css[i] === "{") depth++;
		else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
	}
	return "";
}

// jsdom applies no style sheet: what keeps a phone from downloading the image is that no rule
// outside the 900 px media query reads the variable (an inline custom property alone loads nothing).
describe("the entry page's style sheet", () => {
	it("reads --login-image only inside @media (min-width: 900px), as a background", () => {
		const wide = wideBlock();
		expect(wide).toMatch(/background-image:\s*var\(--login-image\)/);
		const outside = css.replace(wide, "");
		expect(outside).not.toContain("--login-image");
		expect(css).not.toMatch(/url\(/);
	});

	it("hides the panel outside the wide layout", () => {
		const rule = /\.image\s*\{([^}]*)\}/.exec(css.replace(wideBlock(), ""));
		expect(rule?.[1]).toMatch(/display:\s*none/);
	});

	it("paints only with theme tokens, so the dark theme follows", () => {
		expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
		expect(css).not.toMatch(/\b(rgb|rgba|hsl|hsla|oklch)\(/);
	});
});
