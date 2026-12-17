import {
	DEFAULT_ACCENT,
	DEFAULT_PRIORITY_APPEARANCE,
	resolveTheme,
	ThemeDTO,
} from "@ocicat/shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { brandAssets, instanceSettings, workspaces } from "../db/schema";
import {
	expectDefined,
	seedMembership,
	seedSetup,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { gifImage, jpegImage, pngImage, webpImage } from "../testing/images";
import { as, rejection } from "../testing/taskFixtures";
import {
	addBrandAsset,
	getBrandAsset,
	getInstanceAppearance,
	getInstanceTheme,
	getWeekStartsOn,
	getWorkspaceAppearance,
	getWorkspaceTheme,
	updateInstanceAppearance,
	updateWorkspaceAppearance,
} from "./appearance";

const PNG = pngImage();
const JPEG = jpegImage();
const WEBP = webpImage();
const bytes = (s: string) => new TextEncoder().encode(s);
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const GIF = bytes("GIF89a\u0001\u0000");
const SVG = bytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
const HTML = bytes("<html><script>alert(1)</script></html>");

async function world() {
	const ctx = await createTestCtx();
	const { user: ana, workspace: wsA } = await seedSetup(ctx);
	const wsB = await seedWorkspace(ctx, { slug: "b", name: "B" });
	const carla = await seedUser(ctx, { name: "Carla" });
	await seedMembership(ctx, {
		workspaceId: wsB.id,
		userId: carla.id,
		role: "admin",
	});
	const dani = await seedUser(ctx, { name: "Dani" });
	await seedMembership(ctx, { workspaceId: wsA.id, userId: dani.id });
	const token = (scope: "read" | "write", userId: string): Actor => ({
		kind: "user",
		userId,
		via: "api",
		token: {
			id: "tok",
			workspaceId: wsA.id,
			scope,
			projectIds: null,
			clientName: null,
		},
	});
	return { ctx, ana, wsA, wsB, carla, dani, token, admin: as(ana.id) };
}

describe("getInstanceAppearance and getInstanceTheme", () => {
	it("give the defaults on a fresh installation, without a warning", async () => {
		const ctx = await createTestCtx();
		expect(await getInstanceAppearance(ctx)).toEqual({
			name: "Ocicat",
			accent: DEFAULT_ACCENT,
			logoLightId: null,
			logoDarkId: null,
			faviconId: null,
			loginImageId: null,
			loadingAnimationId: null,
			tintBackgrounds: true,
			priorities: DEFAULT_PRIORITY_APPEARANCE,
			weekStartsOn: 1,
		});
		const theme = await getInstanceTheme(ctx);
		expect(ThemeDTO.parse(theme)).toBeDefined();
		expect(theme).toMatchObject({
			version: 0,
			workspaceId: null,
			name: "Ocicat",
			accent: DEFAULT_ACCENT,
			logo: { light: null, dark: null },
			favicon: null,
			loginImage: null,
			tintBackgrounds: true,
			weekStartsOn: 1,
		});
		expect(theme.colors).toEqual(resolveTheme(DEFAULT_ACCENT).colors);
		expect(ctx.warnings).toEqual([]);
	});

	it("falls back to the defaults, with a warning, when the stored JSON is not valid", async () => {
		const ctx = await createTestCtx();
		await ctx.db
			.insert(instanceSettings)
			.values({ key: "appearance", value: "{not json" });
		expect((await getInstanceAppearance(ctx)).accent).toBe(DEFAULT_ACCENT);
		expect(ctx.warnings).toHaveLength(1);
		await ctx.db
			.update(instanceSettings)
			.set({ value: JSON.stringify({ accent: "red" }) })
			.where(eq(instanceSettings.key, "appearance"));
		expect(await getWeekStartsOn(ctx)).toBe(1);
		expect(ctx.warnings).toHaveLength(2);
	});

	it("warns once per unreadable value, not on every read", async () => {
		const ctx = await createTestCtx();
		await ctx.db
			.insert(instanceSettings)
			.values({ key: "appearance", value: '{"once":' });
		await getInstanceTheme(ctx);
		await getInstanceTheme(ctx);
		await getInstanceAppearance(ctx);
		expect(ctx.warnings).toHaveLength(1);
	});
});

describe("updateInstanceAppearance", () => {
	it("saves what changed, keeps the rest and raises the version", async () => {
		const w = await world();
		const theme = await updateInstanceAppearance(w.ctx, w.admin, {
			name: "Acme Boards",
			accent: "#2F6BD8",
			weekStartsOn: 0,
		});
		expect(theme).toMatchObject({
			version: 1,
			workspaceId: null,
			name: "Acme Boards",
			weekStartsOn: 0,
		});
		expect(theme.colors).toEqual(resolveTheme("#2f6bd8").colors);
		const second = await updateInstanceAppearance(w.ctx, w.admin, {
			priorities: {
				...DEFAULT_PRIORITY_APPEARANCE,
				urgent: { color: "red", icon: "flame" },
			},
		});
		expect(second.version).toBe(2);
		expect(await getInstanceAppearance(w.ctx)).toMatchObject({
			name: "Acme Boards",
			accent: "#2f6bd8",
			weekStartsOn: 0,
			priorities: { urgent: { color: "red", icon: "flame" } },
		});
		expect(await getWeekStartsOn(w.ctx)).toBe(0);
		expect((await getInstanceTheme(w.ctx)).version).toBe(2);
	});

	it("is for the administrators of the installation: a workspace admin and a token are forbidden", async () => {
		const w = await world();
		for (const actor of [
			as(w.carla.id),
			as(w.dani.id),
			w.token("write", w.ana.id),
			w.token("read", w.ana.id),
		]) {
			expect(
				(
					await rejection(
						updateInstanceAppearance(w.ctx, actor, { accent: "#112233" }),
					)
				)?.code,
			).toBe("forbidden");
		}
		expect((await getInstanceTheme(w.ctx)).version).toBe(0);
		expect(w.ctx.published).toEqual([]);
	});

	it("rejects an empty change and a logo that does not exist", async () => {
		const w = await world();
		expect(
			(await rejection(updateInstanceAppearance(w.ctx, w.admin, {})))?.code,
		).toBe("validation");
		const err = await rejection(
			updateInstanceAppearance(w.ctx, w.admin, { logoLightId: "nope" }),
		);
		expect(err).toMatchObject({
			code: "validation",
			details: { field: "logoLightId" },
		});
	});

	it("announces one theme event per workspace, only after the commit", async () => {
		const w = await world();
		w.ctx.published.length = 0;
		await updateInstanceAppearance(w.ctx, w.admin, { accent: "#aa3355" });
		expect(w.ctx.batches).toHaveLength(1);
		const events = w.ctx.published.map((p) => p.event);
		expect(events).toHaveLength(2);
		expect(events.map((e) => e.type)).toEqual(["theme", "theme"]);
		expect(
			events.map((e) => (e.type === "theme" ? e.workspaceId : null)).sort(),
		).toEqual([w.wsA.id, w.wsB.id].sort());
		expect(events.every((e) => e.type === "theme" && e.version === 1)).toBe(
			true,
		);
	});

	it("announces nothing when the transaction fails", async () => {
		const w = await world();
		const before = w.ctx.published.length;
		await rejection(
			updateInstanceAppearance(w.ctx, w.admin, {
				accent: "#aa3355",
				faviconId: "missing",
			}),
		);
		expect(w.ctx.published).toHaveLength(before);
		expect((await getInstanceTheme(w.ctx)).version).toBe(0);
		expect((await getInstanceAppearance(w.ctx)).accent).toBe(DEFAULT_ACCENT);
	});
});

describe("addBrandAsset", () => {
	it("stores a PNG, JPEG or WebP by its bytes and serves it back", async () => {
		const w = await world();
		for (const [data, type] of [
			[PNG, "image/png"],
			[JPEG, "image/jpeg"],
			[WEBP, "image/webp"],
		] as const) {
			const dto = await addBrandAsset(
				w.ctx,
				w.admin,
				{ workspaceId: null },
				data,
			);
			expect(dto).toEqual({
				id: dto.id,
				url: `/brand/${dto.id}`,
				contentType: type,
				size: data.byteLength,
			});
			expect(await getBrandAsset(w.ctx, dto.id)).toEqual({
				contentType: type,
				data,
			});
		}
		expect(await getBrandAsset(w.ctx, "unknown")).toBeNull();
	});

	it.each([
		["HTML named .png", HTML],
		["a GIF", GIF],
		["an SVG", SVG],
		["plain text", bytes("hello")],
	])("rejects %s with the valid types", async (_name, data) => {
		const w = await world();
		const err = await rejection(
			addBrandAsset(w.ctx, w.admin, { workspaceId: null }, data),
		);
		expect(err?.code).toBe("validation");
		expect(err?.details?.valid).toEqual([
			"image/png",
			"image/jpeg",
			"image/webp",
		]);
		expect(w.ctx.storedFiles.size).toBe(0);
		expect(await w.ctx.db.select().from(brandAssets)).toEqual([]);
	});

	it("rejects an empty file and one over 512 KB, accepts exactly 512 KB", async () => {
		const w = await world();
		expect(
			(
				await rejection(
					addBrandAsset(
						w.ctx,
						w.admin,
						{ workspaceId: null },
						new Uint8Array(0),
					),
				)
			)?.code,
		).toBe("validation");
		const big = new Uint8Array(512 * 1024 + 1);
		big.set(PNG);
		expect(
			(
				await rejection(
					addBrandAsset(w.ctx, w.admin, { workspaceId: null }, big),
				)
			)?.code,
		).toBe("validation");
		const edge = new Uint8Array(512 * 1024);
		edge.set(PNG);
		expect(
			(await addBrandAsset(w.ctx, w.admin, { workspaceId: null }, edge)).size,
		).toBe(512 * 1024);
		expect(w.ctx.storedFiles.size).toBe(1);
	});

	it("answers by permission first: nothing is stored for who cannot manage the owner", async () => {
		const w = await world();
		const cases: [Actor, string | null, string][] = [
			[as(w.carla.id), null, "forbidden"],
			[as(w.dani.id), w.wsA.id, "forbidden"],
			[w.token("write", w.ana.id), w.wsA.id, "forbidden"],
			[w.token("write", w.ana.id), null, "forbidden"],
			[as(w.carla.id), w.wsA.id, "not_found"],
		];
		for (const [actor, workspaceId, code] of cases)
			expect(
				(await rejection(addBrandAsset(w.ctx, actor, { workspaceId }, PNG)))
					?.code,
			).toBe(code);
		expect(w.ctx.storedFiles.size).toBe(0);
	});

	it("removes the stored file when the transaction fails", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		await ctx.db.insert(brandAssets).values({
			id: "dup",
			workspaceId: null,
			storageKey: "other-key",
			contentType: "image/png",
			size: 1,
			createdBy: null,
			createdAt: 0,
		});
		const seq = ["dup", "key-1"];
		ctx.newId = () => seq.shift() ?? crypto.randomUUID();
		const err = await rejection(
			addBrandAsset(ctx, as(user.id), { workspaceId: null }, PNG),
		);
		expect(err).not.toBeNull();
		expect(ctx.storedFiles.has("key-1")).toBe(false);
	});
});

