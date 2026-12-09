// OKLCH <-> sRGB hex. No dependencies, no top-level calls.

export interface Oklch {
	l: number;
	c: number;
	h: number;
}

/** "#rrggbb" in any case to lowercase; null for anything else (no shorthand, no names). */
export function normalizeHex(hex: string): string | null {
	return /^#[0-9a-f]{6}$/i.test(hex) ? hex.toLowerCase() : null;
}

export function hexToRgb(hex: string): [number, number, number] {
	const n = normalizeHex(hex);
	if (!n) throw new Error(`ocicat-theme-engine: invalid color "${hex}"`);
	return [
		Number.parseInt(n.slice(1, 3), 16),
		Number.parseInt(n.slice(3, 5), 16),
		Number.parseInt(n.slice(5, 7), 16),
	];
}

export function rgbToHex(r: number, g: number, b: number): string {
	const p = (v: number) =>
		Math.min(255, Math.max(0, Math.round(v)))
			.toString(16)
			.padStart(2, "0");
	return `#${p(r)}${p(g)}${p(b)}`;
}

export function toLinear(v: number): number {
	const s = v / 255;
	return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function fromLinear(v: number): number {
	const c = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
	return c * 255;
}

export function toOklch(hex: string): Oklch {
	const [R, G, B] = hexToRgb(hex);
	const r = toLinear(R);
	const g = toLinear(G);
	const b = toLinear(B);
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
	const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
	const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
	const c = Math.hypot(a, bb);
	const h = c < 1e-4 ? 0 : ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360;
	return { l: L, c, h };
}

/** Linear sRGB of an OKLCH color (may fall outside 0..1). */
function oklchToLinear(o: Oklch): [number, number, number] {
	const hr = (o.h * Math.PI) / 180;
	const a = o.c * Math.cos(hr);
	const b = o.c * Math.sin(hr);
	const l = (o.l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m = (o.l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s = (o.l - 0.0894841775 * a - 1.291485548 * b) ** 3;
	return [
		4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
		-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
		-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
	];
}

function inGamut(o: Oklch): boolean {
	const eps = 0.0005;
	return oklchToLinear(o).every((v) => v >= -eps && v <= 1 + eps);
}

/** Lowercase hex; when the color does not fit sRGB the chroma is reduced (lightness and hue are kept). */
export function fromOklch(o: Oklch): string {
	if (o.l >= 1) return "#ffffff";
	if (o.l <= 0) return "#000000";
	let c = Math.max(0, o.c);
	if (!inGamut({ ...o, c })) {
		let lo = 0;
		let hi = c;
		for (let i = 0; i < 24; i++) {
			const mid = (lo + hi) / 2;
			if (inGamut({ ...o, c: mid })) lo = mid;
			else hi = mid;
		}
		c = lo;
	}
	const [r, g, b] = oklchToLinear({ ...o, c });
	return rgbToHex(
		fromLinear(Math.min(1, Math.max(0, r))),
		fromLinear(Math.min(1, Math.max(0, g))),
		fromLinear(Math.min(1, Math.max(0, b))),
	);
}
