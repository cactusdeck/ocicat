import { z } from "zod";
import type { WeekStart } from "../dates";
import { COLOR_NAMES, ColorName } from "../palette";
import type { ThemeColors } from "../theme/palette";
import { InstanceName } from "./common";
import type { Priority } from "./task";

/** `#rrggbb` only (so the theme engine never sees anything else), stored lowercase. Does not import the engine, to keep it out of the initial bundle. */
export const HexColor = z
	.string()
	.regex(/^#[0-9a-fA-F]{6}$/)
	.transform((v) => v.toLowerCase());
export type HexColor = z.infer<typeof HexColor>;

export const PRIORITY_ICON_NAMES = [
	"alert",
	"bars-3",
	"bars-2",
	"bars-1",
	"dash",
	"flame",
	"arrow-up",
	"arrow-down",
	"flag",
	"circle",
] as const;
export const PriorityIconName = z.enum(PRIORITY_ICON_NAMES);
export type PriorityIconName = z.infer<typeof PriorityIconName>;

export const PriorityAppearance = z.object({
	/** null = the secondary text color. */
	color: ColorName.nullable(),
	icon: PriorityIconName,
});
export type PriorityAppearance = z.infer<typeof PriorityAppearance>;

export const PrioritiesAppearance = z.object({
	urgent: PriorityAppearance,
	high: PriorityAppearance,
	medium: PriorityAppearance,
	low: PriorityAppearance,
	none: PriorityAppearance,
});
export type PrioritiesAppearance = Record<Priority, PriorityAppearance>;

/** What the app shows today. */
export const DEFAULT_PRIORITY_APPEARANCE: PrioritiesAppearance = {
	urgent: { color: null, icon: "alert" },
	high: { color: null, icon: "bars-3" },
	medium: { color: null, icon: "bars-2" },
	low: { color: null, icon: "bars-1" },
	none: { color: null, icon: "dash" },
};

/** Monday (default), Sunday, Saturday: `Date#getUTCDay` numbering. */
export const WEEK_STARTS = [1, 0, 6] as const;
export const WeekStartSchema = z.union([
	z.literal(1),
	z.literal(0),
	z.literal(6),
]) satisfies z.ZodType<WeekStart>;

const AssetId = z.string().min(1).max(100).nullable();

export const InstanceAppearance = z.object({
	name: InstanceName,
	accent: HexColor,
	logoLightId: AssetId,
	logoDarkId: AssetId,
	faviconId: AssetId,
	priorities: PrioritiesAppearance,
	weekStartsOn: WeekStartSchema,
});
export type InstanceAppearance = z.infer<typeof InstanceAppearance>;

const atLeastOne = (v: object) => Object.keys(v).length > 0;
const ATLEAST = { message: "Provide at least one field" };

export const UpdateInstanceAppearanceInput =
	InstanceAppearance.partial().refine(atLeastOne, ATLEAST);
export type UpdateInstanceAppearanceInput = z.infer<
	typeof UpdateInstanceAppearanceInput
>;

/** null = inherits from the installation. */
export const WorkspaceAppearance = z.object({
	accent: HexColor.nullable(),
	logoLightId: AssetId,
	logoDarkId: AssetId,
});
export type WorkspaceAppearance = z.infer<typeof WorkspaceAppearance>;

export const UpdateWorkspaceAppearanceInput =
	WorkspaceAppearance.partial().refine(atLeastOne, ATLEAST);
export type UpdateWorkspaceAppearanceInput = z.infer<
	typeof UpdateWorkspaceAppearanceInput
>;

export const BRAND_ASSET_MAX_BYTES = 512 * 1024;
export const BRAND_ASSET_TYPES = [
	"image/png",
	"image/jpeg",
	"image/webp",
] as const;

export const BrandAssetDTO = z.object({
	id: z.string(),
	/** "/brand/<id>" */
	url: z.string(),
	contentType: z.string(),
	size: z.number().int().nonnegative(),
});
export type BrandAssetDTO = z.infer<typeof BrandAssetDTO>;

/** Any CSS color the engine emits: `#rrggbb` or `rgb(r g b / a)`. */
const CssColor = z
	.string()
	.regex(
		/^(#[0-9a-fA-F]{6}|rgb\(\s*\d{1,3}\s+\d{1,3}\s+\d{1,3}(\s*\/\s*(0|1|0?\.\d+|\d{1,3}%))?\s*\))$/,
	);

const TOKEN_KEYS = [
	"bg",
	"bgElevated",
	"surface",
	"surface2",
	"border",
	"borderControl",
	"text",
	"text2",
	"danger",
	"dangerHover",
	"dangerContrast",
	"dangerSoft",
	"overlay",
	"accent",
	"accentHover",
	"accentActive",
	"accentContrast",
	"accentSoft",
	"focus",
] as const;

const ModeColors = z.object({
	...Object.fromEntries(TOKEN_KEYS.map((k) => [k, CssColor])),
	palette: z.object(
		Object.fromEntries(
			COLOR_NAMES.map((n) => [
				n,
				z.object({ color: CssColor, soft: CssColor }),
			]),
		),
	),
});

/** Zod twin of ThemeColors; lenient with unknown keys. */
export const ThemeColorsSchema = z.object({
	light: ModeColors,
	dark: ModeColors,
}) as unknown as z.ZodType<ThemeColors>;

export const ThemeDTO = z.object({
	/** Bumped on every appearance change; the live `theme` event carries it. */
	version: z.number().int().nonnegative(),
	workspaceId: z.string().nullable(),
	name: z.string(),
	accent: z.string(),
	colors: ThemeColorsSchema,
	adjusted: z.object({ light: z.boolean(), dark: z.boolean() }),
	/** Paths `/brand/<id>` or null, never absolute URLs. */
	logo: z.object({ light: z.string().nullable(), dark: z.string().nullable() }),
	favicon: z.string().nullable(),
	priorities: PrioritiesAppearance,
	weekStartsOn: WeekStartSchema,
});
export type ThemeDTO = z.infer<typeof ThemeDTO>;
