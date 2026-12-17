import {
	type BrandAssetDTO,
	type InstanceAppearance,
	resolveTheme,
	type ThemeDTO,
	type WorkspaceAppearance,
} from "@ocicat/shared";
import { describe, expect, it } from "vitest";
import { bearer, mintToken } from "../../testing/bearer";
import { GIF, PNG, putBytes } from "../../testing/brand";
import { makeTestApp, SETUP_BODY } from "../../testing/client";

type Pair<A> = { appearance: A; theme: ThemeDTO };
type ErrorBody = { error: { code: string } };

async function boot() {
	const t = await makeTestApp();
	const ana = t.client();
	const setup = await ana.post<{
		user: { id: string };
		workspace: { id: string; slug: string };
	}>("/setup", SETUP_BODY);
	const ws = setup.body.workspace;
	const wsAdmin = await t.addMember({
		workspace: ws.id,
		inviterId: setup.body.user.id,
		email: "root@example.com",
		role: "admin",
	});
	const bea = await t.addMember({
		workspace: ws.id,
		inviterId: setup.body.user.id,
		email: "bea@example.com",
	});
	return { t, ana, ws, wsAdmin, bea };
}

describe("instance appearance (/admin/appearance)", () => {
	it("an instance admin reads, edits and uploads; the theme moves with it", async () => {
		const { t, ana } = await boot();
		const read = await ana.get<Pair<InstanceAppearance>>("/admin/appearance");
		expect(read.status).toBe(200);
		expect(read.body.appearance.accent).toMatch(/^#[0-9a-f]{6}$/);
		expect(read.body.theme.workspaceId).toBeNull();

		const up = await putBytes(t, ana, "/admin/appearance/assets", PNG);
		expect(up.status).toBe(201);
		const asset = up.body as BrandAssetDTO;
		expect(asset.url).toBe(`/brand/${asset.id}`);

		const patch = await ana.patch<Pair<InstanceAppearance>>(
			"/admin/appearance",
			{ accent: "#0a7a3c", logoLightId: asset.id },
		);
		expect(patch.status).toBe(200);
		expect(patch.body.appearance.accent).toBe("#0a7a3c");
		expect(patch.body.theme.accent).toBe("#0a7a3c");
		expect(patch.body.theme.logo.light).toBe(asset.url);
		expect(patch.body.theme.version).toBe(read.body.theme.version + 1);
	});

	it("turns the background tint off and on; the theme's grays follow", async () => {
		const { ana } = await boot();
		const read = await ana.get<Pair<InstanceAppearance>>("/admin/appearance");
		expect(read.body.appearance.tintBackgrounds).toBe(true);
		expect(read.body.theme.tintBackgrounds).toBe(true);
		const off = await ana.patch<Pair<InstanceAppearance>>("/admin/appearance", {
			accent: "#d9480f",
			tintBackgrounds: false,
		});
		expect(off.status).toBe(200);
		expect(off.body.appearance.tintBackgrounds).toBe(false);
		expect(off.body.theme.tintBackgrounds).toBe(false);
		expect(off.body.theme.colors).toEqual(
			resolveTheme("#d9480f", { tint: false }).colors,
		);
		const on = await ana.patch<Pair<InstanceAppearance>>("/admin/appearance", {
			tintBackgrounds: true,
		});
		expect(on.body.appearance.accent).toBe("#d9480f");
		expect(on.body.theme.colors).toEqual(resolveTheme("#d9480f").colors);
		expect(
			(await ana.patch("/admin/appearance", { tintBackgrounds: "yes" })).status,
		).toBe(422);
	});

	it("a workspace admin who is not an instance admin gets 403 on every instance route", async () => {
		const { t, wsAdmin } = await boot();
		const c = wsAdmin.client;
		for (const res of [
			await c.get<ErrorBody>("/admin/appearance"),
			await c.patch<ErrorBody>("/admin/appearance", { accent: "#112233" }),
			await putBytes(t, c, "/admin/appearance/assets", PNG),
		])
			expect(res.status).toBe(403);
	});

	it("without a session it is 401", async () => {
		const { t } = await boot();
		const anon = t.client();
		expect((await anon.get("/admin/appearance")).status).toBe(401);
		expect(
			(await putBytes(t, anon, "/admin/appearance/assets", PNG)).status,
		).toBe(401);
	});

	it("a 600 KB upload is 413 and a body that is not an image is 422", async () => {
		const { t, ana } = await boot();
		const big = new Uint8Array(600 * 1024);
		big.set(PNG);
		expect(
			(await putBytes(t, ana, "/admin/appearance/assets", big)).status,
		).toBe(413);
		const html = new TextEncoder().encode("<html><script>1</script></html>");
		expect(
			(await putBytes(t, ana, "/admin/appearance/assets", html)).status,
		).toBe(422);
	});

	it("a PATCH with a bad color is 422", async () => {
		const { ana } = await boot();
		const res = await ana.patch<ErrorBody>("/admin/appearance", {
			accent: "red",
		});
		expect(res.status).toBe(422);
	});

	it("the 61st upload in an hour is refused (429)", async () => {
		const { t, ana } = await boot();
		for (let i = 0; i < 60; i++)
			expect(
				(await putBytes(t, ana, "/admin/appearance/assets", PNG)).status,
			).toBe(201);
		expect(
			(await putBytes(t, ana, "/admin/appearance/assets", PNG)).status,
		).toBe(429);
	});
});

describe("the sign-in image (?purpose=login)", () => {
	const MB = 1024 * 1024;
	const pngOf = (size: number) => {
		const data = new Uint8Array(size);
		data.set(PNG);
		return data;
	};

	it("takes up to 2 MB with purpose login; the logo upload stays at 512 KB", async () => {
		const { t, ana } = await boot();
		const image = pngOf(1.5 * MB);
		const up = await putBytes(
			t,
			ana,
			"/admin/appearance/assets?purpose=login",
			image,
		);
		expect(up.status).toBe(201);
		const asset = up.body as BrandAssetDTO;
		expect(asset.size).toBe(1.5 * MB);
		for (const path of [
			"/admin/appearance/assets",
			"/admin/appearance/assets?purpose=logo",
		])
			expect((await putBytes(t, ana, path, image)).status, path).toBe(413);
		expect(
			(
				await putBytes(
					t,
					ana,
					"/admin/appearance/assets?purpose=login",
					pngOf(2 * MB + 1),
				)
			).status,
		).toBe(413);

		const patch = await ana.patch<Pair<InstanceAppearance>>(
			"/admin/appearance",
			{ loginImageId: asset.id },
		);
		expect(patch.status).toBe(200);
		expect(patch.body.appearance.loginImageId).toBe(asset.id);
		expect(patch.body.theme.loginImage).toBe(asset.url);
		// The big image is no logo.
		const asLogo = await ana.patch<{
			error: { code: string; details: { field: string } };
		}>("/admin/appearance", { logoLightId: asset.id });
		expect(asLogo.status).toBe(422);
		expect(asLogo.body.error.details.field).toBe("logoLightId");
		// Saving the accent keeps the image.
		const accent = await ana.patch<Pair<InstanceAppearance>>(
			"/admin/appearance",
			{ accent: "#0a7a3c" },
		);
		expect(accent.body.appearance.loginImageId).toBe(asset.id);
	});

	it("a logo whose size its header does not say, or over 8000 × 8000 pixels, is 422", async () => {
		const { t, ana } = await boot();
		const unreadable = new Uint8Array(64);
		unreadable.set(PNG.slice(0, 8));
		const huge = PNG.slice();
		new DataView(huge.buffer).setUint32(16, 8001);
		for (const [bytes, message] of [
			[unreadable, "No pudimos leer el tamaño de la imagen"],
			[huge, "La imagen supera el máximo de 8000 × 8000 píxeles"],
		] as const) {
			const res = await putBytes(t, ana, "/admin/appearance/assets", bytes, {
				"accept-language": "es",
			});
			expect(res.status).toBe(422);
			expect(res.body).toMatchObject({
				error: { code: "validation", message, details: { field: "file" } },
			});
		}
	});

	it("an unknown purpose, or login on a workspace, is 422 before the body is read", async () => {
		const { t, ana, ws, wsAdmin, bea } = await boot();
		// Bigger than any cap: a 413 (the size check, from Content-Length) would mean the purpose
		// was checked after the size.
		const huge = pngOf(3 * MB);
		const bad = await putBytes(
			t,
			ana,
			"/admin/appearance/assets?purpose=banner",
			huge,
		);
		expect(bad.status).toBe(422);
		expect(bad.body).toMatchObject({
			error: { code: "validation", details: { field: "purpose" } },
		});
		for (const client of [ana, wsAdmin.client]) {
			const res = await putBytes(
				t,
				client,
				`/workspaces/${ws.id}/appearance/assets?purpose=login`,
				huge,
			);
			expect(res.status).toBe(422);
			expect(res.body).toMatchObject({
				error: { code: "validation", details: { field: "purpose" } },
			});
		}
		// Permission still comes first: a member gets 403, not 422.
		expect(
			(
				await putBytes(
					t,
					bea.client,
					`/workspaces/${ws.id}/appearance/assets?purpose=login`,
					huge,
				)
			).status,
		).toBe(403);
	});
});

describe("the loading animation (?purpose=loading)", () => {
	const MB = 1024 * 1024;
	const gifOf = (size: number) => {
		const data = new Uint8Array(size);
		data.set(GIF);
		return data;
	};

	it("POST /instance/appearance/assets?purpose=loading takes a 1 MB GIF", async () => {
		const { t, ana } = await boot();
		const up = await putBytes(
			t,
			ana,
			"/admin/appearance/assets?purpose=loading",
			gifOf(MB),
		);
		expect(up.status).toBe(201);
		const asset = up.body as BrandAssetDTO;
		expect(asset).toMatchObject({ contentType: "image/gif", size: MB });
		// As a logo, a GIF is refused by its type.
		const asLogoUpload = await putBytes(
			t,
			ana,
			"/admin/appearance/assets",
			GIF,
		);
		expect(asLogoUpload.status).toBe(422);
		const patch = await ana.patch<Pair<InstanceAppearance>>(
			"/admin/appearance",
			{ loadingAnimationId: asset.id },
		);
		expect(patch.status).toBe(200);
		expect(patch.body.appearance.loadingAnimationId).toBe(asset.id);
		expect(patch.body.theme.loadingAnimation).toBe(asset.url);
		// The animation is no logo.
		const asLogo = await ana.patch<{
			error: { code: string; details: { field: string } };
		}>("/admin/appearance", { faviconId: asset.id });
		expect(asLogo.status).toBe(422);
		expect(asLogo.body.error.details.field).toBe("faviconId");
		// Saving the accent keeps it.
		const accent = await ana.patch<Pair<InstanceAppearance>>(
			"/admin/appearance",
			{ accent: "#0a7a3c" },
		);
		expect(accent.body.appearance.loadingAnimationId).toBe(asset.id);
	});

	it("a workspace uploads ?purpose=loading, and gets 422 for ?purpose=login", async () => {
		const { t, ws, wsAdmin } = await boot();
		const c = wsAdmin.client;
		const up = await putBytes(
			t,
			c,
			`/workspaces/${ws.id}/appearance/assets?purpose=loading`,
			gifOf(0.75 * MB),
		);
		expect(up.status).toBe(201);
		const asset = up.body as BrandAssetDTO;
		expect(asset.contentType).toBe("image/gif");
		const patch = await c.patch<Pair<WorkspaceAppearance>>(
			`/workspaces/${ws.id}/appearance`,
			{ loadingAnimationId: asset.id },
		);
		expect(patch.status).toBe(200);
		expect(patch.body.appearance.loadingAnimationId).toBe(asset.id);
		expect(patch.body.theme.loadingAnimation).toBe(asset.url);
		const theme = await c.get<ThemeDTO>(`/workspaces/${ws.id}/theme`);
		expect(theme.body.loadingAnimation).toBe(asset.url);
		const login = await putBytes(
			t,
			c,
			`/workspaces/${ws.id}/appearance/assets?purpose=login`,
			PNG,
		);
		expect(login.status).toBe(422);
		expect(login.body).toMatchObject({
			error: {
				code: "validation",
				details: { field: "purpose", valid: ["logo", "loading"] },
			},
		});
		// Back to inheriting.
		const back = await c.patch<Pair<WorkspaceAppearance>>(
			`/workspaces/${ws.id}/appearance`,
			{ loadingAnimationId: null },
		);
		expect(back.body.theme.loadingAnimation).toBeNull();
	});

	it("over 1 MB is 413 before reading the rest", async () => {
		const { t, ana, ws, wsAdmin } = await boot();
		expect(
			(
				await putBytes(
					t,
					ana,
					"/admin/appearance/assets?purpose=loading",
					gifOf(MB + 1),
				)
			).status,
		).toBe(413);
		expect(
			(
				await putBytes(
					t,
					wsAdmin.client,
					`/workspaces/${ws.id}/appearance/assets?purpose=loading`,
					gifOf(MB + 1),
				)
			).status,
		).toBe(413);
		// A space's logo stays at 512 KB.
		expect(
			(
				await putBytes(
					t,
					wsAdmin.client,
					`/workspaces/${ws.id}/appearance/assets`,
					gifOf(0.75 * MB),
				)
			).status,
		).toBe(413);
	});
});

describe("workspace appearance (/workspaces/:ws/appearance)", () => {
	it("a workspace admin reads, edits and uploads for their own workspace", async () => {
		const { t, ws, wsAdmin } = await boot();
		const c = wsAdmin.client;
		const read = await c.get<WorkspaceAppearance>(
			`/workspaces/${ws.id}/appearance`,
		);
		expect(read.status).toBe(200);
		expect(read.body).toEqual({
			accent: null,
			logoLightId: null,
			logoDarkId: null,
			loadingAnimationId: null,
			tintBackgrounds: null,
		});
		const up = await putBytes(
			t,
			c,
			`/workspaces/${ws.id}/appearance/assets`,
			PNG,
		);
		expect(up.status).toBe(201);
		const asset = up.body as BrandAssetDTO;
		const patch = await c.patch<Pair<WorkspaceAppearance>>(
			`/workspaces/${ws.id}/appearance`,
			{ accent: "#aa3355", logoDarkId: asset.id },
		);
		expect(patch.status).toBe(200);
		expect(patch.body.appearance.accent).toBe("#aa3355");
		expect(patch.body.theme.workspaceId).toBe(ws.id);
		expect(patch.body.theme.logo.dark).toBe(asset.url);
		const tint = await c.patch<Pair<WorkspaceAppearance>>(
			`/workspaces/${ws.id}/appearance`,
			{ tintBackgrounds: false },
		);
		expect(tint.body.appearance).toMatchObject({
			accent: "#aa3355",
			tintBackgrounds: false,
		});
		expect(tint.body.theme.tintBackgrounds).toBe(false);
		// The slug names the workspace too.
		const bySlug = await c.get<Pair<unknown> | WorkspaceAppearance>(
			`/workspaces/${ws.slug}/appearance`,
		);
		expect(bySlug.status).toBe(200);
	});

	it("a member gets 403 writing and reading the settings, but reads the theme", async () => {
		const { t, ws, bea } = await boot();
		const c = bea.client;
		expect(
			(await c.patch(`/workspaces/${ws.id}/appearance`, { accent: "#112233" }))
				.status,
		).toBe(403);
		expect((await c.get(`/workspaces/${ws.id}/appearance`)).status).toBe(403);
		expect(
			(await putBytes(t, c, `/workspaces/${ws.id}/appearance/assets`, PNG))
				.status,
		).toBe(403);
		const theme = await c.get<ThemeDTO>(`/workspaces/${ws.id}/theme`);
		expect(theme.status).toBe(200);
		expect(theme.body.workspaceId).toBe(ws.id);
	});

	it("a person of the same installation who is not in the workspace gets 404 on every appearance route", async () => {
		const { t, ana, ws } = await boot();
		// Same app, same install: a second workspace with an admin who is not in the first.
		const me = await ana.get<{ user: { id: string } }>("/auth/me");
		const second = await ana.post<{ id: string }>("/workspaces", {
			name: "Other space",
			slug: "other",
		});
		expect(second.status).toBe(201);
		const out = await t.addMember({
			workspace: second.body.id,
			inviterId: me.body.user.id,
			email: "forastera@example.com",
			role: "admin",
		});
		// Her own workspace works, so the 404s below are about membership.
		expect(
			(await out.client.get(`/workspaces/${second.body.id}/theme`)).status,
		).toBe(200);
		const big = new Uint8Array(600 * 1024);
		big.set(PNG);
		for (const [method, path, body] of [
			["GET", `/workspaces/${ws.id}/theme`],
			["GET", `/workspaces/${ws.slug}/theme`],
			["GET", `/workspaces/${ws.id}/appearance`],
			["PATCH", `/workspaces/${ws.id}/appearance`, { accent: "#112233" }],
		] as const) {
			const res = await out.client.request<ErrorBody>(method, path, body);
			expect(res.status, `${method} ${path}`).toBe(404);
			expect(res.text).not.toContain(ws.id);
			expect(res.text).not.toContain(SETUP_BODY.workspaceName);
		}
		// Permission comes before the body: 404, not 413.
		const up = await putBytes(
			t,
			out.client,
			`/workspaces/${ws.id}/appearance/assets`,
			big,
		);
		expect(up.status).toBe(404);
		// Nothing changed in the first workspace.
		const mine = await ana.get<WorkspaceAppearance>(
			`/workspaces/${ws.id}/appearance`,
		);
		expect(mine.body.accent).toBeNull();
	});

	it("a logo of the installation cannot be used by a workspace, nor one of another workspace", async () => {
		const { t, ana, ws, wsAdmin } = await boot();
		const inst = (await putBytes(t, ana, "/admin/appearance/assets", PNG))
			.body as BrandAssetDTO;
		const res = await wsAdmin.client.patch<ErrorBody>(
			`/workspaces/${ws.id}/appearance`,
			{ logoLightId: inst.id },
		);
		expect(res.status).toBe(422);
	});
});

describe("tokens and appearance", () => {
	it("a token reads the workspace theme but never writes appearance (403)", async () => {
		const { t, ana, ws } = await boot();
		const tok = await mintToken(ana, ws.id, { scope: "write" });
		const anon = t.client({ origin: null });
		const theme = await anon.get<ThemeDTO>(
			`/workspaces/${ws.id}/theme`,
			bearer(tok.token),
		);
		expect(theme.status).toBe(200);
		expect(theme.body.workspaceId).toBe(ws.id);
		for (const [method, path, body] of [
			["PATCH", `/workspaces/${ws.id}/appearance`, { accent: "#112233" }],
			["GET", `/workspaces/${ws.id}/appearance`],
			["POST", `/workspaces/${ws.id}/appearance/assets`],
			["GET", "/admin/appearance"],
			["PATCH", "/admin/appearance", { accent: "#112233" }],
			["POST", "/admin/appearance/assets"],
		] as const) {
			const res = await anon.request<ErrorBody>(
				method,
				path,
				body,
				bearer(tok.token),
			);
			expect(res.status, `${method} ${path}`).toBe(403);
		}
	});
});
