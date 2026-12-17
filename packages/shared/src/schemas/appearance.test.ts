import { describe, expect, it } from "vitest";
import { resolveTheme } from "../theme";
import {
	BRAND_ASSET_MAX_BYTES,
	BRAND_ASSET_MAX_BYTES_BY_PURPOSE,
	BRAND_ASSET_PURPOSES,
	BRAND_ASSET_TYPES,
	brandAssetTypesFor,
	DEFAULT_PRIORITY_APPEARANCE,
	HexColor,
	InstanceAppearance,
	LOADING_ANIMATION_MAX_BYTES,
	LOGIN_IMAGE_MAX_BYTES,
	PRIORITY_ICON_NAMES,
	PriorityAppearance,
	ThemeColorsSchema,
	ThemeDTO,
	UpdateInstanceAppearanceInput,
	UpdateWorkspaceAppearanceInput,
	WEEK_STARTS,
	WorkspaceAppearance,
} from "./appearance";

describe("HexColor", () => {
	it("rejects short, named and malformed values", () => {
		for (const bad of ["#abc", "red", "#12345g", "1a7f55", "#1a7f55ff", ""]) {
			expect(HexColor.safeParse(bad).success, bad).toBe(false);
		}
	});
	it("lowercases a valid color", () => {
		expect(HexColor.parse("#1A7F55")).toBe("#1a7f55");
	});
});

describe("priorities", () => {
	it("default appearance is what the app shows today", () => {
		expect(DEFAULT_PRIORITY_APPEARANCE).toEqual({
			urgent: { color: null, icon: "alert" },
			high: { color: null, icon: "bars-3" },
			medium: { color: null, icon: "bars-2" },
			low: { color: null, icon: "bars-1" },
			none: { color: null, icon: "dash" },
		});
	});
	it("rejects an unknown icon or color name", () => {
		expect(
			PriorityAppearance.safeParse({ color: null, icon: "star" }).success,
		).toBe(false);
		expect(
			PriorityAppearance.safeParse({ color: "chartreuse", icon: "flag" })
				.success,
		).toBe(false);
		expect(
			PriorityAppearance.safeParse({ color: "red", icon: "flag" }).success,
		).toBe(true);
		expect(PRIORITY_ICON_NAMES).toHaveLength(10);
	});
});

describe("instance appearance", () => {
	const full = {
		name: "  Acme  ",
		accent: "#1A7F55",
		logoLightId: null,
		logoDarkId: "b1",
		faviconId: null,
		loginImageId: null,
		loadingAnimationId: null,
		tintBackgrounds: true,
		priorities: DEFAULT_PRIORITY_APPEARANCE,
		weekStartsOn: 1,
	};
	it("parses a full value, trimming and normalizing", () => {
		const r = InstanceAppearance.parse(full);
		expect(r.name).toBe("Acme");
		expect(r.accent).toBe("#1a7f55");
	});
	it("only accepts the three week starts", () => {
		expect(WEEK_STARTS).toEqual([1, 0, 6]);
		expect(
			InstanceAppearance.safeParse({ ...full, weekStartsOn: 3 }).success,
		).toBe(false);
		expect(
			InstanceAppearance.safeParse({ ...full, weekStartsOn: 6 }).success,
		).toBe(true);
	});
	it("update needs at least one field", () => {
		expect(UpdateInstanceAppearanceInput.safeParse({}).success).toBe(false);
		expect(
			UpdateInstanceAppearanceInput.safeParse({ accent: "#abc" }).success,
		).toBe(false);
		expect(
			UpdateInstanceAppearanceInput.safeParse({ accent: "#ABCDEF" }).success,
		).toBe(true);
	});
	it("a partial update never fills in the sign-in image it does not name", () => {
		// Saving only the accent must not send (and so remove) the image.
		expect(UpdateInstanceAppearanceInput.parse({ accent: "#ABCDEF" })).toEqual({
			accent: "#abcdef",
		});
		expect(UpdateInstanceAppearanceInput.parse({ loginImageId: null })).toEqual(
			{ loginImageId: null },
		);
		// The full value names it: null when there is none.
		const { loginImageId: _, ...withoutImage } = full;
		expect(InstanceAppearance.safeParse(withoutImage).success).toBe(false);
	});
	it("the background tint is a yes or no, never filled in by a partial update", () => {
		expect(
			UpdateInstanceAppearanceInput.parse({ tintBackgrounds: false }),
		).toEqual({ tintBackgrounds: false });
		expect(UpdateInstanceAppearanceInput.parse({ accent: "#ABCDEF" })).toEqual({
			accent: "#abcdef",
		});
		expect(
			UpdateInstanceAppearanceInput.safeParse({ tintBackgrounds: null })
				.success,
		).toBe(false);
		const { tintBackgrounds: _, ...withoutTint } = full;
		expect(InstanceAppearance.safeParse(withoutTint).success).toBe(false);
	});
	it("InstanceAppearance requires loadingAnimationId; the update input does not fill it", () => {
		const { loadingAnimationId: _, ...withoutAnimation } = full;
		expect(InstanceAppearance.safeParse(withoutAnimation).success).toBe(false);
		expect(
			InstanceAppearance.parse({ ...full, loadingAnimationId: "a1" })
				.loadingAnimationId,
		).toBe("a1");
		expect(UpdateInstanceAppearanceInput.parse({ accent: "#ABCDEF" })).toEqual({
			accent: "#abcdef",
		});
		expect(
			UpdateInstanceAppearanceInput.parse({ loadingAnimationId: null }),
		).toEqual({ loadingAnimationId: null });
	});
	it("WorkspaceAppearance takes null to inherit", () => {
		const own = {
			accent: null,
			logoLightId: null,
			logoDarkId: null,
			tintBackgrounds: null,
		};
		expect(
			WorkspaceAppearance.parse({ ...own, loadingAnimationId: null })
				.loadingAnimationId,
		).toBeNull();
		expect(
			WorkspaceAppearance.parse({ ...own, loadingAnimationId: "a2" })
				.loadingAnimationId,
		).toBe("a2");
		expect(
			UpdateWorkspaceAppearanceInput.parse({ loadingAnimationId: null }),
		).toEqual({ loadingAnimationId: null });
		expect(UpdateWorkspaceAppearanceInput.parse({ accent: null })).toEqual({
			accent: null,
		});
	});
	it("workspace appearance inherits with null; update needs a field", () => {
		expect(
			WorkspaceAppearance.parse({
				accent: null,
				logoLightId: null,
				logoDarkId: null,
				loadingAnimationId: null,
				tintBackgrounds: null,
			}).accent,
		).toBeNull();
		// A space chooses the tint or inherits it (null); an update never fills it in.
		expect(
			UpdateWorkspaceAppearanceInput.parse({ tintBackgrounds: null }),
		).toEqual({ tintBackgrounds: null });
		expect(
			UpdateWorkspaceAppearanceInput.parse({ tintBackgrounds: false }),
		).toEqual({ tintBackgrounds: false });
		expect(UpdateWorkspaceAppearanceInput.parse({ accent: null })).toEqual({
			accent: null,
		});
		expect(UpdateWorkspaceAppearanceInput.safeParse({}).success).toBe(false);
		expect(
			UpdateWorkspaceAppearanceInput.safeParse({ accent: null }).success,
		).toBe(true);
	});
});

