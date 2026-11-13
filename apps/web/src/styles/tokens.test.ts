import { readFileSync } from "node:fs";
import { COLOR_NAMES } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";

const css = readFileSync(`${import.meta.dirname}/tokens.css`, "utf8");

function block(selector: string): Record<string, string> {
	const start = css.indexOf(`${selector} {`);
	const body = css.slice(start, css.indexOf("}", start));
	return Object.fromEntries(
		[...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((m) => [
			m[1] as string,
			(m[2] as string).toLowerCase(),
		]),
	);
}

function luminance(hex: string): number {
	const [r, g, b] = [1, 3, 5].map((i) => {
		const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	}) as [number, number, number];
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
		number,
		number,
	];
	return (hi + 0.05) / (lo + 0.05);
}

/** [foreground, background, minimum ratio] */
const PAIRS: [string, string, number][] = [
	["text", "bg", 4.5],
	["text", "surface", 4.5],
	["text", "surface-2", 4.5],
	["text", "bg-elevated", 4.5],
	["text-2", "bg-elevated", 4.5],
	["danger", "bg-elevated", 4.5],
	["text-2", "bg", 4.5],
	["text-2", "surface", 4.5],
	["text-2", "surface-2", 4.5],
	["accent", "bg", 4.5],
	["accent", "surface", 4.5],
	["accent", "accent-soft", 4.5],
	["accent-contrast", "accent", 4.5],
	["accent-contrast", "accent-hover", 4.5],
	["accent-contrast", "accent-active", 4.5],
	["danger", "bg", 4.5],
	["danger", "surface", 4.5],
	["danger", "danger-soft", 4.5],
	["danger-contrast", "danger", 4.5],
	["danger-contrast", "danger-hover", 4.5],
	["border-control", "bg", 3],
	["border-control", "surface", 3],
	["accent", "bg", 3], // focus ring (--focus = --accent)
	// Every project color is a non-text mark (WCAG 1.4.11): 3:1 on the surfaces and on its own tint.
	...COLOR_NAMES.flatMap((n): [string, string, number][] => [
		[`color-${n}`, "bg", 3],
		[`color-${n}`, "surface", 3],
		[`color-${n}`, `color-${n}-soft`, 3],
	]),
];

describe.each([
	[":root", "light"],
	[':root[data-theme="dark"]', "dark"],
])("tokens %s", (selector, name) => {
	const light = block(":root");
	const tokens = name === "light" ? light : { ...light, ...block(selector) };

	it.each(PAIRS)("%s on %s reaches %s:1", (fg, bg, min) => {
		const ratio = contrast(tokens[fg] as string, tokens[bg] as string);
		expect(
			ratio,
			`${name}: ${fg} on ${bg} = ${ratio.toFixed(2)}`,
		).toBeGreaterThanOrEqual(min);
	});
});
