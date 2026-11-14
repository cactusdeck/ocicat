import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/features/board/Board.module.css", "utf8");

// jsdom does not apply the style sheets, so a rule that would break contrast is checked in the source.
describe("board styles", () => {
	it("dims a column with no matches without fading its text (opacity breaks color contrast)", () => {
		const rule = /\.column\[data-empty\]\s*\{([^}]*)\}/.exec(css);
		expect(rule).not.toBeNull();
		expect(rule?.[1]).not.toMatch(/opacity/);
	});
});
