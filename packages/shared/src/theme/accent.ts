import { fromOklch, hexToRgb, normalizeHex, rgbToHex, toOklch } from "./color";
import { CONTROL_CONTRAST, contrastRatio, TEXT_CONTRAST } from "./contrast";
import { resolveNeutrals } from "./neutrals";
import {
	type AccentTokens,
	BASE_TOKENS,
	type BaseTokens,
	DEFAULT_ACCENT,
	DEFAULT_ACCENT_TOKENS,
	PALETTE,
	type ThemeColors,
	type ThemeMode,
} from "./palette";

const STEP = 0.005;
const DARK_MIN_L = 0.72;
const WHITE = "#ffffff";
const SOFT_MIX: Record<ThemeMode, number> = { light: 0.1, dark: 0.22 };

function mix(accent: string, bg: string, t: number): string {
	const a = hexToRgb(accent);
	const b = hexToRgb(bg);
	return rgbToHex(
		b[0] * (1 - t) + a[0] * t,
		b[1] * (1 - t) + a[1] * t,
		b[2] * (1 - t) + a[2] * t,
	);
}

/** The backgrounds an accent is checked against and mixed with. */
type Grounds = Pick<BaseTokens, "bg" | "surface">;

/** Tokens for one accent whose "accent" is `accent` (lightness `l` of hue `h`, chroma `c`). */
function build(
	mode: ThemeMode,
	grounds: Grounds,
	accent: string,
	l: number,
	c: number,
	h: number,
): AccentTokens {
	// Hover and active go darker in light and lighter in dark.
	const dir = mode === "light" ? -1 : 1;
	const accentHover = fromOklch({ l: l + dir * 0.05, c, h });
	const accentActive = fromOklch({ l: l + dir * 0.1, c, h });
	const dark = fromOklch({ l: 0.18, c: Math.min(c, 0.03), h });
	const worst = (fg: string) =>
		Math.min(
			contrastRatio(fg, accent),
			contrastRatio(fg, accentHover),
			contrastRatio(fg, accentActive),
		);
	return {
		accent,
		accentHover,
		accentActive,
		accentContrast: worst(WHITE) >= worst(dark) ? WHITE : dark,
		accentSoft: mix(accent, grounds.bg, SOFT_MIX[mode]),
		focus: accent,
	};
}

function holds(t: AccentTokens, { bg, surface }: Grounds): boolean {
	return (
		contrastRatio(t.accent, bg) >= TEXT_CONTRAST &&
		contrastRatio(t.accent, surface) >= TEXT_CONTRAST &&
		contrastRatio(t.accent, t.accentSoft) >= TEXT_CONTRAST &&
		contrastRatio(t.accentContrast, t.accent) >= TEXT_CONTRAST &&
		contrastRatio(t.accentContrast, t.accentHover) >= TEXT_CONTRAST &&
		contrastRatio(t.accentContrast, t.accentActive) >= TEXT_CONTRAST &&
		contrastRatio(t.accentHover, bg) >= CONTROL_CONTRAST &&
		contrastRatio(t.accentActive, bg) >= CONTROL_CONTRAST &&
		contrastRatio(t.focus, bg) >= CONTROL_CONTRAST
	);
}

/**
 * The accent of one mode. Light starts from the color as chosen and lowers its
 * OKLCH lightness; dark starts from the same hue at L >= 0.72 and raises it,
 * until every contrast rule holds. `adjusted` is true when light's accent is
 * not the one entered, or when dark had to move from its starting point.
 * `grounds` are the mode's backgrounds (today's by default; `resolveTheme` passes the tinted ones).
 */
export function resolveAccent(
	hex: string,
	mode: ThemeMode,
	grounds: Grounds = BASE_TOKENS[mode],
): { tokens: AccentTokens; adjusted: boolean } {
	const input = normalizeHex(hex);
	if (!input) throw new Error(`ocicat-theme-engine: invalid color "${hex}"`);
	const base = BASE_TOKENS[mode];
	if (
		input === DEFAULT_ACCENT &&
		grounds.bg === base.bg &&
		grounds.surface === base.surface
	)
		return { tokens: { ...DEFAULT_ACCENT_TOKENS[mode] }, adjusted: false };

	const o = toOklch(input);
	const dir = mode === "light" ? -1 : 1;
	const start = mode === "light" ? o.l : Math.max(o.l, DARK_MIN_L);
	let steps = 0;
	for (;;) {
		const l = Math.min(1, Math.max(0, start + dir * steps * STEP));
		const accent =
			steps === 0 && start === o.l ? input : fromOklch({ l, c: o.c, h: o.h });
		const tokens = build(mode, grounds, accent, l, o.c, o.h);
		const atEnd = l === 0 || l === 1;
		if (holds(tokens, grounds) || atEnd) {
			const adjusted = mode === "light" ? accent !== input : steps > 0;
			return { tokens, adjusted };
		}
		steps++;
	}
}

export interface ThemeOptions {
	/** The neutrals take the accent's hue (default); false = plain grays. */
	tint?: boolean;
}

/** Every color of the interface for one accent, plus whether each mode had to correct it. */
export function resolveTheme(
	accent: string,
	{ tint = true }: ThemeOptions = {},
): {
	colors: ThemeColors;
	adjusted: Record<ThemeMode, boolean>;
} {
	const mode = (m: ThemeMode) => {
		const neutrals = resolveNeutrals(accent, m, tint);
		const r = resolveAccent(accent, m, neutrals);
		return {
			colors: { ...neutrals, ...r.tokens, palette: PALETTE[m] },
			adjusted: r.adjusted,
		};
	};
	const light = mode("light");
	const dark = mode("dark");
	return {
		colors: { light: light.colors, dark: dark.colors },
		adjusted: { light: light.adjusted, dark: dark.adjusted },
	};
}
