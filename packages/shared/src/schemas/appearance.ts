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

// Lives outside this file so the web can read it without loading the schemas (zod) at startup.
export { DEFAULT_PRIORITY_APPEARANCE } from "../theme/priorities";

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
	/**
	 * The image beside the card of the sign-in screens. Required here, so that a
	 * partial update without it never fills it in; an appearance stored before it
	 * existed reads it as null on the server.
	 */
	loginImageId: AssetId,
	/**
	 * The image shown while something takes a while to load (`purpose: "loading"`, may be an
	 * animated GIF, WebP or PNG); null = the Ocicat cat assembling. Required for the same reason as
	 * loginImageId.
	 */
	loadingAnimationId: AssetId,
	/**
	 * The backgrounds, borders and gray text take the accent's hue (true, the default) or are plain
	 * grays. Required here for the same reason as loginImageId; stored before it existed reads true.
	 */
	tintBackgrounds: z.boolean(),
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
	/** The space's own loading animation; null = the installation's. */
	loadingAnimationId: AssetId,
	/** Whether the neutrals take the accent's hue; null = the installation's choice. */
	tintBackgrounds: z.boolean().nullable(),
});
export type WorkspaceAppearance = z.infer<typeof WorkspaceAppearance>;

export const UpdateWorkspaceAppearanceInput =
	WorkspaceAppearance.partial().refine(atLeastOne, ATLEAST);
export type UpdateWorkspaceAppearanceInput = z.infer<
	typeof UpdateWorkspaceAppearanceInput
>;

export const BRAND_ASSET_MAX_BYTES = 512 * 1024;
/** The sign-in image (`purpose: "login"`), installation only; same types as a logo. */
export const LOGIN_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
/**
 * The widest and tallest brand image (logo, favicon or sign-in image), read from its header: they
 * are shown without a session, and a small file may declare a picture that would cost every
 * visitor's browser hundreds of megabytes to decode.
 */
export const BRAND_IMAGE_MAX_SIDE = 8000;
/** The loading animation (`purpose: "loading"`), of the installation or a space. */
export const LOADING_ANIMATION_MAX_BYTES = 1024 * 1024;
/**
 * What an uploaded brand image is for: a logo or favicon (512 KB), the sign-in image (2 MB) or the
 * loading animation (1 MB).
 */
export const BRAND_ASSET_PURPOSES = ["logo", "login", "loading"] as const;
export type BrandAssetPurpose = (typeof BRAND_ASSET_PURPOSES)[number];
export const BRAND_ASSET_MAX_BYTES_BY_PURPOSE: Record<
	BrandAssetPurpose,
	number
> = {
	logo: BRAND_ASSET_MAX_BYTES,
	login: LOGIN_IMAGE_MAX_BYTES,
	loading: LOADING_ANIMATION_MAX_BYTES,
};
export const BRAND_ASSET_TYPES = [
	"image/png",
	"image/jpeg",
	"image/webp",
] as const;
/** The types each purpose takes: a GIF only as the loading animation (never a logo or favicon). */
export function brandAssetTypesFor(
	purpose: BrandAssetPurpose,
): readonly string[] {
	return purpose === "loading"
		? [...BRAND_ASSET_TYPES, "image/gif"]
		: BRAND_ASSET_TYPES;
}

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
	/**
	 * The installation's sign-in image (`/brand/<id>`), also in a space's theme.
	 * Absent from an older installation's document: none.
	 */
	loginImage: z.string().nullable().default(null),
	/**
	 * The loading animation (`/brand/<id>`): the space's own, else the installation's. Absent from
	 * an older document: none (the Ocicat cat).
	 */
	loadingAnimation: z.string().nullable().default(null),
	/** Whether the neutrals of `colors` take the accent's hue (the space's choice, else the installation's). Absent from an older document: they did. */
	tintBackgrounds: z.boolean().default(true),
	priorities: PrioritiesAppearance,
	weekStartsOn: WeekStartSchema,
});
export type ThemeDTO = z.infer<typeof ThemeDTO>;
