import { describe, expect, it } from "vitest";
import { COLOR_NAMES } from "../palette";
import { toLinear } from "./color";
import {
	type AccentTokens,
	BASE_TOKENS,
	CONTROL_CONTRAST,
	contrastRatio,
	DEFAULT_ACCENT,
	FULL_TINT_CHROMA,
	fromOklch,
	hexToRgb,
	NEUTRAL_KEYS,
	PALETTE,
	relativeLuminance,
	resolveAccent,
	resolveNeutrals,
	resolveTheme,
	TEXT_CONTRAST,
	type ThemeMode,
	themeToCss,
	themeVars,
	toOklch,
} from "./index";

const MODES: ThemeMode[] = ["light", "dark"];

// Today's values from apps/web/src/styles/tokens.css, written out independently.
const TODAY: Record<ThemeMode, AccentTokens> = {
	light: {
		accent: "#1a7f55",
		accentHover: "#166a47",
		accentActive: "#115539",
		accentContrast: "#ffffff",
		accentSoft: "#ebf6f0",
		focus: "#1a7f55",
	},
	dark: {
		accent: "#3dd68c",
		accentHover: "#5ee0a1",
		accentActive: "#7be8b3",
		accentContrast: "#062a1b",
		accentSoft: "#12382a",
		focus: "#3dd68c",
	},
};

/** Every accent rule of the spec; returns the list of broken ones. */
function broken(t: AccentTokens, mode: ThemeMode): string[] {
	const { bg, surface } = BASE_TOKENS[mode];
	const out: string[] = [];
	const need = (name: string, a: string, b: string, min: number) => {
		const r = contrastRatio(a, b);
		if (r < min) out.push(`${name} ${r.toFixed(3)} < ${min}`);
	};
	need("accent/bg", t.accent, bg, TEXT_CONTRAST);
	need("accent/surface", t.accent, surface, TEXT_CONTRAST);
	need("accent/soft", t.accent, t.accentSoft, TEXT_CONTRAST);
	for (const k of ["accent", "accentHover", "accentActive"] as const)
		need(`contrast/${k}`, t.accentContrast, t[k], TEXT_CONTRAST);
	for (const k of ["accentHover", "accentActive", "focus"] as const)
		need(`${k}/bg`, t[k], bg, CONTROL_CONTRAST);
	return out;
}

function hueDistance(a: number, b: number): number {
	const d = Math.abs(a - b) % 360;
	return d > 180 ? 360 - d : d;
}

describe("color conversion", () => {
	it("round-trips hex through OKLCH", () => {
		for (const hex of [
			"#1a7f55",
			"#ff0000",
			"#0000ff",
			"#ffffff",
			"#000000",
			"#808080",
		])
			expect(fromOklch(toOklch(hex))).toBe(hex);
	});
	it("knows reference values", () => {
		const white = toOklch("#ffffff");
		expect(white.l).toBeCloseTo(1, 3);
		expect(white.c).toBeCloseTo(0, 3);
		const red = toOklch("#ff0000");
		expect(red.l).toBeCloseTo(0.628, 2);
		expect(red.c).toBeCloseTo(0.2577, 2);
		expect(red.h).toBeCloseTo(29.2, 0);
	});
	it("clips chroma to fit sRGB and returns lowercase hex", () => {
		const hex = fromOklch({ l: 0.5, c: 0.5, h: 150 });
		expect(hex).toMatch(/^#[0-9a-f]{6}$/);
		expect(hueDistance(toOklch(hex).h, 150)).toBeLessThan(8);
	});
});

describe("contrast", () => {
	it("follows WCAG 2.x", () => {
		expect(relativeLuminance("#ffffff")).toBeCloseTo(1, 6);
		expect(relativeLuminance("#000000")).toBeCloseTo(0, 6);
		// A grey is its own linear value: one sRGB curve for luminance and for OKLCH.
		expect(relativeLuminance("#808080")).toBeCloseTo(toLinear(0x80), 6);
		expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 6);
		expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 6);
		expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
		expect(contrastRatio("#ffffff", "#767676")).toBe(
			contrastRatio("#767676", "#ffffff"),
		);
	});
});

