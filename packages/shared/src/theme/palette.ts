// Today's values of apps/web/src/styles/tokens.css, copied once. Literals only.
import type { ColorName } from "../palette";

export type ThemeMode = "light" | "dark";

export const DEFAULT_ACCENT = "#1a7f55";

export interface BaseTokens {
	bg: string;
	bgElevated: string;
	surface: string;
	surface2: string;
	border: string;
	borderControl: string;
	text: string;
	text2: string;
	danger: string;
	dangerHover: string;
	dangerContrast: string;
	dangerSoft: string;
	/** A CSS color string (rgb with alpha), not hex. */
	overlay: string;
}

export interface AccentTokens {
	accent: string;
	accentHover: string;
	accentActive: string;
	accentContrast: string;
	accentSoft: string;
	focus: string;
}

export type PaletteColors = Record<ColorName, { color: string; soft: string }>;

export type ThemeColors = Record<
	ThemeMode,
	BaseTokens & AccentTokens & { palette: PaletteColors }
>;

export const BASE_TOKENS: Record<ThemeMode, BaseTokens> = {
	light: {
		bg: "#ffffff",
		bgElevated: "#ffffff",
		surface: "#f6f8f7",
		surface2: "#edf1ef",
		border: "#dde3e0",
		borderControl: "#768780",
		text: "#14201b",
		text2: "#55645d",
		danger: "#c4352b",
		dangerHover: "#a92b22",
		dangerContrast: "#ffffff",
		dangerSoft: "#fbe9e7",
		overlay: "rgb(15 20 18 / 0.4)",
	},
	dark: {
		bg: "#0f1412",
		bgElevated: "#161d1a",
		surface: "#161d1a",
		surface2: "#1d2622",
		border: "#2a3530",
		borderControl: "#6b7d74",
		text: "#e8efeb",
		text2: "#9dada5",
		danger: "#ff7a6e",
		dangerHover: "#ff958b",
		dangerContrast: "#2a0a07",
		dangerSoft: "#3a1815",
		overlay: "rgb(0 0 0 / 0.6)",
	},
};

/** The accent of today's default theme (DEFAULT_ACCENT), both modes. */
export const DEFAULT_ACCENT_TOKENS: Record<ThemeMode, AccentTokens> = {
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

export const PALETTE: Record<ThemeMode, PaletteColors> = {
	light: {
		gray: { color: "#6b7782", soft: "#eaecee" },
		red: { color: "#d4382c", soft: "#f9e3e1" },
		orange: { color: "#c4570a", soft: "#f7e7dd" },
		amber: { color: "#a56a00", soft: "#f2eadb" },
		green: { color: "#1a7f55", soft: "#dfede7" },
		teal: { color: "#0d7d85", soft: "#ddedee" },
		cyan: { color: "#0a7ca6", soft: "#ddedf3" },
		blue: { color: "#2f6bd8", soft: "#e2eafa" },
		indigo: { color: "#5b57d6", soft: "#e8e7f9" },
		violet: { color: "#8444d0", soft: "#eee5f8" },
		pink: { color: "#c63a80", soft: "#f7e3ed" },
		brown: { color: "#8a5f3c", soft: "#efe9e4" },
	},
	dark: {
		gray: { color: "#9aa6a0", soft: "#2e3431" },
		red: { color: "#ff7a6e", soft: "#442a26" },
		orange: { color: "#ff9a4d", soft: "#44311f" },
		amber: { color: "#f0b43c", soft: "#41371b" },
		green: { color: "#3dd68c", soft: "#193f2d" },
		teal: { color: "#3fd0d0", soft: "#1a3d3c" },
		cyan: { color: "#4cc3f0", soft: "#1c3b43" },
		blue: { color: "#6ea2ff", soft: "#243346" },
		indigo: { color: "#8f8cff", soft: "#2b2e46" },
		violet: { color: "#b58cff", soft: "#342e46" },
		pink: { color: "#ff7ab4", soft: "#442a36" },
		brown: { color: "#c9a07a", soft: "#383329" },
	},
};