describe("brand assets", () => {
	it("limits", () => {
		expect(BRAND_ASSET_MAX_BYTES).toBe(524288);
		expect(LOGIN_IMAGE_MAX_BYTES).toBe(2 * 1024 * 1024);
		expect(BRAND_ASSET_TYPES).toEqual([
			"image/png",
			"image/jpeg",
			"image/webp",
		]);
	});
});

describe("the loading animation", () => {
	it("loading is a purpose capped at 1 MB and the only one that takes GIF", () => {
		expect(BRAND_ASSET_PURPOSES).toEqual(["logo", "login", "loading"]);
		expect(LOADING_ANIMATION_MAX_BYTES).toBe(1024 * 1024);
		expect(BRAND_ASSET_MAX_BYTES_BY_PURPOSE).toEqual({
			logo: BRAND_ASSET_MAX_BYTES,
			login: LOGIN_IMAGE_MAX_BYTES,
			loading: LOADING_ANIMATION_MAX_BYTES,
		});
		expect(brandAssetTypesFor("loading")).toEqual([
			"image/png",
			"image/jpeg",
			"image/webp",
			"image/gif",
		]);
		for (const purpose of ["logo", "login"] as const)
			expect(brandAssetTypesFor(purpose)).toEqual([...BRAND_ASSET_TYPES]);
	});
});

describe("ThemeDTO", () => {
	const { colors, adjusted } = resolveTheme("#1a7f55");
	const theme = {
		version: 3,
		workspaceId: null,
		name: "Ocicat",
		accent: "#1a7f55",
		colors,
		adjusted,
		logo: { light: null, dark: "/brand/x" },
		favicon: null,
		priorities: DEFAULT_PRIORITY_APPEARANCE,
		weekStartsOn: 1,
	};
	it("accepts the engine output, including the rgb overlay", () => {
		expect(ThemeColorsSchema.safeParse(colors).success).toBe(true);
		expect(ThemeDTO.safeParse(theme).success).toBe(true);
	});
	it("rejects a token that is not a color", () => {
		const bad = { ...colors, light: { ...colors.light, bg: "url(x)" } };
		expect(ThemeColorsSchema.safeParse(bad).success).toBe(false);
	});
	it("tolerates unknown keys", () => {
		expect(ThemeDTO.safeParse({ ...theme, extra: 1 }).success).toBe(true);
	});
	it("reads an older theme, without tintBackgrounds, as tinted", () => {
		expect(ThemeDTO.parse(theme).tintBackgrounds).toBe(true);
		expect(
			ThemeDTO.parse({ ...theme, tintBackgrounds: false }).tintBackgrounds,
		).toBe(false);
	});
	it("ThemeDTO without loadingAnimation reads null", () => {
		expect(ThemeDTO.parse(theme).loadingAnimation).toBeNull();
		expect(
			ThemeDTO.parse({ ...theme, loadingAnimation: "/brand/a3" })
				.loadingAnimation,
		).toBe("/brand/a3");
	});
	it("reads an older installation's theme, without loginImage, as having none", () => {
		expect(ThemeDTO.parse(theme).loginImage).toBeNull();
		expect(
			ThemeDTO.parse({ ...theme, loginImage: "/brand/b2" }).loginImage,
		).toBe("/brand/b2");
	});
});
