import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "Timeline.module.css"), "utf8");

// jsdom does not apply style sheets: the dark theme works only if every color is a theme token.
describe("timeline styles", () => {
	it("paints only with theme tokens (no literal colors), so the dark theme follows", () => {
		const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
		expect(withoutComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
		expect(withoutComments).not.toMatch(/\b(rgb|rgba|hsl|hsla|oklch)\(/);
	});

	it("the grid scrolls inside its own box, so a 360 px screen never scrolls sideways", () => {
		const rule = /\.scroller\s*\{([^}]*)\}/.exec(css);
		expect(rule?.[1]).toMatch(/overflow:\s*auto/);
		expect(rule?.[1]).toMatch(/max-width:\s*100%/);
	});
});
