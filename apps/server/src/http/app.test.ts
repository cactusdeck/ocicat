import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { login, setup } from "@cactusdeck/pulso-core";
import { createTestCtx } from "@cactusdeck/pulso-core/testing";
import { PulsoError, SetupInput } from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCtx } from "../ctx";
import { openDatabase } from "../db";
import { tempDir, testConfig } from "../testing";
import { createApp } from "./app";
import { readJson } from "./body";
import { handleError } from "./errors";

afterEach(() => vi.restoreAllMocks());

async function makeApp(overrides = {}) {
	const ctx = await createTestCtx();
	const app = createApp({ ctx, config: testConfig(overrides) });
	return { app, ctx };
}

describe("createApp", () => {
	it("answers /api/v1/health with the kind of database and nothing more about it", async () => {
		for (const dialect of ["sqlite", "postgres"] as const) {
			const ctx = await createTestCtx({ dialect });
			const app = createApp({ ctx, config: testConfig() });
			const res = await app.request("/api/v1/health");
			expect(res.status).toBe(200);
			// No host, version or database name.
			expect(await res.json()).toEqual({ ok: true, database: dialect });
		}
	});

	it("answers /api/v1/instance before setup", async () => {
		const { app } = await makeApp();
		const res = await app.request("/api/v1/instance");
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toMatchObject({ setupDone: false, apiVersion: 1, mail: true });
	});

	it("adds security headers to every response", async () => {
		const { app } = await makeApp();
		for (const path of ["/api/v1/health", "/api/v1/nope"]) {
			const res = await app.request(path);
			expect(res.headers.get("x-content-type-options")).toBe("nosniff");
			expect(res.headers.get("referrer-policy")).toBe("same-origin");
			expect(res.headers.get("x-frame-options")).toBe("DENY");
		}
	});

	it("returns a JSON 404 for unknown API routes", async () => {
		const { app } = await makeApp();
		const res = await app.request("/api/v1/nope");
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({
			error: { code: "not_found", message: "Ruta no encontrada" },
		});
	});

	it("maps a PulsoError to its status and the standard body", async () => {
		const { app } = await makeApp();
		app.get("/api/v1/boom", () => {
			throw new PulsoError("expired", "Caducó", { field: "token" });
		});
		const res = await app.request("/api/v1/boom");
		expect(res.status).toBe(410);
		expect(await res.json()).toEqual({
			error: {
				code: "expired",
				message: "Caducó",
				details: { field: "token" },
			},
		});
	});

	it("maps a ZodError to 422 validation with details.issues", async () => {
		const { app } = await makeApp();
		app.get("/api/v1/zod", () => {
			SetupInput.parse({});
			return new Response("unreachable");
		});
		const res = await app.request("/api/v1/zod");
		expect(res.status).toBe(422);
		const body = (await res.json()) as {
			error: { code: string; details: { issues: unknown[] } };
		};
		expect(body.error.code).toBe("validation");
		expect(body.error.details.issues.length).toBeGreaterThan(0);
	});

	it("hides unknown errors behind a generic 500 and logs them", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const { app } = await makeApp();
		app.get("/api/v1/crash", () => {
			throw new Error("secret database path /etc/x");
		});
		const res = await app.request("/api/v1/crash");
		expect(res.status).toBe(500);
		const text = await res.text();
		expect(JSON.parse(text)).toEqual({
			error: {
				code: "internal",
				message: "Algo salió mal. Inténtalo de nuevo.",
			},
		});
		expect(text).not.toContain("secret");
		expect(log).toHaveBeenCalledTimes(1);
		expect(String(log.mock.calls[0]?.join(" "))).toContain(
			"secret database path",
		);
	});
});

describe("an error that fails while it is answered", () => {
	it.each([
		[
			"circular details",
			() => {
				const details: Record<string, unknown> = {};
				details.self = details;
				return details;
			},
		],
		["a BigInt in its details", () => ({ n: 10n })],
	])(
		"is a 500 that logs its own message and why answering it failed (%s)",
		async (_, details) => {
			const log = vi.spyOn(console, "error").mockImplementation(() => {});
			const app = new Hono();
			app.onError(handleError);
			app.get("/odd", () => {
				throw new PulsoError("conflict", "Ya existe otro igual", details());
			});
			const res = await app.request("/odd");
			expect(res.status).toBe(500);
			expect(log).toHaveBeenCalledTimes(1);
			const line = String(log.mock.calls[0]?.join(" "));
			expect(line).toContain("GET /odd");
			expect(line).toContain("Ya existe otro igual");
			expect(line).toMatch(/circular|BigInt/i);
		},
	);
});

