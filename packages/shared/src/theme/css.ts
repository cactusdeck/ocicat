// No math and no imports of the engine: the web uses this without loading it.
import type { ThemeColors } from "./palette";

const BASE_VARS = [
	["bg", "bg"],
	["bgElevated", "bg-elevated"],
	["surface", "surface"],
	["surface2", "surface-2"],
	["border", "border"],
	["borderControl", "border-control"],
	["text", "text"],
	["text2", "text-2"],
	["accent", "accent"],
	["accentHover", "accent-hover"],
	["accentActive", "accent-active"],
	["accentContrast", "accent-contrast"],
	["accentSoft", "accent-soft"],
	["danger", "danger"],
	["dangerHover", "danger-hover"],
	["dangerContrast", "danger-contrast"],
	["dangerSoft", "danger-soft"],
	["focus", "focus"],
	["overlay", "overlay"],
] as const;

/** One mode's colors as CSS custom properties (`--bg`, `--color-red-soft`, ...), in the order the stylesheet writes them. */
export function themeVars(mode: ThemeColors["light"]): [string, string][] {
	const vars: [string, string][] = BASE_VARS.map(([key, name]) => [
		`--${name}`,
		mode[key],
	]);
	for (const [name, v] of Object.entries(mode.palette))
		vars.push([`--color-${name}`, v.color], [`--color-${name}-soft`, v.soft]);
	return vars;
}

function block(mode: ThemeColors["light"]): string {
	return themeVars(mode)
		.map(([name, value]) => `${name}:${value};`)
		.join("");
}

/** Only colors: shadows, radii and color-scheme stay in tokens.css. */
export function themeToCss(colors: ThemeColors): string {
	return `html:root{${block(colors.light)}}html:root[data-theme=dark]{${block(colors.dark)}}`;
}
