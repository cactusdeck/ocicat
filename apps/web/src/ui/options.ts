import type { ColorName, ProjectIcon } from "@cactusdeck/pulso-shared";

/**
 * The palette and icon lists, copied here so the sidebar does not load the shared package's
 * runtime (zod and every schema) at startup. Types check them against the shared lists in both
 * directions, and options.test.ts compares the values.
 */
export const COLOR_OPTIONS = [
	"gray",
	"red",
	"orange",
	"amber",
	"green",
	"teal",
	"cyan",
	"blue",
	"indigo",
	"violet",
	"pink",
	"brown",
] as const satisfies readonly ColorName[];

export const ICON_OPTIONS = [
	"box",
	"rocket",
	"code",
	"bug",
	"book",
	"palette",
	"megaphone",
	"chart",
	"users",
	"calendar",
	"heart",
	"star",
	"flag",
	"globe",
	"phone",
	"briefcase",
] as const satisfies readonly ProjectIcon[];

/** Compile-time: fails if the shared lists gain a name this file lacks. */
type Complete<All extends string, Listed extends string> = [
	Exclude<All, Listed>,
] extends [never]
	? true
	: never;
export const _colorsComplete: Complete<
	ColorName,
	(typeof COLOR_OPTIONS)[number]
> = true;
export const _iconsComplete: Complete<
	ProjectIcon,
	(typeof ICON_OPTIONS)[number]
> = true;