describe("workspace appearance", () => {
	it("inherits the installation and overrides accent and logos", async () => {
		const w = await world();
		await updateInstanceAppearance(w.ctx, w.admin, { accent: "#2f6bd8" });
		const inst = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			PNG,
		);
		await updateInstanceAppearance(w.ctx, w.admin, {
			logoLightId: inst.id,
			faviconId: inst.id,
		});
		expect(await getWorkspaceAppearance(w.ctx, w.admin, w.wsA.id)).toEqual({
			accent: null,
			logoLightId: null,
			logoDarkId: null,
			loadingAnimationId: null,
			tintBackgrounds: null,
		});
		const inherited = await getWorkspaceTheme(w.ctx, as(w.dani.id), w.wsA.id);
		expect(inherited).toMatchObject({
			workspaceId: w.wsA.id,
			accent: "#2f6bd8",
			logo: { light: `/brand/${inst.id}`, dark: null },
			favicon: `/brand/${inst.id}`,
		});

		const own = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: w.wsA.id },
			JPEG,
		);
		const theme = await updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
			accent: "#aa3355",
			logoLightId: own.id,
		});
		expect(theme).toMatchObject({
			workspaceId: w.wsA.id,
			accent: "#aa3355",
			logo: { light: `/brand/${own.id}`, dark: null },
			favicon: `/brand/${inst.id}`,
		});
		expect(theme.colors).toEqual(resolveTheme("#aa3355").colors);
		// the other workspace is untouched
		expect(
			await getWorkspaceTheme(w.ctx, as(w.carla.id), w.wsB.id),
		).toMatchObject({
			accent: "#2f6bd8",
			logo: { light: `/brand/${inst.id}` },
		});
		// null inherits again
		const back = await updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
			accent: null,
			logoLightId: null,
		});
		expect(back).toMatchObject({
			accent: "#2f6bd8",
			logo: { light: `/brand/${inst.id}` },
		});
	});

	it("inherits the logos as a pair: a space with only a light logo never shows the installation's dark one", async () => {
		const w = await world();
		const light = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			PNG,
		);
		const dark = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			PNG,
		);
		await updateInstanceAppearance(w.ctx, w.admin, {
			logoLightId: light.id,
			logoDarkId: dark.id,
		});
		const own = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: w.wsA.id },
			PNG,
		);
		const theme = await updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
			logoLightId: own.id,
		});
		expect(theme.logo).toEqual({ light: `/brand/${own.id}`, dark: null });
		expect(
			(await getWorkspaceTheme(w.ctx, as(w.dani.id), w.wsA.id)).logo,
		).toEqual({ light: `/brand/${own.id}`, dark: null });
		// An accent alone keeps the installation's pair.
		expect(
			(
				await updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
					accent: "#aa3355",
					logoLightId: null,
				})
			).logo,
		).toEqual({ light: `/brand/${light.id}`, dark: `/brand/${dark.id}` });
	});

	it("the installation, not a workspace, owns priorities and the week start", async () => {
		const w = await world();
		await updateInstanceAppearance(w.ctx, w.admin, { weekStartsOn: 6 });
		const theme = await getWorkspaceTheme(w.ctx, w.admin, w.wsA.id);
		expect(theme.weekStartsOn).toBe(6);
		expect(theme.priorities).toEqual(DEFAULT_PRIORITY_APPEARANCE);
		const err = await rejection(
			updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
				weekStartsOn: 0,
			} as never),
		);
		expect(err?.code).toBe("validation");
	});

	it("is for workspace administrators; members read the theme but not the settings", async () => {
		const w = await world();
		expect(
			(
				await rejection(
					updateWorkspaceAppearance(w.ctx, as(w.dani.id), w.wsA.id, {
						accent: "#112233",
					}),
				)
			)?.code,
		).toBe("forbidden");
		expect(
			(
				await rejection(
					updateWorkspaceAppearance(w.ctx, as(w.carla.id), w.wsA.id, {
						accent: "#112233",
					}),
				)
			)?.code,
		).toBe("not_found");
		expect(
			(await rejection(getWorkspaceAppearance(w.ctx, as(w.dani.id), w.wsA.id)))
				?.code,
		).toBe("forbidden");
		for (const scope of ["read", "write"] as const) {
			const t = w.token(scope, w.ana.id);
			expect(
				(
					await rejection(
						updateWorkspaceAppearance(w.ctx, t, w.wsA.id, {
							accent: "#112233",
						}),
					)
				)?.code,
			).toBe("forbidden");
			expect(
				(await rejection(getWorkspaceAppearance(w.ctx, t, w.wsA.id)))?.code,
			).toBe("forbidden");
			expect((await getWorkspaceTheme(w.ctx, t, w.wsA.id)).workspaceId).toBe(
				w.wsA.id,
			);
		}
		expect(
			(await rejection(getWorkspaceTheme(w.ctx, as(w.carla.id), w.wsA.id)))
				?.code,
		).toBe("not_found");
		// a workspace admin can set their own
		const theme = await updateWorkspaceAppearance(
			w.ctx,
			as(w.carla.id),
			w.wsB.id,
			{
				accent: "#112233",
			},
		);
		expect(theme.accent).toBe("#112233");
	});

	it("only accepts logos of the same owner", async () => {
		const w = await world();
		const ofA = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: w.wsA.id },
			PNG,
		);
		const ofB = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: w.wsB.id },
			PNG,
		);
		const ofInstance = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			PNG,
		);
		for (const id of [ofB.id, ofInstance.id, "missing"]) {
			const err = await rejection(
				updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, { logoDarkId: id }),
			);
			expect(err).toMatchObject({
				code: "validation",
				details: { field: "logoDarkId" },
			});
		}
		for (const id of [ofA.id, ofB.id]) {
			const err = await rejection(
				updateInstanceAppearance(w.ctx, w.admin, { logoLightId: id }),
			);
			expect(err).toMatchObject({
				code: "validation",
				details: { field: "logoLightId" },
			});
		}
		expect(
			(
				await updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
					logoDarkId: ofA.id,
				})
			).logo.dark,
		).toBe(`/brand/${ofA.id}`);
	});

	it("raises the shared version and announces only to that workspace", async () => {
		const w = await world();
		w.ctx.published.length = 0;
		const theme = await updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
			accent: "#aa3355",
		});
		expect(theme.version).toBe(1);
		expect(w.ctx.published.map((p) => p.event)).toEqual([
			{ type: "theme", workspaceId: w.wsA.id, version: 1, at: w.ctx.now() },
		]);
		const [row] = await w.ctx.db
			.select()
			.from(workspaces)
			.where(eq(workspaces.id, w.wsA.id));
		expect(JSON.parse(expectDefined(row?.appearance))).toEqual({
			accent: "#aa3355",
			logoLightId: null,
			logoDarkId: null,
			loadingAnimationId: null,
			tintBackgrounds: null,
		});
		const next = await updateInstanceAppearance(w.ctx, w.admin, { name: "X" });
		expect(next.version).toBe(2);
	});

	it("goes back to inheriting when the stored workspace JSON is not valid, with a warning", async () => {
		const w = await world();
		await w.ctx.db
			.update(workspaces)
			.set({ appearance: "[]" })
			.where(eq(workspaces.id, w.wsA.id));
		expect((await getWorkspaceTheme(w.ctx, w.admin, w.wsA.id)).accent).toBe(
			DEFAULT_ACCENT,
		);
		expect(w.ctx.warnings).toHaveLength(1);
	});
});

