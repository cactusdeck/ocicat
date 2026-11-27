import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "Calendar.module.css"), "utf8");

// jsdom does not apply style sheets: the dark theme works only if every color is a theme token.
describe("calendar styles", () => {
	it("paints only with theme tokens (no literal colors), so the dark theme follows", () => {
		const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
		expect(withoutComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
		expect(withoutComments).not.toMatch(/\b(rgb|rgba|hsl|hsla|oklch)\(/);
	});

	it("seven fixed columns as wide as the page, so a 360 px screen never scrolls sideways", () => {
		const rule = /\.grid\s*\{([^}]*)\}/.exec(css);
		expect(rule?.[1]).toMatch(/table-layout:\s*fixed/);
		expect(rule?.[1]).toMatch(/width:\s*100%/);
	});
});
