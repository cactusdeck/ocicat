import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	CONTROL_CONTRAST,
	contrastRatio,
	DEFAULT_ACCENT,
	hexToRgb,
	resolveTheme,
	rgbToHex,
	TEXT_CONTRAST,
} from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";

const tokens = readFileSync(join(__dirname, "../../styles/tokens.css"), "utf8");
const board = readFileSync(join(__dirname, "Board.module.css"), "utf8");

const rule = (css: string, selector: string) => {
	const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`(?:^|\\n|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(
		css,
	)?.[1];
};

/** `--board-scrim` of one mode: which theme color it mixes and how much of it covers the picture. */
function scrimOf(selector: string): { token: string; cover: number } {
	const body = rule(tokens, selector) ?? "";
	const m =
		/--board-scrim:\s*color-mix\(in srgb,\s*var\(--([\w-]+)\)\s+(\d+(?:\.\d+)?)%,\s*transparent\)/.exec(
			body,
		);
	if (!m) throw new Error(`no --board-scrim in ${selector}`);
	return { token: m[1] as string, cover: Number(m[2]) / 100 };
}

/** The color the eye gets: the scrim over whatever pixel of the picture is under it (sRGB blending, as browsers do). */
function over(scrim: string, cover: number, under: string): string {
	const a = hexToRgb(scrim);
	const b = hexToRgb(under);
	return rgbToHex(
		a[0] * cover + b[0] * (1 - cover),
		a[1] * cover + b[1] * (1 - cover),
		a[2] * cover + b[2] * (1 - cover),
	);
}

/** The darkest and the lightest picture there can be: every other pixel lies between them. */
const EXTREMES = ["#000000", "#ffffff"];
/** The default accent and a few hard ones the engine has to correct (for the focus ring, a control). */
const ACCENTS = [DEFAULT_ACCENT, "#ffff00", "#f5f5f5", "#0000ff", "#111111"];

describe.each([
	["light", ":root"],
	["dark", ':root[data-theme="dark"]'],
] as const)("the board scrim (%s)", (mode, selector) => {
	const scrim = scrimOf(selector);
	const colors = resolveTheme(DEFAULT_ACCENT).colors[mode];
	const scrimColor = colors[scrim.token as "bg"];

	it("is a theme color (from shared/theme), not one of its own", () => {
		expect(scrim.token).toBe("bg");
		expect(scrimColor).toMatch(/^#[0-9a-f]{6}$/);
	});

	it.each(EXTREMES)(
		"keeps the column heading texts at 4.5:1 over a %s picture",
		(under) => {
			const ground = over(scrimColor, scrim.cover, under);
			for (const text of ["text", "text2"] as const) {
				const ratio = contrastRatio(colors[text], ground);
				expect(
					ratio,
					`${mode}: ${text} on the scrim over ${under} = ${ratio.toFixed(2)}`,
				).toBeGreaterThanOrEqual(TEXT_CONTRAST);
			}
		},
	);

	it.each(ACCENTS)(
		"keeps the focus ring of accent %s at 3:1 over any picture",
		(accent) => {
			const theme = resolveTheme(accent).colors[mode];
			for (const under of EXTREMES) {
				const ground = over(theme.bg, scrim.cover, under);
				expect(contrastRatio(theme.accent, ground)).toBeGreaterThanOrEqual(
					CONTROL_CONTRAST,
				);
			}
		},
	);
});

// jsdom does not apply style sheets: what the board paints is checked in the source.
describe("board background styles", () => {
	it("lays the scrim over the picture or color, never under it", () => {
		const body = rule(board, ".backdrop") ?? "";
		expect(body).toMatch(
			/background:\s*linear-gradient\(\s*var\(--board-scrim\),\s*var\(--board-scrim\)\s*\),\s*var\(--board-bg\)/,
		);
	});

	it("keeps the columns on their surface, empty ones too", () => {
		expect(rule(board, ".column")).toMatch(/background:\s*var\(--surface\)/);
		expect(rule(board, ".backdrop .column[data-empty]")).toMatch(
			/background:\s*var\(--surface\)/,
		);
	});

	it("sizes cards with the density tokens", () => {
		const card = rule(board, ".card") ?? "";
		expect(card).toMatch(/contain-intrinsic-size:\s*auto var\(--card-min-h\)/);
		expect(card).toMatch(/padding:\s*var\(--card-pad\)/);
		expect(card).toMatch(/gap:\s*var\(--card-gap\)/);
		expect(rule(board, ".cards")).toMatch(/gap:\s*var\(--card-gap\)/);
	});

	it("sizes list rows with the density tokens", () => {
		const tasks = readFileSync(
			join(__dirname, "../tasks/Tasks.module.css"),
			"utf8",
		);
		const row = rule(tasks, ".row") ?? "";
		expect(row).toMatch(/contain-intrinsic-size:\s*auto var\(--row-h\)/);
		expect(row).toMatch(/min-height:\s*var\(--row-h\)/);
		expect(row).toMatch(/padding:\s*var\(--row-pad-y\) var\(--space-3\)/);
		expect(rule(tasks, ".rowPlaceholder")).toMatch(
			/min-height:\s*var\(--row-h\)/,
		);
	});
});
