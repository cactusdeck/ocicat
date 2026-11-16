import {
	DEFAULT_ACCENT,
	DEFAULT_PRIORITY_APPEARANCE,
	resolveTheme,
	ThemeDTO,
} from "@cactusdeck/pulso-shared";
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

const PNG = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
const WEBP = new Uint8Array([
	...Array.from("RIFF", (c) => c.charCodeAt(0)),
	0,
	0,
	0,
	0,
	...Array.from("WEBP", (c) => c.charCodeAt(0)),
]);
const bytes = (s: string) => new TextEncoder().encode(s);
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
			name: "Pulso",
			accent: DEFAULT_ACCENT,
			logoLightId: null,
			logoDarkId: null,
			faviconId: null,
			priorities: DEFAULT_PRIORITY_APPEARANCE,
			weekStartsOn: 1,
		});
		const theme = await getInstanceTheme(ctx);
		expect(ThemeDTO.parse(theme)).toBeDefined();
		expect(theme).toMatchObject({
			version: 0,
			workspaceId: null,
			name: "Pulso",
			accent: DEFAULT_ACCENT,
			logo: { light: null, dark: null },
			favicon: null,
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