/** `size` bytes of a PNG whose header says 64 × 64. */
const pngOf = (size: number) => pngImage(64, 64, size);
const MB = 1024 * 1024;
/** A PNG whose header (IHDR) says `width` × `height`: nothing decodes it. */
const pngSized = (width: number, height: number) => pngImage(width, height);

describe("the sign-in image", () => {
	it("an appearance saved before it existed reads whole, with loginImage null and no warning", async () => {
		const ctx = await createTestCtx();
		const priorities = {
			...DEFAULT_PRIORITY_APPEARANCE,
			urgent: { color: "red", icon: "flame" },
		};
		await ctx.db.insert(instanceSettings).values({
			key: "appearance",
			value: JSON.stringify({
				accent: "#2f6bd8",
				logoLightId: "light-1",
				logoDarkId: null,
				faviconId: "fav-1",
				priorities,
				weekStartsOn: 6,
			}),
		});
		expect(await getInstanceAppearance(ctx)).toEqual({
			name: "Ocicat",
			accent: "#2f6bd8",
			logoLightId: "light-1",
			logoDarkId: null,
			faviconId: "fav-1",
			loginImageId: null,
			loadingAnimationId: null,
			tintBackgrounds: true,
			priorities,
			weekStartsOn: 6,
		});
		const theme = await getInstanceTheme(ctx);
		expect(theme).toMatchObject({
			accent: "#2f6bd8",
			logo: { light: "/brand/light-1", dark: null },
			favicon: "/brand/fav-1",
			loginImage: null,
			weekStartsOn: 6,
		});
		expect(ctx.warnings).toEqual([]);
	});

	it("takes up to 2 MB with purpose login; a logo stays at 512 KB", async () => {
		const w = await world();
		const image = pngOf(1.5 * MB);
		const dto = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			image,
			"login",
		);
		expect(dto).toMatchObject({ contentType: "image/png", size: 1.5 * MB });
		for (const purpose of ["logo", undefined] as const) {
			const err = await rejection(
				addBrandAsset(w.ctx, w.admin, { workspaceId: null }, image, purpose),
			);
			expect(err).toMatchObject({
				code: "validation",
				text: { es: "El logo supera el máximo de 512 KB" },
				details: { field: "file" },
			});
		}
		expect(
			(
				await addBrandAsset(
					w.ctx,
					w.admin,
					{ workspaceId: null },
					pngOf(2 * MB),
					"login",
				)
			).size,
		).toBe(2 * MB);
		const over = await rejection(
			addBrandAsset(
				w.ctx,
				w.admin,
				{ workspaceId: null },
				pngOf(2 * MB + 1),
				"login",
			),
		);
		expect(over).toMatchObject({
			code: "validation",
			text: { es: "La imagen supera el máximo de 2 MB" },
			details: { field: "file", max: 2 * MB },
		});
		expect(w.ctx.storedFiles.size).toBe(2);
	});

	it("refuses a sign-in image over 8000 × 8000 pixels by its header, before storing it", async () => {
		const w = await world();
		const exact = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			pngSized(8000, 8000),
			"login",
		);
		expect(exact.contentType).toBe("image/png");
		for (const [width, height] of [
			[8001, 10],
			[10, 8001],
			[30_000, 30_000],
		] as const) {
			const err = await rejection(
				addBrandAsset(
					w.ctx,
					w.admin,
					{ workspaceId: null },
					pngSized(width, height),
					"login",
				),
			);
			expect(err).toMatchObject({
				code: "validation",
				text: { es: "La imagen supera el máximo de 8000 × 8000 píxeles" },
				details: { field: "file", maxWidth: 8000, maxHeight: 8000 },
			});
		}
		expect(w.ctx.storedFiles.size).toBe(1);
	});

	it("caps a logo or favicon the same way: they are shown without a session too", async () => {
		const w = await world();
		for (const owner of [null, w.wsA.id]) {
			const err = await rejection(
				addBrandAsset(
					w.ctx,
					w.admin,
					{ workspaceId: owner },
					pngSized(8001, 10),
				),
			);
			expect(err).toMatchObject({
				code: "validation",
				text: { es: "La imagen supera el máximo de 8000 × 8000 píxeles" },
				details: { field: "file", maxWidth: 8000, maxHeight: 8000 },
			});
		}
		expect(w.ctx.storedFiles.size).toBe(0);
	});

	it.each([
		["a PNG without its IHDR", "png"],
		["a JPEG without a frame header", "jpeg"],
		["a WebP without a bitstream it can read", "webp"],
	] as const)(
		"refuses %s, whatever its purpose: its size cannot be checked",
		async (_name, kind) => {
			const w = await world();
			const unreadable = {
				png: new Uint8Array([...PNG_SIGNATURE, ...new Uint8Array(40)]),
				jpeg: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xda]),
				webp: new Uint8Array([
					...bytes("RIFF"),
					0,
					0,
					0,
					0,
					...bytes("WEBPABCD"),
					...new Uint8Array(20),
				]),
			}[kind];
			for (const purpose of ["login", "logo"] as const) {
				const err = await rejection(
					addBrandAsset(
						w.ctx,
						w.admin,
						{ workspaceId: null },
						unreadable,
						purpose,
					),
				);
				expect(err).toMatchObject({
					code: "validation",
					text: { es: "No pudimos leer el tamaño de la imagen" },
					details: { field: "file" },
				});
			}
			expect(w.ctx.storedFiles.size).toBe(0);
		},
	);

	it.each([
		["an SVG", SVG],
		["HTML named .png", HTML],
		["a GIF", GIF],
	])("refuses %s as the sign-in image too", async (_name, data) => {
		const w = await world();
		const err = await rejection(
			addBrandAsset(w.ctx, w.admin, { workspaceId: null }, data, "login"),
		);
		expect(err).toMatchObject({
			code: "validation",
			details: { valid: ["image/png", "image/jpeg", "image/webp"] },
		});
		expect(w.ctx.storedFiles.size).toBe(0);
	});

	it("is for the installation only: purpose login on a workspace is a validation error", async () => {
		const w = await world();
		const err = await rejection(
			addBrandAsset(w.ctx, w.admin, { workspaceId: w.wsA.id }, PNG, "login"),
		);
		expect(err).toMatchObject({
			code: "validation",
			details: { field: "purpose" },
		});
		expect(w.ctx.storedFiles.size).toBe(0);
		// Permission still comes first.
		expect(
			(
				await rejection(
					addBrandAsset(
						w.ctx,
						as(w.dani.id),
						{ workspaceId: null },
						PNG,
						"login",
					),
				)
			)?.code,
		).toBe("forbidden");
	});

	it("saving it raises the theme version and every theme shows the installation's image", async () => {
		const w = await world();
		const image = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			pngOf(MB),
			"login",
		);
		const theme = await updateInstanceAppearance(w.ctx, w.admin, {
			loginImageId: image.id,
		});
		expect(theme.version).toBe(1);
		expect(theme.loginImage).toBe(`/brand/${image.id}`);
		expect((await getInstanceTheme(w.ctx)).loginImage).toBe(
			`/brand/${image.id}`,
		);
		// A space with its own accent and logos still shows the installation's image.
		const own = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: w.wsA.id },
			PNG,
		);
		const wsTheme = await updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
			accent: "#aa3355",
			logoLightId: own.id,
		});
		expect(wsTheme.loginImage).toBe(`/brand/${image.id}`);
		expect(
			(await getWorkspaceTheme(w.ctx, as(w.dani.id), w.wsA.id)).loginImage,
		).toBe(`/brand/${image.id}`);
		// Removing it is null again.
		const removed = await updateInstanceAppearance(w.ctx, w.admin, {
			loginImageId: null,
		});
		expect(removed.loginImage).toBeNull();
		expect(removed.version).toBe(3);
	});

	it("saving only the accent keeps the image, and the event names only the accent", async () => {
		const w = await world();
		const image = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			PNG,
			"login",
		);
		const fields: string[] = [];
		w.ctx.hooks.adminEvents = [
			async ({ event }) => {
				if (event.kind === "appearance.changed")
					fields.push(String(event.data.fields));
			},
		];
		await updateInstanceAppearance(w.ctx, w.admin, { loginImageId: image.id });
		const [before] = await w.ctx.db
			.select()
			.from(instanceSettings)
			.where(eq(instanceSettings.key, "appearance"));
		expect(JSON.parse(expectDefined(before?.value)).loginImageId).toBe(
			image.id,
		);
		for (const patch of [
			{ accent: "#aa3355" },
			{ name: "Taller" },
			{ logoLightId: null },
		])
			await updateInstanceAppearance(w.ctx, w.admin, patch);
		expect((await getInstanceAppearance(w.ctx)).loginImageId).toBe(image.id);
		expect((await getInstanceTheme(w.ctx)).loginImage).toBe(
			`/brand/${image.id}`,
		);
		expect(fields).toEqual(["loginImageId", "accent", "name", "logoLightId"]);
	});

	it("a 2 MB sign-in image cannot become a logo or the favicon, nor a space's image the sign-in one", async () => {
		const w = await world();
		const big = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			pngOf(1.5 * MB),
			"login",
		);
		for (const field of ["logoLightId", "logoDarkId", "faviconId"] as const) {
			const err = await rejection(
				updateInstanceAppearance(w.ctx, w.admin, { [field]: big.id }),
			);
			expect(err).toMatchObject({ code: "validation", details: { field } });
		}
		const ofSpace = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: w.wsA.id },
			PNG,
		);
		for (const id of [ofSpace.id, "missing"]) {
			const err = await rejection(
				updateInstanceAppearance(w.ctx, w.admin, { loginImageId: id }),
			);
			// Its own words: it is no logo.
			expect(err).toMatchObject({
				code: "validation",
				text: { es: "Esa imagen no existe o no es de la instalación" },
				details: { field: "loginImageId" },
			});
		}
		expect(
			await rejection(
				updateInstanceAppearance(w.ctx, w.admin, { logoLightId: "missing" }),
			),
		).toMatchObject({
			text: { es: "Ese logo no existe o no es de este dueño" },
			details: { field: "logoLightId" },
		});
		// A small installation image may be either.
		const small = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			PNG,
		);
		const theme = await updateInstanceAppearance(w.ctx, w.admin, {
			logoLightId: small.id,
			loginImageId: small.id,
		});
		expect(theme).toMatchObject({
			logo: { light: `/brand/${small.id}` },
			loginImage: `/brand/${small.id}`,
		});
		expect((await getInstanceTheme(w.ctx)).version).toBe(1);
	});

	it("a space's appearance has no sign-in image", async () => {
		const w = await world();
		const image = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			PNG,
			"login",
		);
		const err = await rejection(
			updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
				loginImageId: image.id,
			} as never),
		);
		expect(err?.code).toBe("validation");
	});
});

