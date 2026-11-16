import { hexToRgb, toLinear } from "./color";

/** WCAG 2.x thresholds: normal text and interface controls. */
export const TEXT_CONTRAST = 4.5;
export const CONTROL_CONTRAST = 3;

export function relativeLuminance(hex: string): number {
	const [r, g, b] = hexToRgb(hex);
	return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** 1..21, symmetric. */
export function contrastRatio(a: string, b: string): number {
	const la = relativeLuminance(a);
	const lb = relativeLuminance(b);
	return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
