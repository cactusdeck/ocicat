import { fromOklch, hexToRgb, normalizeHex, rgbToHex, toOklch } from "./color";
import { CONTROL_CONTRAST, contrastRatio, TEXT_CONTRAST } from "./contrast";
import {
	type AccentTokens,
	BASE_TOKENS,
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

/** Tokens for one accent whose "accent" is `accent` (lightness `l` of hue `h`, chroma `c`). */
function build(
	mode: ThemeMode,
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
		accentSoft: mix(accent, BASE_TOKENS[mode].bg, SOFT_MIX[mode]),
		focus: accent,
	};
}

function holds(t: AccentTokens, mode: ThemeMode): boolean {
	const { bg, surface } = BASE_TOKENS[mode];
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
 */
export function resolveAccent(
	hex: string,
	mode: ThemeMode,
): { tokens: AccentTokens; adjusted: boolean } {
	const input = normalizeHex(hex);
	if (!input) throw new Error(`ocicat-theme-engine: invalid color "${hex}"`);
	if (input === DEFAULT_ACCENT)
		return { tokens: { ...DEFAULT_ACCENT_TOKENS[mode] }, adjusted: false };

	const o = toOklch(input);
	const dir = mode === "light" ? -1 : 1;
	const start = mode === "light" ? o.l : Math.max(o.l, DARK_MIN_L);
	let steps = 0;
	for (;;) {
		const l = Math.min(1, Math.max(0, start + dir * steps * STEP));
		const accent =
			steps === 0 && start === o.l ? input : fromOklch({ l, c: o.c, h: o.h });
		const tokens = build(mode, accent, l, o.c, o.h);
		const atEnd = l === 0 || l === 1;
		if (holds(tokens, mode) || atEnd) {
			const adjusted = mode === "light" ? accent !== input : steps > 0;
			return { tokens, adjusted };
		}
		steps++;
	}
}

/** Every color of the interface for one accent, plus whether each mode had to correct it. */
export function resolveTheme(accent: string): {
	colors: ThemeColors;
	adjusted: Record<ThemeMode, boolean>;
} {
	const light = resolveAccent(accent, "light");
	const dark = resolveAccent(accent, "dark");
	return {
		colors: {
			light: { ...BASE_TOKENS.light, ...light.tokens, palette: PALETTE.light },
			dark: { ...BASE_TOKENS.dark, ...dark.tokens, palette: PALETTE.dark },
		},
		adjusted: { light: light.adjusted, dark: dark.adjusted },
	};
}