describe("the background tint", () => {
	it("an installation saved before it existed reads whole and tinted, keeping its accent", async () => {
		const ctx = await createTestCtx();
		await ctx.db.insert(instanceSettings).values({
			key: "appearance",
			value: JSON.stringify({
				accent: "#d9480f",
				logoLightId: null,
				logoDarkId: null,
				faviconId: null,
				loginImageId: null,
				priorities: DEFAULT_PRIORITY_APPEARANCE,
				weekStartsOn: 1,
			}),
		});
		const appearance = await getInstanceAppearance(ctx);
		expect(appearance.accent).toBe("#d9480f");
		expect(appearance.tintBackgrounds).toBe(true);
		const theme = await getInstanceTheme(ctx);
		expect(theme.tintBackgrounds).toBe(true);
		expect(theme.colors).toEqual(resolveTheme("#d9480f").colors);
		expect(ctx.warnings).toEqual([]);
	});

	it("a space saved before it existed keeps its accent and logo and inherits the tint", async () => {
		const w = await world();
		await updateInstanceAppearance(w.ctx, w.admin, { tintBackgrounds: false });
		await w.ctx.db
			.update(workspaces)
			.set({
				appearance: JSON.stringify({
					accent: "#aa3355",
					logoLightId: "own-1",
					logoDarkId: null,
				}),
			})
			.where(eq(workspaces.id, w.wsA.id));
		expect(await getWorkspaceAppearance(w.ctx, w.admin, w.wsA.id)).toEqual({
			accent: "#aa3355",
			logoLightId: "own-1",
			logoDarkId: null,
			loadingAnimationId: null,
			tintBackgrounds: null,
		});
		const theme = await getWorkspaceTheme(w.ctx, w.admin, w.wsA.id);
		expect(theme).toMatchObject({
			accent: "#aa3355",
			tintBackgrounds: false,
			logo: { light: "/brand/own-1" },
		});
		expect(theme.colors).toEqual(
			resolveTheme("#aa3355", { tint: false }).colors,
		);
		expect(w.ctx.warnings).toEqual([]);
	});

	it("the installation turns it off for every space that inherits; a space may choose its own", async () => {
		const w = await world();
		const off = await updateInstanceAppearance(w.ctx, w.admin, {
			accent: "#d9480f",
			tintBackgrounds: false,
		});
		expect(off.tintBackgrounds).toBe(false);
		expect(off.colors).toEqual(resolveTheme("#d9480f", { tint: false }).colors);
		const inherited = await getWorkspaceTheme(w.ctx, w.admin, w.wsA.id);
		expect(inherited.tintBackgrounds).toBe(false);
		expect(inherited.colors).toEqual(off.colors);

		const own = await updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
			tintBackgrounds: true,
		});
		expect(own).toMatchObject({ accent: "#d9480f", tintBackgrounds: true });
		expect(own.colors).toEqual(resolveTheme("#d9480f").colors);
		// The other space still follows the installation.
		expect(
			(await getWorkspaceTheme(w.ctx, as(w.carla.id), w.wsB.id))
				.tintBackgrounds,
		).toBe(false);
		// null inherits again.
		const back = await updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
			tintBackgrounds: null,
		});
		expect(back.tintBackgrounds).toBe(false);
		expect(back.colors).toEqual(off.colors);
	});

	it("saving only the tint keeps everything else, raises the version and announces it", async () => {
		const w = await world();
		await updateInstanceAppearance(w.ctx, w.admin, {
			name: "Taller",
			accent: "#2f6bd8",
			weekStartsOn: 0,
		});
		const fields: string[] = [];
		w.ctx.hooks.adminEvents = [
			async ({ event }) => {
				if (event.kind === "appearance.changed")
					fields.push(String(event.data.fields));
			},
		];
		w.ctx.published.length = 0;
		const theme = await updateInstanceAppearance(w.ctx, w.admin, {
			tintBackgrounds: false,
		});
		expect(theme).toMatchObject({
			version: 2,
			name: "Taller",
			accent: "#2f6bd8",
			weekStartsOn: 0,
			tintBackgrounds: false,
		});
		expect(await getInstanceAppearance(w.ctx)).toMatchObject({
			name: "Taller",
			accent: "#2f6bd8",
			weekStartsOn: 0,
			tintBackgrounds: false,
		});
		expect(fields).toEqual(["tintBackgrounds"]);
		expect(w.ctx.published.map((p) => p.event.type)).toEqual([
			"theme",
			"theme",
		]);
		// Saving the accent afterwards does not turn it back on.
		await updateInstanceAppearance(w.ctx, w.admin, { accent: "#aa3355" });
		expect((await getInstanceAppearance(w.ctx)).tintBackgrounds).toBe(false);
	});

	it("a space's tint takes only a yes, a no or null", async () => {
		const w = await world();
		expect(
			(
				await rejection(
					updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
						tintBackgrounds: "no" as unknown as boolean,
					}),
				)
			)?.code,
		).toBe("validation");
	});
});