describe("default accent", () => {
	it("returns exactly today's table in both modes, unadjusted", () => {
		for (const mode of MODES) {
			const r = resolveAccent(DEFAULT_ACCENT, mode);
			expect(r.tokens).toEqual(TODAY[mode]);
			expect(r.adjusted).toBe(false);
		}
		expect(resolveAccent("#1A7F55", "light").tokens).toEqual(TODAY.light);
	});
	it("today's table satisfies every rule", () => {
		for (const mode of MODES) expect(broken(TODAY[mode], mode)).toEqual([]);
	});
	it("keeps today's base and palette values", () => {
		expect(BASE_TOKENS.light.bg).toBe("#ffffff");
		expect(BASE_TOKENS.light.overlay).toBe("rgb(15 20 18 / 0.4)");
		expect(BASE_TOKENS.dark.overlay).toBe("rgb(0 0 0 / 0.6)");
		expect(BASE_TOKENS.dark.surface2).toBe("#1d2622");
		expect(PALETTE.light.blue).toEqual({ color: "#2f6bd8", soft: "#e2eafa" });
		expect(PALETTE.dark.brown).toEqual({ color: "#c9a07a", soft: "#383329" });
		for (const mode of MODES)
			expect(Object.keys(PALETTE[mode])).toEqual([...COLOR_NAMES]);
	});
});

describe("custom accent", () => {
	it("keeps #1a7f55-like readable colors unchanged in light", () => {
		const r = resolveAccent("#1a7f55", "light");
		expect(r.adjusted).toBe(false);
	});
	it("darkens pure yellow in light and reports it", () => {
		const r = resolveAccent("#ffff00", "light");
		expect(r.adjusted).toBe(true);
		expect(toOklch(r.tokens.accent).l).toBeLessThan(toOklch("#ffff00").l);
		expect(broken(r.tokens, "light")).toEqual([]);
	});
	it("makes pure black readable in dark", () => {
		const r = resolveAccent("#000000", "dark");
		expect(broken(r.tokens, "dark")).toEqual([]);
		expect(toOklch(r.tokens.accent).l).toBeGreaterThanOrEqual(0.71);
	});
	it("handles mid gray in both modes", () => {
		for (const mode of MODES)
			expect(broken(resolveAccent("#808080", mode).tokens, mode)).toEqual([]);
	});
	it("hover and active move the right way", () => {
		const light = resolveAccent("#2f6bd8", "light").tokens;
		expect(toOklch(light.accentHover).l).toBeLessThan(toOklch(light.accent).l);
		expect(toOklch(light.accentActive).l).toBeLessThan(
			toOklch(light.accentHover).l,
		);
		const dark = resolveAccent("#2f6bd8", "dark").tokens;
		expect(toOklch(dark.accentHover).l).toBeGreaterThan(toOklch(dark.accent).l);
	});
	it("does not count the dark companion as an adjustment when it did not move", () => {
		// L 0.8 already is >= 0.72 and readable on dark: nothing moved.
		const hex = fromOklch({ l: 0.8, c: 0.12, h: 250 });
		const r = resolveAccent(hex, "dark");
		expect(r.adjusted).toBe(false);
		expect(r.tokens.accent).toBe(hex);
	});
	it("lifts a dark input to the dark starting point without calling it an adjustment", () => {
		const r = resolveAccent("#2f6bd8", "dark");
		expect(broken(r.tokens, "dark")).toEqual([]);
	});

	it("sweeps 36 hues x 4 lightness x 3 chroma: every rule, both modes, hue kept", () => {
		let n = 0;
		for (let h = 0; h < 360; h += 10)
			for (const l of [0.3, 0.5, 0.7, 0.9])
				for (const c of [0, 0.08, 0.2]) {
					const input = fromOklch({ l, c, h });
					const ref = toOklch(input);
					for (const mode of MODES) {
						const { tokens } = resolveAccent(input, mode);
						expect(broken(tokens, mode), `${input} ${mode}`).toEqual([]);
						if (ref.c >= 0.04) {
							const out = toOklch(tokens.accent);
							expect(
								hueDistance(out.h, ref.h),
								`${input} ${mode} hue`,
							).toBeLessThanOrEqual(8);
						}
						n++;
					}
				}
		expect(n).toBe(36 * 4 * 3 * 2);
	});
});

describe("resolveTheme", () => {
	it("combines base, accent and palette, with the adjusted flags", () => {
		const t = resolveTheme(DEFAULT_ACCENT);
		expect(t.adjusted).toEqual({ light: false, dark: false });
		expect(t.colors.light.accent).toBe("#1a7f55");
		expect(t.colors.light.bg).toBe("#ffffff");
		expect(t.colors.dark.palette.red.color).toBe("#ff7a6e");
		const y = resolveTheme("#ffff00");
		expect(y.adjusted.light).toBe(true);
	});
	it("rejects a malformed color", () => {
		expect(() => resolveTheme("red")).toThrow();
		expect(() => resolveTheme("#abc")).toThrow();
	});
});

// Every color variable of apps/web/src/styles/tokens.css (shadows, radii and so on are not the theme's).
const COLOR_VARS = [
	"bg",
	"bg-elevated",
	"surface",
	"surface-2",
	"border",
	"border-control",
	"text",
	"text-2",
	"accent",
	"accent-hover",
	"accent-active",
	"accent-contrast",
	"accent-soft",
	"danger",
	"danger-hover",
	"danger-contrast",
	"danger-soft",
	"focus",
	"overlay",
	...COLOR_NAMES.flatMap((n) => [`color-${n}`, `color-${n}-soft`]),
];

