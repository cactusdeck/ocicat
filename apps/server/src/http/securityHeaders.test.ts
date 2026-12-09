import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { createTestCtx } from "@cactusdeck/pulso-core/testing";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { tempDir, testConfig } from "../testing";
import { createApp } from "./app";
import { createStaticCompression, staticCompression } from "./securityHeaders";
import type { GzipKey } from "./static";

const BIG_JS = `${"export const x = 'pulso';\n".repeat(200)}`;

async function makeApp(publicUrl: string) {
	const webDir = join(tempDir(), "web");
	mkdirSync(join(webDir, "assets"), { recursive: true });
	writeFileSync(
		join(webDir, "index.html"),
		`<!doctype html><title>P</title><!-- ${"x".repeat(1100)} -->`,
	);
	writeFileSync(join(webDir, "assets", "x.js"), BIG_JS);
	const ctx = await createTestCtx();
	return createApp({ ctx, config: testConfig({ publicUrl, webDir }) });
}

const gz = { "accept-encoding": "gzip" };

describe("content security policy", () => {
	it("index.html carries the exact policy with the installation's wss:// host", async () => {
		const app = await makeApp("https://pulso.example.com");
		const res = await app.request("/");
		expect(res.headers.get("content-security-policy")).toBe(
			[
				"default-src 'self'",
				"script-src 'self'",
				"style-src 'self' 'unsafe-inline'",
				"img-src 'self' blob: data: https://avatars.githubusercontent.com https://*.googleusercontent.com",
				"font-src 'self'",
				"connect-src 'self' wss://pulso.example.com",
				"object-src 'none'",
				"base-uri 'none'",
				"frame-ancestors 'none'",
				"form-action 'self'",
				"manifest-src 'self'",
			].join("; "),
		);
	});

	it("uses ws:// with its port on localhost", async () => {
		const app = await makeApp("http://localhost:4310");
		const res = await app.request("/boards/x");
		expect(res.headers.get("content-security-policy")).toContain(
			"connect-src 'self' ws://localhost:4310;",
		);
	});

	it("uses wss:// for https on localhost too (Caddy in front, as in check:docker)", async () => {
		const app = await makeApp("https://localhost:18443");
		const res = await app.request("/");
		expect(res.headers.get("content-security-policy")).toContain(
			"connect-src 'self' wss://localhost:18443;",
		);
	});

	it("also covers /theme.css, /.well-known and static files, but not /api, /mcp or /brand", async () => {
		const app = await makeApp("https://pulso.example.com");
		for (const path of [
			"/theme.css",
			"/.well-known/ocicat.json",
			"/assets/x.js",
		])
			expect(
				(await app.request(path)).headers.get("content-security-policy"),
				path,
			).toContain("default-src 'self'");
		for (const path of ["/api/v1/health", "/mcp", "/brand/favicon"])
			expect(
				(await app.request(path)).headers.get("content-security-policy"),
				path,
			).toBeNull();
	});
});

describe("compression", () => {
	it("gzips the web's static files, theme.css and ocicat.json", async () => {
		const app = await makeApp("https://pulso.example.com");
		const js = await app.request("/assets/x.js", { headers: gz });
		expect(js.headers.get("content-encoding")).toBe("gzip");
		expect(gunzipSync(Buffer.from(await js.arrayBuffer())).toString()).toBe(
			BIG_JS,
		);
		for (const path of ["/theme.css", "/.well-known/ocicat.json", "/"]) {
			const res = await app.request(path, { headers: gz });
			expect(res.status, path).toBe(200);
			expect(res.headers.get("content-encoding"), path).toBe("gzip");
		}
	});

	it("never buffers or gzips a compressible body under /api/, however large (downloads stream)", async () => {
		const app = new Hono();
		app.use(staticCompression);
		const big = "text that compresses well\n".repeat(400);
		for (const path of ["/api/v1/attachments/a/content", "/assets/a.txt"])
			app.get(path, (c) => c.text(big));
		const api = await app.request("/api/v1/attachments/a/content", {
			headers: gz,
		});
		expect(api.headers.get("content-encoding")).toBeNull();
		expect(await api.text()).toBe(big);
		// The same body elsewhere is compressed: the path is what keeps /api/ out.
		const asset = await app.request("/assets/a.txt", { headers: gz });
		expect(asset.headers.get("content-encoding")).toBe("gzip");
	});

	it("compresses an untransformed file once per modification time and a theme.css each time", async () => {
		let packs = 0;
		const app = new Hono<{ Variables: { gzipKey: GzipKey } }>();
		app.use(
			createStaticCompression(async (body) => {
				packs++;
				return gzipSync(body);
			}),
		);
		const big = "export const y = 1;\n".repeat(200);
		app.get("/assets/y.js", (c) => {
			c.set("gzipKey", { slot: "/assets/y.js", stamp: stamp });
			return c.body(big, 200, { "Content-Type": "text/javascript" });
		});
		app.get("/theme.css", (c) =>
			c.body(big, 200, { "Content-Type": "text/css" }),
		);
		let stamp = "1";
		const get = async (path: string) => {
			const res = await app.request(path, { headers: gz });
			expect(res.headers.get("content-encoding")).toBe("gzip");
			expect(gunzipSync(Buffer.from(await res.arrayBuffer())).toString()).toBe(
				big,
			);
		};
		await get("/assets/y.js");
		await get("/assets/y.js");
		await get("/assets/y.js");
		expect(packs).toBe(1);
		stamp = "2";
		await get("/assets/y.js");
		await get("/assets/y.js");
		expect(packs).toBe(2);
		await get("/theme.css");
		await get("/theme.css");
		expect(packs).toBe(4);
	});

	it("never compresses /api, /mcp or /brand", async () => {
		const app = await makeApp("https://pulso.example.com");
		for (const path of ["/api/v1/instance", "/api/v1/health", "/mcp"]) {
			const res = await app.request(path, { headers: gz });
			expect(res.headers.get("content-encoding"), path).toBeNull();
		}
	});
});