describe("the loading animation", () => {
	const gifOf = (size: number) => gifImage(64, 64, size);

	it("an installation sets a GIF loading animation and its theme carries /brand/<id>", async () => {
		const w = await world();
		expect((await getInstanceTheme(w.ctx)).loadingAnimation).toBeNull();
		const gif = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			gifOf(0.9 * MB),
			"loading",
		);
		expect(gif).toMatchObject({
			contentType: "image/gif",
			size: Math.floor(0.9 * MB),
		});
		const theme = await updateInstanceAppearance(w.ctx, w.admin, {
			loadingAnimationId: gif.id,
		});
		expect(theme.loadingAnimation).toBe(`/brand/${gif.id}`);
		expect((await getInstanceAppearance(w.ctx)).loadingAnimationId).toBe(
			gif.id,
		);
		expect((await getInstanceTheme(w.ctx)).loadingAnimation).toBe(
			`/brand/${gif.id}`,
		);
		// Every space without its own inherits it.
		expect(
			(await getWorkspaceTheme(w.ctx, as(w.dani.id), w.wsA.id))
				.loadingAnimation,
		).toBe(`/brand/${gif.id}`);
		// An animated PNG or WebP is a PNG or WebP by its bytes: taken too.
		for (const data of [PNG, WEBP])
			expect(
				(
					await addBrandAsset(
						w.ctx,
						w.admin,
						{ workspaceId: null },
						data,
						"loading",
					)
				).contentType,
			).not.toBe("image/gif");
	});

	it("a space's own animation wins in its theme, null inherits the installation's", async () => {
		const w = await world();
		const base = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			gifImage(),
			"loading",
		);
		await updateInstanceAppearance(w.ctx, w.admin, {
			loadingAnimationId: base.id,
		});
		const own = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: w.wsA.id },
			gifImage(),
			"loading",
		);
		const theme = await updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
			loadingAnimationId: own.id,
		});
		expect(theme.loadingAnimation).toBe(`/brand/${own.id}`);
		expect(
			(await getWorkspaceAppearance(w.ctx, w.admin, w.wsA.id))
				.loadingAnimationId,
		).toBe(own.id);
		// The other space and the installation keep the installation's.
		expect(
			(await getWorkspaceTheme(w.ctx, as(w.carla.id), w.wsB.id))
				.loadingAnimation,
		).toBe(`/brand/${base.id}`);
		expect((await getInstanceTheme(w.ctx)).loadingAnimation).toBe(
			`/brand/${base.id}`,
		);
		// A space cannot point to the installation's image, nor the installation to a space's.
		expect(
			await rejection(
				updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
					loadingAnimationId: base.id,
				}),
			),
		).toMatchObject({
			code: "validation",
			details: { field: "loadingAnimationId" },
		});
		expect(
			await rejection(
				updateInstanceAppearance(w.ctx, w.admin, {
					loadingAnimationId: own.id,
				}),
			),
		).toMatchObject({
			code: "validation",
			details: { field: "loadingAnimationId" },
		});
		const back = await updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
			loadingAnimationId: null,
		});
		expect(back.loadingAnimation).toBe(`/brand/${base.id}`);
	});

	it("saving the accent keeps the animation", async () => {
		const w = await world();
		const gif = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			gifImage(),
			"loading",
		);
		await updateInstanceAppearance(w.ctx, w.admin, {
			loadingAnimationId: gif.id,
		});
		await updateInstanceAppearance(w.ctx, w.admin, { accent: "#aa3355" });
		expect((await getInstanceAppearance(w.ctx)).loadingAnimationId).toBe(
			gif.id,
		);
		const own = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: w.wsA.id },
			gifImage(),
			"loading",
		);
		await updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
			loadingAnimationId: own.id,
		});
		await updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
			accent: "#2f6bd8",
		});
		expect(
			(await getWorkspaceTheme(w.ctx, w.admin, w.wsA.id)).loadingAnimation,
		).toBe(`/brand/${own.id}`);
	});

	it("an appearance stored before it existed reads it as none, without a warning", async () => {
		const w = await world();
		await w.ctx.db.insert(instanceSettings).values({
			key: "appearance",
			value: JSON.stringify({
				accent: "#2f6bd8",
				logoLightId: null,
				logoDarkId: null,
				faviconId: null,
				loginImageId: null,
				tintBackgrounds: true,
				priorities: DEFAULT_PRIORITY_APPEARANCE,
				weekStartsOn: 1,
			}),
		});
		await w.ctx.db
			.update(workspaces)
			.set({
				appearance: JSON.stringify({
					accent: "#aa3355",
					logoLightId: null,
					logoDarkId: null,
					tintBackgrounds: null,
				}),
			})
			.where(eq(workspaces.id, w.wsA.id));
		expect(await getInstanceAppearance(w.ctx)).toMatchObject({
			accent: "#2f6bd8",
			loadingAnimationId: null,
		});
		expect(await getWorkspaceAppearance(w.ctx, w.admin, w.wsA.id)).toEqual({
			accent: "#aa3355",
			logoLightId: null,
			logoDarkId: null,
			loadingAnimationId: null,
			tintBackgrounds: null,
		});
		expect(
			(await getWorkspaceTheme(w.ctx, w.admin, w.wsA.id)).loadingAnimation,
		).toBeNull();
		expect(w.ctx.warnings).toEqual([]);
	});

	it("a GIF uploaded for the animation cannot become a logo or the favicon", async () => {
		const w = await world();
		const gif = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			gifImage(),
			"loading",
		);
		for (const field of [
			"logoLightId",
			"logoDarkId",
			"faviconId",
			"loginImageId",
		] as const) {
			const err = await rejection(
				updateInstanceAppearance(w.ctx, w.admin, { [field]: gif.id }),
			);
			expect(err).toMatchObject({
				code: "validation",
				text: { es: "Esa imagen solo sirve como animación de carga" },
				details: { field },
			});
		}
		const ofSpace = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: w.wsA.id },
			gifImage(),
			"loading",
		);
		for (const field of ["logoLightId", "logoDarkId"] as const)
			expect(
				await rejection(
					updateWorkspaceAppearance(w.ctx, w.admin, w.wsA.id, {
						[field]: ofSpace.id,
					}),
				),
			).toMatchObject({ code: "validation", details: { field } });
		// Nothing was saved.
		expect((await getInstanceTheme(w.ctx)).version).toBe(0);
	});

	it("an animation over 512 KB cannot become a logo", async () => {
		const w = await world();
		const big = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			pngOf(0.75 * MB),
			"loading",
		);
		for (const field of ["logoLightId", "logoDarkId", "faviconId"] as const) {
			const err = await rejection(
				updateInstanceAppearance(w.ctx, w.admin, { [field]: big.id }),
			);
			expect(err).toMatchObject({
				code: "validation",
				details: { field, max: 512 * 1024 },
			});
		}
		// As the animation it is fine; a 2 MB sign-in image is not.
		await updateInstanceAppearance(w.ctx, w.admin, {
			loadingAnimationId: big.id,
		});
		const login = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: null },
			pngOf(1.5 * MB),
			"login",
		);
		expect(
			await rejection(
				updateInstanceAppearance(w.ctx, w.admin, {
					loadingAnimationId: login.id,
				}),
			),
		).toMatchObject({
			code: "validation",
			text: { es: "La animación supera el máximo de 1 MB" },
			details: { field: "loadingAnimationId", max: MB },
		});
	});

	it("over 1 MB is refused at upload", async () => {
		const w = await world();
		expect(
			(
				await addBrandAsset(
					w.ctx,
					w.admin,
					{ workspaceId: null },
					gifOf(MB),
					"loading",
				)
			).size,
		).toBe(MB);
		for (const owner of [null, w.wsA.id]) {
			const err = await rejection(
				addBrandAsset(
					w.ctx,
					w.admin,
					{ workspaceId: owner },
					gifOf(MB + 1),
					"loading",
				),
			);
			expect(err).toMatchObject({
				code: "validation",
				text: { es: "La animación supera el máximo de 1 MB" },
				details: { field: "file", max: MB },
			});
		}
		// Its frames are capped like any brand image.
		expect(
			await rejection(
				addBrandAsset(
					w.ctx,
					w.admin,
					{ workspaceId: null },
					gifImage(8001, 10),
					"loading",
				),
			),
		).toMatchObject({
			code: "validation",
			details: { field: "file", maxWidth: 8000, maxHeight: 8000 },
		});
		expect(w.ctx.storedFiles.size).toBe(1);
	});

	it("a GIF with purpose logo is refused", async () => {
		const w = await world();
		for (const purpose of ["logo", "login", undefined] as const) {
			const err = await rejection(
				addBrandAsset(
					w.ctx,
					w.admin,
					{ workspaceId: null },
					gifImage(),
					purpose,
				),
			);
			expect(err).toMatchObject({
				code: "validation",
				details: { valid: ["image/png", "image/jpeg", "image/webp"] },
			});
		}
		for (const data of [SVG, HTML]) {
			const err = await rejection(
				addBrandAsset(w.ctx, w.admin, { workspaceId: null }, data, "loading"),
			);
			expect(err).toMatchObject({
				code: "validation",
				details: {
					valid: ["image/png", "image/jpeg", "image/webp", "image/gif"],
				},
			});
		}
		expect(w.ctx.storedFiles.size).toBe(0);
	});

	it("a workspace may upload a loading animation but not a sign-in image", async () => {
		const w = await world();
		const own = await addBrandAsset(
			w.ctx,
			w.admin,
			{ workspaceId: w.wsA.id },
			gifImage(),
			"loading",
		);
		expect(own.contentType).toBe("image/gif");
		expect(
			await rejection(
				addBrandAsset(w.ctx, w.admin, { workspaceId: w.wsA.id }, PNG, "login"),
			),
		).toMatchObject({ code: "validation", details: { field: "purpose" } });
		// Only who manages the space.
		expect(
			(
				await rejection(
					addBrandAsset(
						w.ctx,
						as(w.dani.id),
						{ workspaceId: w.wsA.id },
						gifImage(),
						"loading",
					),
				)
			)?.code,
		).toBe("forbidden");
	});
});
