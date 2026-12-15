import { fromOklch, hexToRgb, normalizeHex, rgbToHex, toOklch } from "./color";
import { CONTROL_CONTRAST, contrastRatio, TEXT_CONTRAST } from "./contrast";
import {
	BASE_TOKENS,
	type BaseTokens,
	DEFAULT_ACCENT,
	type ThemeMode,
} from "./palette";

/** The grays of the interface: backgrounds, borders and secondary text. Danger keeps its red. */
export const NEUTRAL_KEYS = [
	"bg",
	"bgElevated",
	"surface",
	"surface2",
	"border",
	"borderControl",
	"text",
	"text2",
] as const;
export type NeutralKey = (typeof NEUTRAL_KEYS)[number];

/**
 * An accent with at least this OKLCH chroma tints the neutrals fully; a grayer one tints them
 * proportionally less, so a gray accent (no meaningful hue) gives plain grays.
 */
export const FULL_TINT_CHROMA = 0.06;
/** A hue this close to the default accent's counts as the default's. */
const SAME_HUE = 0.5;
const STEP = 0.005;

/** Foreground neutrals and the backgrounds they must stay readable on (apps/web/src/styles/tokens.test.ts). */
const PAIRS: [NeutralKey, NeutralKey[], number][] = [
	["text", ["bg", "bgElevated", "surface", "surface2"], TEXT_CONTRAST],
	["text2", ["bg", "bgElevated", "surface", "surface2"], TEXT_CONTRAST],
	["borderControl", ["bg", "surface"], CONTROL_CONTRAST],
];

/** How far to turn the neutrals' hue and how much of their chroma to keep, for one accent. */
function tintOf(accent: string, tint: boolean): { turn: number; keep: number } {
	if (!tint) return { turn: 0, keep: 0 };
	const a = toOklch(accent);
	const turn = a.h - toOklch(DEFAULT_ACCENT).h;
	return { turn, keep: Math.min(1, a.c / FULL_TINT_CHROMA) };
}

function shift(hex: string, turn: number, keep: number): string {
	const o = toOklch(hex);
	return fromOklch({ l: o.l, c: o.c * keep, h: (o.h + turn + 360) % 360 });
}

/** `rgb(r g b / a)` with its color turned like the other neutrals, alpha kept. */
function shiftRgb(css: string, turn: number, keep: number): string {
	const m = css.match(/^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/);
	if (!m) return css;
	const [r, g, b] = hexToRgb(
		shift(rgbToHex(Number(m[1]), Number(m[2]), Number(m[3])), turn, keep),
	);
	return `rgb(${r} ${g} ${b} / ${m[4]})`;
}

/**
 * The neutrals of one mode for `accent`. With `tint`, each keeps its OKLCH lightness and chroma and
 * its hue turns by hue(accent) - hue(DEFAULT_ACCENT), so the default accent gives BASE_TOKENS
 * exactly; a gray accent (chroma under FULL_TINT_CHROMA) scales the chroma down with it. Without
 * `tint` the chroma is 0: plain grays of the same lightness. Text, secondary text and control
 * borders then move away from the backgrounds, if they have to, until every contrast pair holds.
 */
export function resolveNeutrals(
	accent: string,
	mode: ThemeMode,
	tint = true,
): BaseTokens {
	const input = normalizeHex(accent);
	if (!input) throw new Error(`ocicat-theme-engine: invalid color "${accent}"`);
	const base = BASE_TOKENS[mode];
	const { turn, keep } = tintOf(input, tint);
	if (
		tint &&
		(input === DEFAULT_ACCENT || (keep === 1 && Math.abs(turn) < SAME_HUE))
	)
		return { ...base };

	const out: BaseTokens = {
		...base,
		overlay: shiftRgb(base.overlay, turn, keep),
	};
	for (const key of NEUTRAL_KEYS) out[key] = shift(base[key], turn, keep);

	// Light pushes a foreground darker, dark lighter.
	const dir = mode === "light" ? -1 : 1;
	for (const [fg, bgs, min] of PAIRS) {
		const o = toOklch(out[fg]);
		for (let steps = 1; ; steps++) {
			if (bgs.every((bg) => contrastRatio(out[fg], out[bg]) >= min)) break;
			const l = o.l + dir * steps * STEP;
			out[fg] = fromOklch({ ...o, l });
			if (l <= 0 || l >= 1) break;
		}
	}
	return out;
}