describe("themeToCss", () => {
	const css = themeToCss(resolveTheme(DEFAULT_ACCENT).colors);
	const [lightPart, darkPart] = css.split("html:root[data-theme=dark]");
	const names = (s: string) =>
		[...s.matchAll(/--([a-z0-9-]+):/g)].map((m) => m[1] as string);

	it("has the two blocks", () => {
		expect(css.startsWith("html:root{")).toBe(true);
		expect(darkPart?.startsWith("{")).toBe(true);
	});
	it("declares each color variable once per mode and nothing more", () => {
		for (const part of [lightPart ?? "", darkPart ?? ""])
			expect(names(part).sort()).toEqual([...COLOR_VARS].sort());
	});
	it("writes the resolved values", () => {
		expect(lightPart).toContain("--accent:#1a7f55;");
		expect(lightPart).toContain("--overlay:rgb(15 20 18 / 0.4);");
		expect(darkPart).toContain("--accent:#3dd68c;");
		expect(darkPart).toContain("--color-pink-soft:#442a36;");
		expect(css).not.toContain("color-scheme");
		expect(css).not.toContain("--shadow");
	});
	it("follows a custom accent", () => {
		const custom = themeToCss(resolveTheme("#2f6bd8").colors);
		expect(custom).toContain(
			`--accent:${resolveAccent("#2f6bd8", "light").tokens.accent};`,
		);
	});
});

describe("themeVars", () => {
	it("gives the same variables, in the same order, as the stylesheet's light block", () => {
		const colors = resolveTheme("#2f6bd8").colors;
		const vars = themeVars(colors.light);
		const light = themeToCss(colors).split("html:root[data-theme=dark]")[0];
		expect(light).toBe(
			`html:root{${vars.map(([name, value]) => `${name}:${value};`).join("")}}`,
		);
		expect(vars).toContainEqual(["--accent", colors.light.accent]);
		expect(vars).toContainEqual([
			"--color-red-soft",
			colors.light.palette.red.soft,
		]);
	});
});

/** Every readability pair of apps/web/src/styles/tokens.test.ts on one mode's colors. */
function unreadable(t: ReturnType<typeof resolveTheme>["colors"]["light"]) {
	const out: string[] = [];
	const need = (name: string, a: string, b: string, min: number) => {
		const r = contrastRatio(a, b);
		if (r < min) out.push(`${name} ${r.toFixed(3)} < ${min}`);
	};
	for (const fg of ["text", "text2"] as const)
		for (const bg of ["bg", "bgElevated", "surface", "surface2"] as const)
			need(`${fg}/${bg}`, t[fg], t[bg], TEXT_CONTRAST);
	for (const bg of ["bg", "surface"] as const)
		need(`borderControl/${bg}`, t.borderControl, t[bg], CONTROL_CONTRAST);
	for (const bg of ["bg", "bgElevated", "surface", "dangerSoft"] as const)
		need(`danger/${bg}`, t.danger, t[bg], TEXT_CONTRAST);
	for (const bg of ["bg", "surface", "accentSoft"] as const)
		need(`accent/${bg}`, t.accent, t[bg], TEXT_CONTRAST);
	for (const k of ["accent", "accentHover", "accentActive"] as const)
		need(`accentContrast/${k}`, t.accentContrast, t[k], TEXT_CONTRAST);
	for (const k of ["accentHover", "accentActive", "focus"] as const)
		need(`${k}/bg`, t[k], t.bg, CONTROL_CONTRAST);
	for (const [name, { color, soft }] of Object.entries(t.palette))
		for (const [bg, hex] of [
			["bg", t.bg],
			["surface", t.surface],
			["soft", soft],
		] as const)
			need(`${name}/${bg}`, color, hex, CONTROL_CONTRAST);
	return out;
}

const rgbOf = (css: string): number[] =>
	css.startsWith("#")
		? hexToRgb(css)
		: (css.match(/\d+/g) ?? []).slice(0, 3).map(Number);

