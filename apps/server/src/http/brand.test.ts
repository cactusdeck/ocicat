import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { brandAssets } from "@ocicat/core";
import {
	type BrandAssetDTO,
	OcicatJson,
	resolveTheme,
	type ThemeDTO,
	themeToCss,
} from "@ocicat/shared";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../testing";
import { GIF, PNG, putBytes } from "../testing/brand";
import { makeTestApp, SETUP_BODY } from "../testing/client";

async function boot(publicUrl = "https://ocicat.test") {
	const t = await makeTestApp({ publicUrl });
	const ana = t.client();
	const setup = await ana.post<{
		user: { id: string };
		workspace: { id: string };
	}>("/setup", SETUP_BODY);
	const anon = t.client({ origin: null });
	return { t, ana, anon, ws: setup.body.workspace };
}

describe("GET /.well-known/ocicat.json", () => {
	it("is public, parses as OcicatJson and is cached for a minute", async () => {
		const { anon } = await boot();
		const res = await anon.get("/.well-known/ocicat.json");
		expect(res.status).toBe(200);
		expect(res.res.headers.get("cache-control")).toBe("public, max-age=60");
		expect(res.res.headers.get("access-control-allow-origin")).toBe("*");
		const doc = OcicatJson.parse(res.body);
		expect(doc.url).toBe("https://ocicat.test");
		expect(doc.mcp).toEqual({
			url: "https://ocicat.test/mcp",
			requiresHttps: true,
			oauth: true,
		});
		expect(doc.name).toBe(SETUP_BODY.instanceName);
		expect(doc.theme.workspaceId).toBeNull();
	});

	it("says nothing about workspaces, people or the setup", async () => {
		const { anon, ws } = await boot();
		const res = await anon.get("/.well-known/ocicat.json");
		for (const secret of [
			SETUP_BODY.workspaceName,
			ws.id,
			SETUP_BODY.email,
			SETUP_BODY.name,
			"setup",
		])
			expect(res.text, secret).not.toContain(secret);
	});

	it("builds the URLs from OCICAT_PUBLIC_URL, never from Host or X-Forwarded-Host", async () => {
		const { anon } = await boot();
		const res = await anon.get("/.well-known/ocicat.json", {
			host: "evil.example",
			"x-forwarded-host": "evil.example",
			"x-forwarded-proto": "http",
		});
		const doc = OcicatJson.parse(res.body);
		expect(doc.url).toBe("https://ocicat.test");
		expect(doc.mcp.url).toBe("https://ocicat.test/mcp");
		expect(res.text).not.toContain("evil.example");
	});

	it("requiresHttps is false on localhost and true on https", async () => {
		const local = await boot("http://localhost:3000");
		const doc = OcicatJson.parse(
			(await local.anon.get("/.well-known/ocicat.json")).body,
		);
		expect(doc.url).toBe("http://localhost:3000");
		expect(doc.mcp.requiresHttps).toBe(false);
		const remote = await boot("https://ocicat.example.org/");
		const doc2 = OcicatJson.parse(
			(await remote.anon.get("/.well-known/ocicat.json")).body,
		);
		expect(doc2.url).toBe("https://ocicat.example.org");
		expect(doc2.mcp.requiresHttps).toBe(true);
	});

	it("answers 304 to its own ETag, and the ETag changes with the theme", async () => {
		const { anon, ana } = await boot();
		const first = await anon.get("/.well-known/ocicat.json");
		const etag = first.res.headers.get("etag");
		expect(etag).toMatch(/^"/);
		const again = await anon.get("/.well-known/ocicat.json", {
			"if-none-match": etag as string,
		});
		expect(again.status).toBe(304);
		expect(again.text).toBe("");
		expect(again.res.headers.get("etag")).toBe(etag);
		expect(again.res.headers.get("cache-control")).toBe("public, max-age=60");

		await ana.patch("/admin/appearance", { accent: "#0a7a3c" });
		const after = await anon.get("/.well-known/ocicat.json", {
			"if-none-match": etag as string,
		});
		expect(after.status).toBe(200);
		expect(after.res.headers.get("etag")).not.toBe(etag);
		expect(OcicatJson.parse(after.body).theme.accent).toBe("#0a7a3c");
	});

	it("shows the installation's logo path and no workspace logo", async () => {
		const { t, ana, anon, ws } = await boot();
		const logo = (await putBytes(t, ana, "/admin/appearance/assets", PNG))
			.body as BrandAssetDTO;
		await ana.patch("/admin/appearance", { logoLightId: logo.id });
		const own = (
			await putBytes(t, ana, `/workspaces/${ws.id}/appearance/assets`, PNG)
		).body as BrandAssetDTO;
		await ana.patch(`/workspaces/${ws.id}/appearance`, { logoDarkId: own.id });
		const res = await anon.get("/.well-known/ocicat.json");
		const doc = OcicatJson.parse(res.body);
		expect(doc.theme.logo).toEqual({ light: logo.url, dark: null });
		expect(res.text).not.toContain(own.id);
	});
});

describe("the sign-in image in ocicat.json", () => {
	it("carries theme.loginImage, changes the ETag, and /brand/<id> serves it without a session", async () => {
		const { t, ana, anon } = await boot();
		const first = await anon.get("/.well-known/ocicat.json");
		expect(OcicatJson.parse(first.body).theme.loginImage).toBeNull();
		const etag = first.res.headers.get("etag") as string;

		const image = new Uint8Array(1024 * 1024);
		image.set(PNG);
		const asset = (
			await putBytes(t, ana, "/admin/appearance/assets?purpose=login", image)
		).body as BrandAssetDTO;
		await ana.patch("/admin/appearance", { loginImageId: asset.id });

		const after = await anon.get("/.well-known/ocicat.json", {
			"if-none-match": etag,
		});
		expect(after.status).toBe(200);
		expect(after.res.headers.get("etag")).not.toBe(etag);
		expect(OcicatJson.parse(after.body).theme.loginImage).toBe(
			`/brand/${asset.id}`,
		);

		const res = await t.app.request(`/brand/${asset.id}`);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("image/png");
		expect(res.headers.get("content-length")).toBe(String(image.byteLength));
		expect(res.headers.get("cache-control")).toBe(
			"public, max-age=31536000, immutable",
		);
		expect(res.headers.get("content-security-policy")).toBe(
			"sandbox; default-src 'none'",
		);
		expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(image);
	});
});

describe("GET /theme.css", () => {
	it("serves the installation's theme as CSS, revalidated with an ETag", async () => {
		const { anon, ana } = await boot();
		const res = await anon.get("/theme.css");
		expect(res.status).toBe(200);
		expect(res.res.headers.get("content-type")).toContain("text/css");
		expect(res.res.headers.get("cache-control")).toBe("no-cache");
		expect(res.text).toContain("html:root{");
		const etag = res.res.headers.get("etag") as string;
		expect(
			(await anon.get("/theme.css", { "if-none-match": etag })).status,
		).toBe(304);

		await ana.patch("/admin/appearance", { accent: "#0a7a3c" });
		const changed = await anon.get("/theme.css", { "if-none-match": etag });
		expect(changed.status).toBe(200);
		expect(changed.text).not.toBe(res.text);
		expect(changed.res.headers.get("etag")).not.toBe(etag);
	});

	it("follows the background tint: plain grays when it is off", async () => {
		const { anon, ana } = await boot();
		await ana.patch("/admin/appearance", { accent: "#d9480f" });
		const tinted = (await anon.get("/theme.css")).text;
		const warm = resolveTheme("#d9480f").colors.light.surface;
		expect(tinted).toContain(`--surface:${warm};`);
		await ana.patch("/admin/appearance", { tintBackgrounds: false });
		const plain = (await anon.get("/theme.css")).text;
		expect(plain).toBe(
			themeToCss(resolveTheme("#d9480f", { tint: false }).colors),
		);
		const surface = plain.match(
			/--surface:#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2});/,
		);
		expect(surface?.[1]).toBe(surface?.[2]);
		expect(surface?.[2]).toBe(surface?.[3]);
	});

	it("does not carry a workspace accent", async () => {
		const { anon, ana, ws } = await boot();
		const before = (await anon.get("/theme.css")).text;
		await ana.patch(`/workspaces/${ws.id}/appearance`, { accent: "#aa3355" });
		expect((await anon.get("/theme.css")).text).toBe(before);
	});
});

describe("GET /brand/:id", () => {
	it("serves a logo without a session, immutable and sandboxed, with the detected type", async () => {
		const { t, ana, ws } = await boot();
		for (const path of [
			"/admin/appearance/assets",
			`/workspaces/${ws.id}/appearance/assets`,
		]) {
			const asset = (await putBytes(t, ana, path, PNG)).body as BrandAssetDTO;
			const res = await t.app.request(asset.url);
			expect(res.status, path).toBe(200);
			expect(res.headers.get("content-type")).toBe("image/png");
			expect(res.headers.get("cache-control")).toBe(
				"public, max-age=31536000, immutable",
			);
			expect(res.headers.get("content-security-policy")).toBe(
				"sandbox; default-src 'none'",
			);
			expect(res.headers.get("x-content-type-options")).toBe("nosniff");
			expect(res.headers.get("cross-origin-resource-policy")).toBe(
				"cross-origin",
			);
			expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
		}
	});

	it("many readers at once share one read of the file; the row is still asked every time, so a removed image is a 404 at once", async () => {
		const { t, ana } = await boot();
		const asset = (await putBytes(t, ana, "/admin/appearance/assets", PNG))
			.body as BrandAssetDTO;
		const get = vi.spyOn(t.ctx.files, "get");
		const answers = await Promise.all(
			Array.from({ length: 12 }, () => t.app.request(asset.url)),
		);
		for (const res of answers) {
			expect(res.status).toBe(200);
			expect(res.headers.get("content-length")).toBe(String(PNG.byteLength));
			expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
		}
		expect((await t.app.request(asset.url)).status).toBe(200);
		expect(get).toHaveBeenCalledTimes(1);

		await t.ctx.db.delete(brandAssets).where(eq(brandAssets.id, asset.id));
		const gone = await t.app.request(asset.url);
		expect(gone.status).toBe(404);
		expect(gone.headers.get("cache-control") ?? "").not.toContain("immutable");
	});

	it("an unknown id or one that is not a UUID is 404", async () => {
		const { anon } = await boot();
		for (const id of [
			"4b2f1f6e-5d1e-4a39-9a55-0d6a6c8c1e11",
			"nope",
			"..%2Fsecret",
			"abc.png",
		])
			expect((await anon.get(`/brand/${id}`)).status, id).toBe(404);
	});
});

describe("GET /brand/favicon", () => {
	it("falls back to /favicon.svg and, once set, redirects to the installation's favicon", async () => {
		const { t, ana, anon } = await boot();
		const none = await t.app.request("/brand/favicon", { redirect: "manual" });
		expect(none.status).toBe(302);
		expect(none.headers.get("location")).toBe("/favicon.svg");
		expect(none.headers.get("cache-control")).toBe("no-cache");

		const fav = (await putBytes(t, ana, "/admin/appearance/assets", PNG))
			.body as BrandAssetDTO;
		await ana.patch("/admin/appearance", { faviconId: fav.id });
		const set = await t.app.request("/brand/favicon", { redirect: "manual" });
		expect(set.status).toBe(302);
		expect(set.headers.get("location")).toBe(`/brand/${fav.id}`);
		expect(set.headers.get("cache-control")).toBe("no-cache");
		const doc = await anon.get<{ theme: ThemeDTO }>("/.well-known/ocicat.json");
		expect(doc.body.theme.favicon).toBe(`/brand/${fav.id}`);
	});
});

describe("the web app and the reserved paths", () => {
	it("a web route called /brand-thing still serves the SPA; /brand/ and /theme.css never do", async () => {
		const webDir = tempDir();
		mkdirSync(webDir, { recursive: true });
		writeFileSync(join(webDir, "index.html"), "<!doctype html><p>spa</p>");
		const t = await makeTestApp({ webDir });
		const anon = t.client({ origin: null });
		const spa = await t.app.request("/brand-thing");
		expect(spa.status).toBe(200);
		expect(await spa.text()).toContain("spa");
		const css = await anon.get("/theme.css");
		expect(css.res.headers.get("content-type")).toContain("text/css");
		expect(css.text).not.toContain("spa");
		const missing = await anon.get(
			"/brand/4b2f1f6e-5d1e-4a39-9a55-0d6a6c8c1e11",
		);
		expect(missing.status).toBe(404);
		expect(missing.text).not.toContain("spa");
	});
});

describe("index.html carries the installation's name and the favicon's version", () => {
	const PAGE = [
		"<!doctype html><html><head>",
		'<meta charset="UTF-8" />',
		'<meta name="ocicat-name" content="Ocicat" />',
		'<link rel="icon" href="/brand/favicon" />',
		"<title>Ocicat</title>",
		'<script src="/theme-init.js"></script>',
		`<!-- ${"x".repeat(1100)} -->`,
		'</head><body><div id="root"></div></body></html>',
	].join("\n");

	async function bootWeb() {
		const webDir = tempDir();
		mkdirSync(webDir, { recursive: true });
		writeFileSync(join(webDir, "index.html"), PAGE);
		const t = await makeTestApp({ webDir });
		const ana = t.client();
		await ana.post("/setup", SETUP_BODY);
		return { t, ana };
	}

	it("writes the escaped name into <title> and <meta name=ocicat-name>, adds ?v= to the favicon, and no inline script", async () => {
		const { t, ana } = await bootWeb();
		const name = `</title><script>alert(1)</script><b>"Taller" & 'Norte'</b>`;
		expect(
			(await ana.patch<ThemeDTO>("/admin/appearance", { name })).status,
		).toBe(200);
		const theme = await t
			.client({ origin: null })
			.get<ThemeDTO>("/.well-known/ocicat.json")
			.then((r) => (r.body as unknown as { theme: ThemeDTO }).theme);
		const html = await (await t.app.request("/some/route")).text();
		const escaped =
			"&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;b&gt;&quot;Taller&quot; &amp; &#39;Norte&#39;&lt;/b&gt;";
		expect(html).toContain(`<title>${escaped}</title>`);
		expect(html).toContain(`<meta name="ocicat-name" content="${escaped}" />`);
		expect(html).toContain(`href="/brand/favicon?v=${theme.version}"`);
		expect(html).not.toContain("<b>");
		expect(html).not.toContain("</title><script>");
		expect(html).not.toContain("alert(1)</script>");
		// The strict policy is untouched: no inline script appeared.
		for (const m of html.matchAll(/<script\b[^>]*>/g))
			expect(m[0]).toContain("src=");
		expect(html).not.toMatch(/<script[^>]*>[^<]+<\/script>/);
	});

	it("follows a rename on the next request (the favicon version moves too)", async () => {
		const { t, ana } = await bootWeb();
		const before = await (await t.app.request("/")).text();
		await ana.patch("/admin/appearance", { name: "Other Name" });
		const after = await (await t.app.request("/")).text();
		expect(before).toContain(`content="${SETUP_BODY.instanceName}"`);
		expect(after).toContain('content="Other Name"');
		expect(after).toContain("<title>Other Name</title>");
		expect(after.match(/favicon\?v=(\d+)/)?.[1]).not.toBe(
			before.match(/favicon\?v=(\d+)/)?.[1],
		);
	});

	it("never serves a stale name through the gzip cache after a rename or a theme change", async () => {
		const { t, ana } = await bootWeb();
		const gz = { "accept-encoding": "gzip" };
		const page = async (path = "/") => {
			const res = await t.app.request(path, { headers: gz });
			expect(res.headers.get("content-encoding")).toBe("gzip");
			return gunzipSync(Buffer.from(await res.arrayBuffer())).toString();
		};
		const version = (html: string) => html.match(/favicon\?v=(\d+)/)?.[1];
		const first = await page();
		expect(await page("/w/another/path")).toBe(first); // served from the cache
		expect(first).toContain(`content="${SETUP_BODY.instanceName}"`);
		await ana.patch("/admin/appearance", { name: "Other Name" });
		const renamed = await page();
		expect(renamed).toContain("<title>Other Name</title>");
		expect(renamed).toContain(
			'<meta name="ocicat-name" content="Other Name" />',
		);
		expect(version(renamed)).not.toBe(version(first));
		// Same name, new theme version: the favicon address moves.
		await ana.patch("/admin/appearance", { accent: "#B45309" });
		const accented = await page();
		expect(accented).toContain("<title>Other Name</title>");
		expect(version(accented)).not.toBe(version(renamed));
	});
});

describe("the loading animation before JavaScript", () => {
	const BOOT =
		'<div id="root"><div class="boot" data-boot role="status" aria-label="Loading"><svg data-boot-mark viewBox="0 0 24 24" width="40" height="40"><rect width="24" height="24" rx="7" /></svg></div></div>';
	const PAGE = [
		"<!doctype html><html><head>",
		'<meta charset="UTF-8" />',
		'<meta name="ocicat-name" content="Ocicat" />',
		'<link rel="icon" href="/brand/favicon" />',
		"<title>Ocicat</title>",
		'<script src="/theme-init.js"></script>',
		`</head><body>${BOOT}<script type="module" src="/assets/index.js"></script></body></html>`,
	].join("\n");

	async function bootWeb() {
		const webDir = tempDir();
		mkdirSync(webDir, { recursive: true });
		writeFileSync(join(webDir, "index.html"), PAGE);
		const t = await makeTestApp({ webDir });
		const ana = t.client();
		const setup = await ana.post<{ workspace: { id: string } }>(
			"/setup",
			SETUP_BODY,
		);
		return { t, ana, ws: setup.body.workspace };
	}

	it("without one, index.html keeps the CSS mark", async () => {
		const { t } = await bootWeb();
		const html = await (await t.app.request("/")).text();
		expect(html).toContain("<svg data-boot-mark");
		expect(html).not.toContain("data-boot-custom");
	});

	it("index.html carries the installation's animation before JS, with ?v=, and no inline script", async () => {
		const { t, ana, ws } = await bootWeb();
		const asset = (
			await putBytes(t, ana, "/admin/appearance/assets?purpose=loading", GIF)
		).body as BrandAssetDTO;
		await ana.patch("/admin/appearance", { loadingAnimationId: asset.id });
		// A space's own animation never reaches the page: no space before sign-in.
		const own = (
			await putBytes(
				t,
				ana,
				`/workspaces/${ws.id}/appearance/assets?purpose=loading`,
				GIF,
			)
		).body as BrandAssetDTO;
		await ana.patch(`/workspaces/${ws.id}/appearance`, {
			loadingAnimationId: own.id,
		});
		const theme = (
			(await t.client({ origin: null }).get("/.well-known/ocicat.json"))
				.body as { theme: ThemeDTO }
		).theme;
		const html = await (await t.app.request("/w/some/route")).text();
		expect(html).toContain(
			`<div class="boot" data-boot role="status" aria-label="Loading"><img data-boot-custom src="/brand/${asset.id}?v=${theme.version}" alt="" width="64" height="64"><svg data-boot-mark`,
		);
		expect(html).not.toContain(own.id);
		for (const m of html.matchAll(/<script\b[^>]*>/g))
			expect(m[0]).toContain("src=");
		expect(html).not.toMatch(/<script[^>]*>[^<]+<\/script>/);
		// Removed: the CSS mark alone again.
		await ana.patch("/admin/appearance", { loadingAnimationId: null });
		const after = await (await t.app.request("/")).text();
		expect(after).not.toContain("data-boot-custom");
		expect(after).toContain("<svg data-boot-mark");
	});

	it("/ocicat.json theme.loadingAnimation is the installation's path", async () => {
		const { t, ana, ws } = await bootWeb();
		const anon = t.client({ origin: null });
		const before = await anon.get("/.well-known/ocicat.json");
		expect(OcicatJson.parse(before.body).theme.loadingAnimation).toBeNull();
		const asset = (
			await putBytes(t, ana, "/admin/appearance/assets?purpose=loading", GIF)
		).body as BrandAssetDTO;
		await ana.patch("/admin/appearance", { loadingAnimationId: asset.id });
		const own = (
			await putBytes(
				t,
				ana,
				`/workspaces/${ws.id}/appearance/assets?purpose=loading`,
				GIF,
			)
		).body as BrandAssetDTO;
		await ana.patch(`/workspaces/${ws.id}/appearance`, {
			loadingAnimationId: own.id,
		});
		const after = await anon.get("/.well-known/ocicat.json");
		expect(OcicatJson.parse(after.body).theme.loadingAnimation).toBe(
			`/brand/${asset.id}`,
		);
		const res = await t.app.request(`/brand/${asset.id}`);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("image/gif");
	});
});
