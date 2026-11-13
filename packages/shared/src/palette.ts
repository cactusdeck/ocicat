import { z } from "zod";

/**
 * Closed palette of names, not free hex: each color has a light and a dark
 * version with checked contrast. The web resolves the values.
 */
export const COLOR_NAMES = [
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
] as const;
export const ColorName = z.enum(COLOR_NAMES);
export type ColorName = z.infer<typeof ColorName>;