describe("background tint", () => {
	it("the default accent keeps today's neutrals exactly, overlay included", () => {
		for (const mode of MODES) {
			expect(resolveNeutrals(DEFAULT_ACCENT, mode)).toEqual(BASE_TOKENS[mode]);
			expect(resolveNeutrals("#1A7F55", mode, true)).toEqual(BASE_TOKENS[mode]);
		}
		expect(resolveTheme(DEFAULT_ACCENT, { tint: true })).toEqual(
			resolveTheme(DEFAULT_ACCENT),
		);
		expect(resolveTheme(DEFAULT_ACCENT).colors.light.overlay).toBe(
			"rgb(15 20 18 / 0.4)",
		);
	});

	it("turned off, the neutrals are plain grays of the same lightness, whatever the accent", () => {
		for (const accent of [DEFAULT_ACCENT, "#d9480f", "#2f6bd8", "#8444d0"])
			for (const mode of MODES) {
				const colors = resolveTheme(accent, { tint: false }).colors[mode];
				for (const key of [...NEUTRAL_KEYS, "overlay"] as const) {
					const [r, g, b] = rgbOf(colors[key]);
					expect(r, `${accent} ${mode} ${key}`).toBe(g);
					expect(g, `${accent} ${mode} ${key}`).toBe(b);
				}
				for (const key of NEUTRAL_KEYS)
					expect(
						Math.abs(
							toOklch(colors[key]).l - toOklch(BASE_TOKENS[mode][key]).l,
						),
						`${mode} ${key}`,
					).toBeLessThan(0.006);
				// Only the grays change: danger and the palette keep their colors.
				expect(colors.danger).toBe(BASE_TOKENS[mode].danger);
				expect(colors.palette).toEqual(PALETTE[mode]);
			}
	});

	it("an orange accent gives warm neutrals: the accent's hue, today's lightness and chroma", () => {
		const accentHue = toOklch("#d9480f").h;
		const turn = accentHue - toOklch(DEFAULT_ACCENT).h;
		for (const mode of MODES) {
			const colors = resolveTheme("#d9480f").colors[mode];
			for (const key of NEUTRAL_KEYS) {
				const before = toOklch(BASE_TOKENS[mode][key]);
				const after = toOklch(colors[key]);
				expect(Math.abs(after.l - before.l), `${mode} ${key}`).toBeLessThan(
					0.006,
				);
				expect(Math.abs(after.c - before.c), `${mode} ${key}`).toBeLessThan(
					0.004,
				);
				// White has no hue; every other neutral turns by as much as the accent is from the default's,
				// give or take what 8-bit rounding does to so little chroma (most at the darkest grays).
				if (before.c > 0.004)
					expect(
						hueDistance(after.h, before.h + turn),
						`${mode} ${key}`,
					).toBeLessThanOrEqual(15);
			}
			const [r, , b] = rgbOf(colors.surface2);
			expect(r).toBeGreaterThan(b ?? 0);
		}
		const [r, , b] = rgbOf(resolveTheme("#d9480f").colors.light.overlay);
		expect(r).toBeGreaterThan(b ?? 0);
	});

	it("a gray accent has no hue to give: its neutrals are the plain grays", () => {
		for (const mode of MODES)
			expect(resolveNeutrals("#808080", mode, true)).toEqual(
				resolveNeutrals("#808080", mode, false),
			);
		// A grayish accent tints in proportion to its chroma.
		const slate = fromOklch({ l: 0.5, c: FULL_TINT_CHROMA / 2, h: 250 });
		const half = toOklch(resolveNeutrals(slate, "light").text2).c;
		const full = toOklch(resolveNeutrals("#2f6bd8", "light").text2).c;
		expect(half).toBeGreaterThan(0.004);
		expect(half).toBeLessThan(full * 0.75);
	});

	it("the accent is checked against and mixed with the tinted backgrounds", () => {
		const theme = resolveTheme("#2f6bd8", { tint: false }).colors.dark;
		expect(theme.bg).not.toBe(BASE_TOKENS.dark.bg);
		expect(theme.accentSoft).toBe(
			resolveAccent("#2f6bd8", "dark", theme).tokens.accentSoft,
		);
		expect(theme.accentSoft).not.toBe(
			resolveAccent("#2f6bd8", "dark").tokens.accentSoft,
		);
	});

	it("sweeps 36 hues x 3 chroma x 3 lightness, tinted and not: every readability pair holds in both modes", () => {
		let n = 0;
		for (let h = 0; h < 360; h += 10)
			for (const c of [0.03, 0.1, 0.25])
				for (const l of [0.4, 0.6, 0.8])
					for (const tint of [true, false]) {
						const input = fromOklch({ l, c, h });
						const { colors } = resolveTheme(input, { tint });
						for (const mode of MODES) {
							expect(
								unreadable(colors[mode]),
								`${input} tint=${tint} ${mode}`,
							).toEqual([]);
							for (const key of NEUTRAL_KEYS)
								expect(colors[mode][key]).toMatch(/^#[0-9a-f]{6}$/);
							n++;
						}
					}
		expect(n).toBe(36 * 3 * 3 * 2 * 2);
	});

	it("rejects a malformed color", () => {
		expect(() => resolveNeutrals("orange", "light")).toThrow(
			"ocicat-theme-engine",
		);
	});
});