describe("unknown errors on a path with a one-time token", () => {
	/** An app whose every route fails, answered by the real error handler. */
	function crashing() {
		const app = new Hono();
		app.onError(handleError);
		app.all("*", () => {
			throw new Error("boom");
		});
		return app;
	}

	it("log the path with the token replaced", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const app = crashing();
		const token = "tok3n-0f-a-s1ngle-use_xxxxxxxxxxxxxxxxxxxx";
		// The API routes that carry a token, and the web pages they link to.
		const paths = [
			`/api/v1/invitations/by-token/${token}`,
			`/api/v1/invitations/by-token/${token}/accept`,
			`/api/v1/unsubscribe/${token}`,
			`/invite/${token}`,
			`/reset/${token}`,
			`/verify-email/${token}`,
			`/unsubscribe/${token}`,
			// The public board: its API and its page.
			`/api/v1/public/boards/${token}`,
			`/public/${token}`,
		];
		for (const path of paths)
			expect((await app.request(path, { method: "POST" })).status).toBe(500);
		const lines = log.mock.calls.map((call) => call.map(String).join(" "));
		expect(lines).toHaveLength(paths.length);
		for (const [i, line] of lines.entries()) {
			expect(line).not.toContain(token);
			expect(line).toContain(`POST ${paths[i]?.replace(token, "[token]")}`);
		}
	});

	it("keep ids and every other path as they are", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const app = crashing();
		const paths = [
			"/api/v1/invitations/inv_123",
			"/api/v1/auth/verify-email",
			"/api/v1/auth/me/verify-email",
			"/api/v1/auth/password-reset/confirm",
		];
		for (const path of paths) await app.request(path, { method: "POST" });
		const lines = log.mock.calls.map((call) => call.map(String).join(" "));
		for (const [i, path] of paths.entries())
			expect(lines[i]).toContain(`POST ${path}:`);
	});
});

describe("HTTP exceptions", () => {
	it("maps malformed JSON read through readJson to 422 validation", async () => {
		const { app } = await makeApp();
		app.post("/api/v1/echo", async (c) => c.json(await readJson(c)));
		const res = await app.request("/api/v1/echo", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{nope",
		});
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			error: {
				code: "validation",
				message: "El cuerpo de la petición no es JSON válido",
			},
		});
	});

	it("maps 413 to too_large and keeps the status", async () => {
		const { app } = await makeApp();
		app.post("/api/v1/big", () => {
			throw new HTTPException(413);
		});
		const res = await app.request("/api/v1/big", { method: "POST" });
		expect(res.status).toBe(413);
		expect(await res.json()).toEqual({
			error: { code: "too_large", message: "La petición es demasiado grande" },
		});
	});

	it("maps 408 to timeout and keeps the status", async () => {
		const { app } = await makeApp();
		app.post("/api/v1/slow", () => {
			throw new HTTPException(408);
		});
		const res = await app.request("/api/v1/slow", { method: "POST" });
		expect(res.status).toBe(408);
		expect(await res.json()).toEqual({
			error: {
				code: "timeout",
				message: "La subida tardó demasiado en llegar. Inténtalo de nuevo.",
			},
		});
	});
});

describe("unexpected SyntaxError", () => {
	it("is a logged 500, never a masked 422", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const { app } = await makeApp();
		app.post("/api/v1/syntax", () => {
			throw new SyntaxError("boom");
		});
		const res = await app.request("/api/v1/syntax", {
			method: "POST",
			headers: { origin: "https://pulso.test" },
		});
		expect(res.status).toBe(500);
		expect(log).toHaveBeenCalledTimes(1);
		expect(String(log.mock.calls[0]?.join(" "))).toContain("boom");
	});
});

