import { readFileSync } from "node:fs";
import {
	DEFAULT_ACCENT,
	resolveTheme,
	themeToCss,
} from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";

/*
 * `tokens.css` keeps the default colors only as the first paint (before `/theme.css` arrives).
 * The theme in `shared` is the one source: whatever `tokens.css` says about color must be what the
 * engine resolves for the default accent, in both modes.
 */

const css = readFileSync(`${import.meta.dirname}/tokens.css`, "utf8");

function declarations(body: string): Record<string, string> {
	return Object.fromEntries(
		[...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [
			m[1] as string,
			(m[2] as string).trim().replace(/\s+/g, " "),
		]),
	);
}

function tokensBlock(selector: string): Record<string, string> {
	const start = css.indexOf(`${selector} {`);
	return declarations(css.slice(start, css.indexOf("}", start)));
}

/** `html:root{…}html:root[data-theme=dark]{…}` as the server sends it. */
function themeBlocks(): {
	light: Record<string, string>;
	dark: Record<string, string>;
} {
	const text = themeToCss(resolveTheme(DEFAULT_ACCENT).colors);
	const [light, dark] = text
		.split("}")
		.filter(Boolean)
		.map((b) => declarations(b.slice(b.indexOf("{") + 1)));
	return { light: light ?? {}, dark: dark ?? {} };
}

const isColor = (value: string) => /^(#[0-9a-f]{6}|rgb\()/i.test(value);
const normal = (value: string) => value.toLowerCase().replace(/\s+/g, "");

const lightTokens = tokensBlock(":root");
const darkOwn = tokensBlock(':root[data-theme="dark"]');
const theme = themeBlocks();

/** What each mode ends up with: dark inherits the light declarations it does not repeat, and `var(--x)` resolves in the mode's own scope. */
function resolved(own: Record<string, string>): Record<string, string> {
	const merged = { ...lightTokens, ...own };
	return Object.fromEntries(
		Object.entries(merged).map(([name, value]) => {
			const ref = value.match(/^var\(--([\w-]+)\)$/);
			return [name, ref ? (merged[ref[1] as string] ?? value) : value];
		}),
	);
}

describe.each([
	["light", resolved(lightTokens), theme.light],
	["dark", resolved(darkOwn), theme.dark],
] as const)(
	"tokens.css (%s) against the default theme",
	(mode, fileTokens, published) => {
		it("has a value for every color the theme publishes, and the same one", () => {
			for (const [name, value] of Object.entries(published)) {
				expect(
					fileTokens[name],
					`--${name} is missing in tokens.css`,
				).toBeDefined();
				expect(normal(fileTokens[name] as string), `--${name} (${mode})`).toBe(
					normal(value),
				);
			}
		});

		it("declares no color of its own that the theme does not publish", () => {
			const extra = Object.entries(fileTokens)
				.filter(
					([name, value]) => !name.startsWith("shadow-") && isColor(value),
				)
				.map(([name]) => name)
				.filter((name) => !(name in published));
			expect(extra).toEqual([]);
		});
	},
);

it("reads the theme it compares against (the check is not vacuous)", () => {
	expect(Object.keys(theme.light).length).toBeGreaterThan(40);
	expect(theme.light.accent).toBe(lightTokens.accent);
	expect(resolved(darkOwn).focus).toBe(darkOwn.accent);
});