describe("static files", () => {
	function webDir() {
		const dir = join(tempDir(), "web");
		mkdirSync(join(dir, "assets"), { recursive: true });
		writeFileSync(join(dir, "index.html"), "<html>spa</html>");
		writeFileSync(join(dir, "assets", "app-abc123.js"), "console.log(1)");
		writeFileSync(join(dir, "favicon.svg"), "<svg/>");
		return dir;
	}

	it("serves files and falls back to index.html", async () => {
		const { app } = await makeApp({ webDir: webDir() });

		const asset = await app.request("/assets/app-abc123.js");
		expect(asset.status).toBe(200);
		expect(await asset.text()).toBe("console.log(1)");
		expect(asset.headers.get("cache-control")).toBe(
			"public, max-age=31536000, immutable",
		);
		expect(asset.headers.get("content-type")).toContain("javascript");

		const icon = await app.request("/favicon.svg");
		expect(icon.headers.get("content-type")).toContain("image/svg+xml");

		for (const path of ["/", "/index.html", "/w/equipo/board/7"]) {
			const res = await app.request(path);
			expect(res.status).toBe(200);
			expect(await res.text()).toBe("<html>spa</html>");
			expect(res.headers.get("cache-control")).toBe("no-cache");
			expect(res.headers.get("content-type")).toContain("text/html");
			expect(res.headers.get("x-frame-options")).toBe("DENY");
		}
	});

	it("the public board's page is not indexed, cached or referred, and nothing else changes", async () => {
		const { app } = await makeApp({ webDir: webDir() });
		const token = "a".repeat(43);
		const page = await app.request(`/public/${token}`);
		expect(page.status).toBe(200);
		expect(await page.text()).toBe("<html>spa</html>");
		expect(page.headers.get("x-robots-tag")).toBe("noindex, nofollow");
		expect(page.headers.get("referrer-policy")).toBe("no-referrer");
		expect(page.headers.get("cache-control")).toBe("no-store");
		expect(page.headers.get("x-frame-options")).toBe("DENY");
		for (const path of ["/", "/w/equipo/board/7", "/publico", "/public"]) {
			const res = await app.request(path);
			expect(res.headers.get("x-robots-tag"), path).toBeNull();
			expect(res.headers.get("referrer-policy"), path).toBe("same-origin");
			expect(res.headers.get("cache-control"), path).toBe("no-cache");
		}
	});

	it("does not fall back for API, MCP, well-known or missing assets", async () => {
		const { app } = await makeApp({ webDir: webDir() });
		// /mcp is a real endpoint: without a token it answers 401 JSON, never index.html.
		const mcp = await app.request("/mcp");
		expect(mcp.status).toBe(401);
		expect(mcp.headers.get("content-type")).toContain("application/json");
		for (const path of [
			"/api/v1/nope",
			"/.well-known/nope",
			"/oauth/token",
			"/oauth/register",
			"/oauth/revoke",
			"/assets/missing.js",
		]) {
			const res = await app.request(path);
			expect(res.status).toBe(404);
			expect(res.headers.get("content-type")).toContain("application/json");
		}
	});

	it("never serves files outside webDir", async () => {
		const { app } = await makeApp({ webDir: webDir() });
		for (const path of [
			"/..%2f..%2fetc/passwd",
			"/%2e%2e/%2e%2e/etc/passwd",
			"/../../../../etc/passwd",
			"/assets/..%2f..%2f..%2f..%2fetc%2fpasswd",
			"/%00",
		]) {
			const res = await app.request(path);
			const text = await res.text();
			expect(text).not.toContain("root:");
			expect([200, 400, 404]).toContain(res.status);
			if (res.status === 200) expect(text).toBe("<html>spa</html>");
		}
	});

	it("does not serve static files when webDir does not exist", async () => {
		const { app } = await makeApp({ webDir: join(tempDir(), "missing") });
		expect((await app.request("/")).status).toBe(404);
	});
});

describe("concurrency on a real file database", () => {
	it("serves reads while writes run, without SQLITE_BUSY", async () => {
		const config = testConfig();
		const { db, close } = await openDatabase(config);
		try {
			const ctx = buildCtx(config, { db, dialect: "sqlite" });
			const app = createApp({ ctx, config });
			const input = SetupInput.parse({
				instanceName: "Prueba",
				workspaceName: "Equipo",
				name: "Ana",
				email: "ana@example.com",
				password: "una contraseña larga",
			});
			await setup(ctx, input);

			const jobs = Array.from({ length: 30 }, (_, i) =>
				i % 2 === 0
					? Promise.resolve(app.request("/api/v1/instance")).then(
							async (res) => {
								expect(res.status).toBe(200);
								expect(await res.json()).toMatchObject({ setupDone: true });
							},
						)
					: login(ctx, {
							email: "ana@example.com",
							password: "una contraseña larga",
						}),
			);
			await expect(Promise.all(jobs)).resolves.toHaveLength(30);
		} finally {
			await close();
		}
	});
});
