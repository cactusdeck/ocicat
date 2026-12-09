import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import {
	createAgent,
	schema,
	setInstanceAdmin,
	setUserDisabled,
} from "@ocicat/core";
import { InstanceDTO, OcicatJson } from "@ocicat/shared";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import {
	type SampleOptions,
	sampleExtension,
} from "../../extensions/testing/sampleExtension";
import type { ExtEnv, HostApi } from "../../extensions/types";
import { tempDir } from "../../testing";
import { bearer, mintToken } from "../../testing/bearer";
import {
	createClient,
	SETUP_BODY,
	TEST_SESSION_COOKIE,
} from "../../testing/client";
import { bootWork } from "../../testing/work";
import { contentSecurityPolicy } from "../securityHeaders";

const EXT = "/api/v1/ext/sample";
const HASH = createHash("sha256")
	.update("sample1.0.0")
	.digest("hex")
	.slice(0, 12);
const CHUNK = `/ext/sample/${HASH}/main.js`;
const NOT_FOUND = {
	error: { code: "not_found", message: "Ruta no encontrada" },
};

function deferred() {
	let resolve: () => void = () => {};
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

/** Long enough for anything that does not wait to have happened. */
const settle = () => new Promise<void>((r) => setTimeout(r, 50));

/** A booted installation with the sample active. */
async function world(
	options: SampleOptions = {},
	config: Parameters<typeof bootWork>[0] = {},
) {
	const ext = sampleExtension(options);
	const w = await bootWork(config, { extension: ext });
	const anon = () => w.t.client({ lang: "es" });
	/** No cookie and no Origin, like a script with a token. */
	const script = () =>
		createClient(w.t.app, w.t.config.publicUrl, { origin: null, lang: "es" });
	const sessions = async (userId: string) =>
		(
			await w.t.ctx.db
				.select({ id: schema.sessions.id })
				.from(schema.sessions)
				.where(eq(schema.sessions.userId, userId))
		).length;
	const cookieOf = (c: typeof w.ana) => ({
		cookie: `${TEST_SESSION_COOKIE}=${c.cookies.get(TEST_SESSION_COOKIE)}`,
	});
	/** A request whose URL nobody normalized (a listener that would not). */
	const unnormalized = (path: string, headers: Record<string, string>) => {
		const req = new Request(`${w.t.config.publicUrl}/`, { headers });
		Object.defineProperty(req, "url", {
			value: `${w.t.config.publicUrl}${path}`,
		});
		return w.t.app.fetch(req);
	};
	return { ...w, ext, anon, script, sessions, cookieOf, unnormalized };
}

const servers: ReturnType<typeof serve>[] = [];
afterEach(async () => {
	for (const server of servers.splice(0)) {
		if ("closeAllConnections" in server) server.closeAllConnections();
		await new Promise((r) => server.close(r));
	}
});

/** The app behind @hono/node-server on a free local port. */
async function listen(app: { fetch: Hono["fetch"] }): Promise<number> {
	return new Promise((resolve) => {
		const server = serve(
			{ fetch: app.fetch, port: 0, hostname: "127.0.0.1" },
			(info: AddressInfo) => resolve(info.port),
		);
		servers.push(server);
	});
}

/** GET of `path` exactly as written: node:http normalizes nothing. */
function rawGet(
	port: number,
	path: string,
	headers: Record<string, string>,
): Promise<{ status: number; text: string }> {
	return new Promise((resolve, reject) => {
		httpRequest({ host: "127.0.0.1", port, path, headers }, (res) => {
			let text = "";
			res.setEncoding("utf8");
			res.on("data", (chunk: string) => {
				text += chunk;
			});
			res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
		})
			.on("error", reject)
			.end();
	});
}

describe("ALL /api/v1/ext/:id/*", { timeout: 30_000 }, () => {
	it("hands the request, cut to the module's path, to its routes with the actor", async () => {
		const w = await world();
		const res = await w.ana.get(`${EXT}/hello`);
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ hello: "sample", userId: w.admin.userId });
		expect(res.res.headers.get("cache-control")).toBe("no-store");
	});

	it("leaves it to the module when nobody is signed in", async () => {
		const w = await world();
		const res = await w.anon().get(`${EXT}/hello`);
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ hello: "sample", userId: null });
	});

	it("passes method, query, headers and body, and returns status, headers and every cookie", async () => {
		const routes = new Hono<ExtEnv>().all("/echo", async (c) => {
			c.header("x-sample", "yes");
			c.header("set-cookie", "a=1; Path=/", { append: true });
			c.header("set-cookie", "b=2; Path=/", { append: true });
			return c.json(
				{
					method: c.req.method,
					path: c.req.path,
					q: c.req.query("q"),
					custom: c.req.header("x-custom"),
					body: await c.req.text(),
				},
				418,
			);
		});
		const w = await world({ parts: { routes } });
		for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
			const res = await w.ana.request(
				method,
				`${EXT}/echo?q=a%20b`,
				{ text: "hello" },
				{ "x-custom": "1" },
			);
			expect(res.status).toBe(418);
			expect(res.body).toEqual({
				method,
				path: "/echo",
				q: "a b",
				custom: "1",
				body: '{"text":"hello"}',
			});
			expect(res.res.headers.get("x-sample")).toBe("yes");
			expect(res.res.headers.getSetCookie()).toEqual([
				"a=1; Path=/",
				"b=2; Path=/",
			]);
		}
	});

	it("answers HEAD without a body and does not count it as still running", async () => {
		const w = await world();
		const res = await w.ana.request("HEAD", `${EXT}/hello`);
		expect(res.status).toBe(200);
		expect(res.text).toBe("");
		const started = Date.now();
		await w.t.extensions.deactivate();
		expect(Date.now() - started).toBeLessThan(2_000);
	});

	it("with no extension it is exactly a route that does not exist", async () => {
		const w = await bootWork();
		const missing = await w.ana.get("/no-such-route");
		expect(missing.status).toBe(404);
		expect(missing.body).toEqual(NOT_FOUND);
		for (const path of [`${EXT}/hello`, EXT, `${EXT}/`]) {
			const res = await w.ana.get(path);
			expect(res.status, path).toBe(404);
			expect(res.text, path).toBe(missing.text);
			expect([...res.res.headers], path).toEqual([...missing.res.headers]);
		}
	});

	it("another id, the id without a slash and an unknown path of the module are that same 404", async () => {
		const w = await world();
		for (const path of [
			"/api/v1/ext/other/hello",
			"/api/v1/ext/sampl/hello",
			"/api/v1/ext/sample2/hello",
			"/api/v1/ext/SAMPLE/hello",
			"/api/v1/ext//hello",
			"/api/v1/ext/%73ample/hello",
			"/api/v1/ext/sample%2Fhello",
			"/api/v1/ext/sample",
			"/api/v1/ext",
			`${EXT}/nothing`,
		]) {
			const res = await w.ana.get(path);
			expect(res.status, path).toBe(404);
			expect(res.body, path).toEqual(NOT_FOUND);
		}
	});

	it("an extension without routes is that same 404", async () => {
		const w = await world({ parts: { routes: undefined } });
		const res = await w.ana.get(`${EXT}/hello`);
		expect(res.status).toBe(404);
		expect(res.body).toEqual(NOT_FOUND);
	});

	it("after deactivate() it is 404, and a later activation answers again", async () => {
		const w = await world();
		expect((await w.ana.get(`${EXT}/hello`)).status).toBe(200);
		await w.t.extensions.deactivate();
		expect((await w.ana.get(`${EXT}/hello`)).body).toEqual(NOT_FOUND);
		await w.t.extensions.activate(sampleExtension({ version: "1.1.0" }));
		expect((await w.ana.get(`${EXT}/hello`)).status).toBe(200);
	});

	it("turns what a route throws into Ocicat's error body", async () => {
		const ext = sampleExtension();
		const w = await bootWork();
		const setup = ext.setup.bind(ext);
		ext.setup = async (host) => ({
			...(await setup(host)),
			routes: new host.lib.Hono<ExtEnv>().get("/no", () => {
				throw new host.shared.OcicatError("conflict", "Ya existe");
			}),
		});
		await w.t.extensions.activate(ext);
		const res = await w.ana.get(`${EXT}/no`);
		expect(res.status).toBe(409);
		expect(res.body).toEqual({
			error: { code: "conflict", message: "Ya existe" },
		});
	});

	it("keeps the module's own error handler", async () => {
		const routes = new Hono<ExtEnv>()
			.get("/no", () => {
				throw new Error("own");
			})
			.onError((err, c) => c.text(err.message, 502));
		const w = await world({ parts: { routes } });
		const res = await w.ana.get(`${EXT}/no`);
		expect(res.status).toBe(502);
		expect(res.text).toBe("own");
	});

	it("refuses a write from another origin before the module sees it", async () => {
		let ran = 0;
		const routes = new Hono<ExtEnv>().post("/write", (c) => {
			ran++;
			return c.json({ ok: true });
		});
		const w = await world({ parts: { routes } });
		const cookie = w.cookieOf(w.ana);
		for (const origin of [
			"https://evil.example",
			"null",
			"http://ocicat.test",
			"https://ocicat.test.evil.example",
		]) {
			const res = await w.ana.post(`${EXT}/write`, {}, { ...cookie, origin });
			expect(res.status, origin).toBe(403);
		}
		const noOrigin = await w.script().post(`${EXT}/write`, {}, cookie);
		expect(noOrigin.status).toBe(403);
		expect(ran).toBe(0);
		expect((await w.ana.post(`${EXT}/write`, {})).status).toBe(200);
		expect(ran).toBe(1);
	});

	it("never hands the module a path other than the one that was checked", async () => {
		const seen: string[] = [];
		const routes = new Hono<ExtEnv>().all("*", (c) => {
			seen.push(c.req.path);
			return c.json({});
		});
		const w = await world({ parts: { routes } });
		for (const path of [
			`${EXT}/public/../admin`,
			`${EXT}/public/%2e%2e/admin`,
			`${EXT}/public\\..\\admin`,
		]) {
			const res = await w.unnormalized(path, w.cookieOf(w.ana));
			expect(res.status, path).toBe(404);
		}
		expect(seen).toEqual([]);
	});

	it("a Response with fixed headers (a redirect) still gets Ocicat's", async () => {
		const routes = new Hono<ExtEnv>().get("/away", () =>
			Response.redirect("https://idp.example/authorize", 302),
		);
		const w = await world({ parts: { routes } });
		const res = await w.anon().get(`${EXT}/away`);
		expect(res.status).toBe(302);
		expect(res.res.headers.get("location")).toBe(
			"https://idp.example/authorize",
		);
		expect(res.res.headers.get("x-frame-options")).toBe("DENY");
	});

	it("a path with accents, spaces and percents arrives whole", async () => {
		const routes = new Hono<ExtEnv>().get("/items/:name", (c) =>
			c.json({ name: c.req.param("name") }),
		);
		const w = await world({ parts: { routes } });
		for (const name of ["high signal ñ", "100%", "a/b", "what?# ñ"]) {
			const res = await w.ana.get(`${EXT}/items/${encodeURIComponent(name)}`);
			expect(res.status, name).toBe(200);
			expect(res.body, name).toEqual({ name });
		}
	});

	it("a method the module cannot receive is a 404, not a failure", async () => {
		const w = await world();
		const port = await listen(w.t.app);
		const status = await new Promise<number>((resolve, reject) => {
			httpRequest(
				{ host: "127.0.0.1", port, path: `${EXT}/hello`, method: "TRACE" },
				(res) => {
					res.resume();
					resolve(res.statusCode ?? 0);
				},
			)
				.on("error", reject)
				.end();
		});
		expect(status).toBe(404);
	});

	it("works behind @hono/node-server: JSON, a streamed body and dot segments", async () => {
		const seen: string[] = [];
		const routes = new Hono<ExtEnv>()
			.use("*", async (c, next) => {
				seen.push(c.req.path);
				await next();
			})
			.post("/echo", async (c) => c.json(await c.req.json()))
			.get("/stream", (c) =>
				c.body(
					new ReadableStream({
						start(controller) {
							controller.enqueue(new TextEncoder().encode("one,"));
							controller.enqueue(new TextEncoder().encode("two"));
							controller.close();
						},
					}),
				),
			);
		const w = await world({ parts: { routes } });
		const port = await listen(w.t.app);
		const cookie = w.cookieOf(w.ana);
		const posted = await fetch(`http://127.0.0.1:${port}${EXT}/echo`, {
			method: "POST",
			headers: { ...cookie, origin: w.t.config.publicUrl },
			body: JSON.stringify({ hello: "world" }),
		});
		expect(posted.status).toBe(200);
		expect(await posted.json()).toEqual({ hello: "world" });
		expect(await rawGet(port, `${EXT}/stream`, cookie)).toEqual({
			status: 200,
			text: "one,two",
		});
		seen.length = 0;
		// Out of the module, whatever the spelling.
		for (const path of [
			`${EXT}/../other/x`,
			`${EXT}/%2e%2e/other/x`,
			`${EXT}/.%2E/other/x`,
		])
			expect((await rawGet(port, path, cookie)).status, path).toBe(404);
		expect(seen).toEqual([]);
	});
});

describe("extension routes while it is being deactivated", {
	timeout: 30_000,
}, () => {
	it("the request in flight ends well, the next is 404 and dispose waits for it", async () => {
		const entered = deferred();
		const gate = deferred();
		const order: string[] = [];
		const ext = sampleExtension();
		const setup = ext.setup.bind(ext);
		ext.setup = async (host) => ({
			...(await setup(host)),
			routes: new host.lib.Hono<ExtEnv>().get("/slow", async (c) => {
				entered.resolve();
				await gate.promise;
				// It still has what setup gave it.
				const instance = await host.core.getInstance(host.ctx);
				order.push("route");
				return c.json({ name: instance.name });
			}),
			dispose: async () => void order.push("dispose"),
		});
		const w = await bootWork({}, { extension: ext });
		const slow = w.ana.get(`${EXT}/slow`);
		await entered.promise;
		const off = w.t.extensions.deactivate();
		await settle();
		expect(order).toEqual([]);
		expect((await w.ana.get(`${EXT}/slow`)).body).toEqual(NOT_FOUND);
		gate.resolve();
		const res = await slow;
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ name: SETUP_BODY.instanceName });
		await off;
		expect(order).toEqual(["route", "dispose"]);
	});

	it("a replacement serves the new version at once, and disposes of the old one only once its request ended (C1)", async () => {
		const entered = deferred();
		const gate = deferred();
		const routes = new Hono<ExtEnv>().get("/hello", async (c) => {
			entered.resolve();
			await gate.promise;
			return c.json({ version: "old" });
		});
		const w = await world({ parts: { routes } });
		const old = w.ana.get(`${EXT}/hello`);
		await entered.promise;
		const next = sampleExtension({ version: "2.0.0" });
		const swap = w.t.extensions.activate(next);
		await expect
			.poll(() => next.probe.calls)
			.toEqual(["sample:setup", "sample:start"]);
		// Already the new one for whoever comes now; the old one still answers its own.
		expect((await w.ana.get(`${EXT}/hello`)).body).toMatchObject({
			hello: "sample",
		});
		await settle();
		expect(w.ext.probe.calls).not.toContain("sample:dispose");
		gate.resolve();
		expect((await old).body).toEqual({ version: "old" });
		expect((await swap).state).toBe("active");
		expect(w.ext.probe.calls).toContain("sample:dispose");
	});

	it("a response still streaming counts until it ends", async () => {
		const gate = deferred();
		let disposed = false;
		const routes = new Hono<ExtEnv>().get("/stream", (c) =>
			c.body(
				new ReadableStream({
					async start(controller) {
						controller.enqueue(new TextEncoder().encode("a"));
						await gate.promise;
						controller.enqueue(new TextEncoder().encode("b"));
						controller.close();
					},
				}),
			),
		);
		const w = await world({
			parts: {
				routes,
				dispose: async () => {
					disposed = true;
				},
			},
		});
		const res = await w.t.app.request(`${EXT}/stream`);
		const text = res.text();
		const off = w.t.extensions.deactivate();
		await settle();
		expect(disposed).toBe(false);
		gate.resolve();
		expect(await text).toBe("ab");
		await off;
		expect(disposed).toBe(true);
	});

	it("a client that hangs up stops counting", async () => {
		const routes = new Hono<ExtEnv>().get("/forever", (c) =>
			c.body(
				new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode("a"));
					},
				}),
			),
		);
		const w = await world({ parts: { routes } });
		const port = await listen(w.t.app);
		await new Promise<void>((resolve, reject) => {
			const req = httpRequest(
				{ host: "127.0.0.1", port, path: `${EXT}/forever` },
				(res) =>
					res.once("data", () => {
						req.destroy();
						resolve();
					}),
			);
			req.on("error", reject);
			req.end();
		});
		await settle();
		const started = Date.now();
		await w.t.extensions.deactivate();
		expect(Date.now() - started).toBeLessThan(2_000);
	});

	it("a route that fails stops counting", async () => {
		const routes = new Hono<ExtEnv>()
			.get("/no", () => {
				throw new Error("fails");
			})
			.onError((err) => {
				throw err;
			});
		const w = await world({ parts: { routes } });
		const logged = console.error;
		console.error = () => {};
		try {
			expect((await w.ana.get(`${EXT}/no`)).status).toBe(500);
		} finally {
			console.error = logged;
		}
		const started = Date.now();
		await w.t.extensions.deactivate();
		expect(Date.now() - started).toBeLessThan(2_000);
	});

	it("one that throws what is no Error stops counting too", async () => {
		const routes = new Hono<ExtEnv>().get("/no", () => {
			throw "text";
		});
		const w = await world({ parts: { routes } });
		const logged: string[] = [];
		const error = console.error;
		console.error = (line: string) => void logged.push(line);
		try {
			const res = await Promise.resolve()
				.then(() => w.ana.get(`${EXT}/no`))
				.catch(() => null);
			expect(res?.status).toBe(500);
			expect(res?.body).toEqual({
				error: {
					code: "internal",
					message: "Algo salió mal. Inténtalo de nuevo.",
				},
			});
			expect(logged.join("\n")).toContain("text");
		} finally {
			console.error = error;
		}
		const started = Date.now();
		await w.t.extensions.deactivate();
		expect(Date.now() - started).toBeLessThan(2_000);
	});

	it("one that never ends holds deactivation for 5 s at most, with a warning", async () => {
		const entered = deferred();
		const routes = new Hono<ExtEnv>().get("/hung", async () => {
			entered.resolve();
			return new Promise<never>(() => {});
		});
		const w = await world({ parts: { routes } });
		void w.ana.get(`${EXT}/hung`);
		await entered.promise;
		const started = Date.now();
		await w.t.extensions.deactivate();
		const took = Date.now() - started;
		expect(took).toBeGreaterThanOrEqual(4_900);
		expect(took).toBeLessThan(9_000);
		expect(w.ext.probe.calls).toContain("sample:dispose");
		expect(w.t.ctx.warnings.join("\n")).toMatch(
			/\[ext:sample\].*did not finish within 5 s/,
		);
	});
});

describe("while a replacement commits (T4 round 1, I1)", {
	timeout: 30_000,
}, () => {
	it("its routes, tools, MCP name and /theme.css are the old module's or the new one's, never none", async () => {
		const w = await world();
		const host = w.t.extensions;
		// The swap's transaction is held right after its callback, before
		// `runTx` resolves: a slow COMMIT (a round trip on PostgreSQL).
		const db = w.t.ctx.db as unknown as {
			transaction: (...args: unknown[]) => Promise<unknown>;
		};
		const commit = db.transaction.bind(db);
		const inGap = deferred();
		const release = deferred();
		const brandBefore = w.t.ctx.hooks.brand;
		db.transaction = async (...args: unknown[]) => {
			const result = await commit(...args);
			// Only the swap puts another module's brand in.
			if (w.t.ctx.hooks.brand !== brandBefore) {
				inGap.resolve();
				await release.promise;
			}
			return result;
		};
		const next = sampleExtension({ version: "2.0.0" });
		const swap = host.activate(next);
		await inGap.promise;
		try {
			const route = await w.anon().get(`${EXT}/hello`);
			expect.soft(route.status).toBe(200);
			expect.soft(route.body).toMatchObject({ hello: "sample" });
			expect.soft(host.tools().length).toBeGreaterThan(0);
			expect.soft(host.bearerRules().length).toBeGreaterThan(0);
			expect.soft(host.mcpName()).toBe("sample");
			expect.soft(await host.brandCss()).toContain("/* sample */");
			const theme = await w.anon().get("/theme.css");
			expect.soft(theme.text).toContain("/* sample */");
		} finally {
			release.resolve();
		}
		expect(await swap).toMatchObject({ state: "active", version: "2.0.0" });
		db.transaction = commit;
	});
});

describe("a token on the extension's routes", { timeout: 30_000 }, () => {
	it("is 403 without a declared rule", async () => {
		const w = await world({ parts: { bearerRules: undefined } });
		const token = await mintToken(w.ana, w.ws.id);
		const res = await w.script().get(`${EXT}/hello`, bearer(token.token));
		expect(res.status).toBe(403);
	});

	it("passes with the rule, and reaches the module as the token's actor", async () => {
		const routes = new Hono<ExtEnv>().get("/hello", (c) => {
			const { actor } = c.env;
			return c.json(
				actor?.kind === "user"
					? { userId: actor.userId, via: actor.via, token: !!actor.token }
					: {},
			);
		});
		const w = await world({
			parts: { routes, bearerRules: [["GET", "/hello"]] },
		});
		const token = await mintToken(w.ana, w.ws.id);
		const res = await w.script().get(`${EXT}/hello`, bearer(token.token));
		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			userId: w.admin.userId,
			via: "api",
			token: true,
		});
	});

	it("a rule covers one method and one path, whatever the spelling", async () => {
		let secret = 0;
		const routes = new Hono<ExtEnv>()
			.get("/hello", (c) => c.json({}))
			.post("/hello", (c) => c.json({ secret: ++secret }))
			.get("/report.csv", (c) => c.json({}))
			.get("/items/:id", (c) => c.json({}))
			.get("/*", (c) => c.json({ secret: ++secret }));
		const w = await world({
			parts: {
				routes,
				bearerRules: [
					["GET", "/hello"],
					["GET", "/report.csv"],
					["GET", "/items/:"],
				],
			},
		});
		const auth = bearer((await mintToken(w.ana, w.ws.id)).token);
		const c = w.script();
		for (const path of ["/hello", "/report.csv", "/items/i1", "/items/a%2Fb"])
			expect((await c.get(`${EXT}${path}`, auth)).status, path).toBe(200);
		expect((await c.post(`${EXT}/hello`, {}, auth)).status).toBe(403);
		for (const path of [
			"/hello/",
			"/hello/x",
			"//hello",
			"/reportXcsv",
			"/items/a/b",
			"/items/",
			"/other",
			"/hello/../other",
			"/hello/%2e%2e/other",
		])
			expect((await c.get(`${EXT}${path}`, auth)).status, path).toBe(403);
		expect(secret).toBe(0);
		// A spelling the check would read as another path runs nothing.
		const odd = await w.unnormalized(`${EXT}/items/../other`, auth);
		expect([403, 404]).toContain(odd.status);
		expect(secret).toBe(0);
	});

	it("a rule outside the extension's own routes is ignored and logged", async () => {
		const bad: [string, string][] = [
			["GET", "/../../admin/users"],
			["GET", "/x|/admin/users"],
			["GET", "/x|/ext/sample/hello"],
			["GET", "/.*"],
			["GET", "/(.*)"],
			["GET", "/api/v1/admin/users"],
			["GET", "../../me"],
			["GET", "admin/users"],
			["GET", "//admin/users"],
			["GET", "/items/:id"],
			["*", "/hello"],
		];
		const w = await world({ parts: { bearerRules: bad } });
		const auth = bearer((await mintToken(w.ana, w.ws.id)).token);
		for (const [method, path] of bad)
			expect(
				w.t.ctx.warnings.some(
					(m) =>
						m.startsWith("[ext:sample]") && m.includes(`“${method} ${path}”`),
				),
				`${method} ${path}`,
			).toBe(true);
		for (const path of [
			"/api/v1/admin/users",
			"/api/v1/auth/me",
			"/api/v1/admin/extension",
			`${EXT}/hello`,
		])
			expect((await w.script().get(path, auth)).status, path).toBe(403);
	});

	it("its rules are the active one's only", async () => {
		const w = await world();
		const auth = bearer((await mintToken(w.ana, w.ws.id)).token);
		const c = w.script();
		expect((await c.get(`${EXT}/hello`, auth)).status).toBe(200);
		expect((await c.get("/api/v1/ext/other/hello", auth)).status).toBe(403);
		await w.t.extensions.deactivate();
		// Like any route outside the list: a token does not learn what exists.
		expect((await c.get(`${EXT}/hello`, auth)).status).toBe(403);
		await w.t.extensions.activate(
			sampleExtension({ version: "2.0.0", parts: { bearerRules: [] } }),
		);
		expect((await c.get(`${EXT}/hello`, auth)).status).toBe(403);
	});

	it("a bad token is 401, and cookie plus token is 400", async () => {
		const w = await world();
		const bad = await w.script().get(`${EXT}/hello`, bearer("ocicat_pat_none"));
		expect(bad.status).toBe(401);
		const token = await mintToken(w.ana, w.ws.id);
		const both = await w.ana.get(`${EXT}/hello`, bearer(token.token));
		expect(both.status).toBe(400);
	});
});

describe("GET /ext/:id/:hash/*", { timeout: 30_000 }, () => {
	it("serves the chunk to a session, cacheable by that browser only", async () => {
		const w = await world();
		const res = await w.ana.get<string>(CHUNK);
		expect(res.status).toBe(200);
		expect(res.text).toContain("export default");
		const h = res.res.headers;
		expect(h.get("content-type")).toBe("text/javascript; charset=utf-8");
		expect(h.get("cache-control")).toBe("private, max-age=31536000, immutable");
		expect(h.get("cross-origin-resource-policy")).toBe("same-origin");
		expect(h.get("x-content-type-options")).toBe("nosniff");
		expect(h.get("content-security-policy")).toBe(
			contentSecurityPolicy(w.t.config.publicUrl),
		);
		expect(h.getSetCookie().length).toBe(0);
	});

	it("compressed, it is still private to that browser", async () => {
		const body = new TextEncoder().encode("export const x = 1;\n".repeat(100));
		const w = await world({
			parts: {
				web: {
					entry: "main.js",
					asset: async () => ({ body, type: "text/javascript" }),
				},
			},
		});
		const res = await w.ana.get(CHUNK, { "accept-encoding": "gzip" });
		expect(res.res.headers.get("content-encoding")).toBe("gzip");
		expect(res.res.headers.get("cache-control")).toBe(
			"private, max-age=31536000, immutable",
		);
	});

	it.each([
		["a string body", { body: "export default 1", type: "text/javascript" }],
		[
			"an ArrayBuffer body",
			{ body: new ArrayBuffer(4), type: "text/javascript" },
		],
		["no type", { body: new Uint8Array([1]) }],
		["an empty type", { body: new Uint8Array([1]), type: "" }],
		[
			"a type on two lines",
			{ body: new Uint8Array([1]), type: "text/javascript\r\nX-Y: z" },
		],
		["no object", "export default 1"],
	])(
		"an answer with %s is an uncacheable 404, with a warning",
		async (_, answer) => {
			const w = await world({
				parts: { web: { entry: "main.js", asset: async () => answer } },
			});
			const res = await w.ana.get(CHUNK);
			expect(res.status).toBe(404);
			expect(res.res.headers.get("cache-control")).toBe("no-store");
			expect(
				w.t.ctx.warnings.some(
					(m) => m.includes("[ext:sample]") && m.includes("web.asset"),
				),
			).toBe(true);
		},
	);

	it("serves a nested file", async () => {
		const asked: string[] = [];
		const w = await world({
			parts: {
				web: {
					entry: "main.js",
					asset: async (path: string) => {
						asked.push(path);
						return { body: new TextEncoder().encode("x"), type: "text/css" };
					},
				},
			},
		});
		const res = await w.ana.get(`/ext/sample/${HASH}/assets/a-1.b_2.css`);
		expect(res.status).toBe(200);
		expect(res.res.headers.get("content-type")).toBe("text/css");
		expect(asked).toEqual(["assets/a-1.b_2.css"]);
	});

	it("without a live session it is an uncacheable 404 that never asks the module", async () => {
		let asked = 0;
		const w = await world({
			parts: {
				web: {
					entry: "main.js",
					asset: async () => {
						asked++;
						return { body: new Uint8Array([1]), type: "text/javascript" };
					},
				},
			},
		});
		const token = await mintToken(w.ana, w.ws.id);
		const cases: [string, Record<string, string>][] = [
			["nobody", {}],
			["a made up cookie", { cookie: "__Host-ocicat_session=nope" }],
			["an empty cookie", { cookie: "__Host-ocicat_session=" }],
			["a token as cookie", { cookie: `__Host-ocicat_session=${token.token}` }],
			[
				"the session under the plain name (https)",
				{ cookie: `ocicat_session=${w.ana.cookies.get(TEST_SESSION_COOKIE)}` },
			],
			["a token", bearer(token.token)],
			[
				"a session and a token",
				{ ...w.cookieOf(w.ana), ...bearer(token.token) },
			],
			[
				"a session and Basic",
				{ ...w.cookieOf(w.ana), authorization: "Basic eDp5" },
			],
		];
		for (const [name, headers] of cases) {
			const res = await w.script().get(CHUNK, headers);
			expect(res.status, name).toBe(404);
			expect(res.body, name).toEqual(NOT_FOUND);
			expect(res.res.headers.get("cache-control"), name).toBe("no-store");
		}

		const gone = w.cookieOf(w.ana);
		await w.ana.post("/auth/logout", {});
		expect((await w.script().get(CHUNK, gone)).status).toBe(404);
		expect(asked).toBe(0);
	});

	it("a disabled person's session gets 404", async () => {
		const w = await world();
		expect((await w.bea.client.get(CHUNK)).status).toBe(200);
		await setUserDisabled(w.t.ctx, w.admin, w.bea.user.id, true);
		expect((await w.bea.client.get(CHUNK)).status).toBe(404);
	});

	it("an old hash, another id and a file the module lacks are 404, never cached", async () => {
		const w = await world();
		for (const path of [
			"/ext/sample/000000000000/main.js",
			`/ext/other/${HASH}/main.js`,
			`/ext/sample/${HASH}/nothing.js`,
			`/ext/sample/${HASH}`,
			`/ext/sample/${HASH}/`,
		]) {
			const res = await w.ana.get(path);
			expect(res.status, path).toBe(404);
			expect(res.body, path).toEqual(NOT_FOUND);
			expect(res.res.headers.get("cache-control") ?? "", path).not.toMatch(
				/immutable|public/,
			);
		}
		await w.t.extensions.activate(sampleExtension({ version: "2.0.0" }));
		expect((await w.ana.get(CHUNK)).status).toBe(404);
		await w.t.extensions.deactivate();
		expect((await w.ana.get(CHUNK)).status).toBe(404);
	});

	it("a path that climbs, doubles a slash or hides either never reaches the module", async () => {
		const asked: string[] = [];
		const w = await world({
			parts: {
				web: {
					entry: "main.js",
					asset: async (path: string) => {
						asked.push(path);
						return { body: new Uint8Array([1]), type: "text/javascript" };
					},
				},
			},
		});
		const cookie = w.cookieOf(w.ana);
		const base = `/ext/sample/${HASH}`;
		const hostile = [
			`${base}/../main.js`,
			`${base}/a/../../../etc/passwd`,
			`${base}/%2e%2e/%2e%2e/secret`,
			`${base}/..%2F..%2Fsecret`,
			`${base}/%252e%252e/secret`,
			`${base}/a/./b.js`,
			`${base}//main.js`,
			`${base}/a//b.js`,
			`${base}/a/`,
			`${base}/%2Fetc%2Fpasswd`,
			`${base}/a%5C..%5Cb`,
			`${base}/main.js%00.png`,
			`${base}/%E0%A4%A`,
			`${base}/.env`,
			`${base}/a/.git/config`,
			`${base}/..`,
		];
		for (const path of hostile) {
			const res = await w.unnormalized(path, cookie);
			expect(res.status, `app ${path}`).toBe(404);
		}
		const port = await listen(w.t.app);
		// Raw on the wire: a path a listener normalizes may only become a plain one.
		for (const path of hostile) await rawGet(port, path, cookie);
		for (const path of asked) {
			expect(path).toMatch(/^[\w-][\w.-]*(\/[\w-][\w.-]*)*$/);
			expect(path.split("/")).not.toContain("..");
		}
		expect(asked.filter((path) => /etc|secret|passwd/.test(path))).toEqual([]);
	});

	it("the web app never answers for /ext/", async () => {
		const webDir = tempDir();
		writeFileSync(
			join(webDir, "index.html"),
			"<!doctype html><title>P</title>",
		);
		const w = await world({}, { webDir });
		for (const path of ["/ext", "/ext/", "/ext/sample", "/ext/other/x/y.js"]) {
			const res = await w.ana.get(path);
			expect(res.status, path).toBe(404);
			expect(res.text, path).not.toContain("<title>");
		}
		// The web's own screens of an extension still are the app.
		for (const path of ["/w/acme/ext/sample", "/admin/ext/sample"])
			expect((await w.t.app.request(path)).status, path).toBe(200);
	});

	it("a file being served lets deactivation wait for it", async () => {
		const entered = deferred();
		const gate = deferred();
		const w = await world({
			parts: {
				web: {
					entry: "main.js",
					asset: async () => {
						entered.resolve();
						await gate.promise;
						return { body: new Uint8Array([120]), type: "text/javascript" };
					},
				},
			},
		});
		const res = w.ana.get(CHUNK);
		await entered.promise;
		const off = w.t.extensions.deactivate();
		await settle();
		expect(w.ext.probe.calls).not.toContain("sample:dispose");
		expect((await w.ana.get(CHUNK)).status).toBe(404);
		gate.resolve();
		expect((await res).status).toBe(200);
		await off;
		expect(w.ext.probe.calls).toContain("sample:dispose");
	});
});

describe("what the installation publishes", { timeout: 30_000 }, () => {
	const METHOD = {
		id: "sample",
		label: { es: "Entrar con Sample", en: "Sign in with Sample" },
		href: `${EXT}/login/start`,
	};
	/** The sample's own button, as `setup` returns it. */
	const METHOD_PARTS = {
		id: METHOD.id,
		label: METHOD.label,
		path: "/login/start",
	};

	it("/instance carries the extension and its sign-in methods", async () => {
		const w = await world();
		const res = await w.anon().get("/instance");
		const body = InstanceDTO.parse(res.body);
		expect(body.extension).toEqual({
			id: "sample",
			version: "1.0.0",
			web: CHUNK,
		});
		expect(body.auth.methods).toEqual([METHOD]);
	});

	it("without an extension /instance says extension null and no methods", async () => {
		const w = await bootWork();
		const body = InstanceDTO.parse((await w.t.client().get("/instance")).body);
		expect(body.extension).toBeNull();
		expect(body.auth.methods).toEqual([]);
	});

	it("an extension with neither web nor methods", async () => {
		const w = await world({
			parts: { web: undefined, loginMethods: undefined },
		});
		const body = InstanceDTO.parse((await w.anon().get("/instance")).body);
		expect(body.extension).toEqual({
			id: "sample",
			version: "1.0.0",
			web: null,
		});
		expect(body.auth.methods).toEqual([]);
		expect((await w.ana.get(CHUNK)).status).toBe(404);
	});

	it("accepts a method path without its slash and publishes only id, label and href", async () => {
		const w = await world({
			parts: {
				loginMethods: [
					{
						id: "sso",
						label: { es: "SSO", en: "SSO", fr: "x" },
						path: "login/start",
						secret: "no",
					},
				],
			},
		});
		const res = await w.anon().get<InstanceDTO>("/instance");
		expect(res.body.auth.methods).toEqual([
			{
				id: "sso",
				label: { es: "SSO", en: "SSO" },
				href: `${EXT}/login/start`,
			},
		]);
	});

	it("ocicat.json says the same without the chunk, and its ETag follows the activation", async () => {
		const w = await bootWork();
		const anon = w.t.client();
		const url = "/.well-known/ocicat.json";
		const before = await anon.get<Record<string, unknown>>(url);
		const etag = before.res.headers.get("etag") ?? "";
		const without = OcicatJson.parse(before.body);
		expect(without.auth.methods).toEqual([]);
		expect("extension" in before.body).toBe(false);

		await w.t.extensions.activate(sampleExtension());
		const on = await anon.get<Record<string, unknown>>(url, {
			"if-none-match": etag,
		});
		expect(on.status).toBe(200);
		expect(on.res.headers.get("etag")).not.toBe(etag);
		const doc = OcicatJson.parse(on.body);
		expect(doc.auth.methods).toEqual([METHOD]);
		expect(on.body.extension).toEqual({ id: "sample", version: "1.0.0" });

		await w.t.extensions.deactivate();
		expect((await anon.get(url)).res.headers.get("etag")).toBe(etag);
	});

	it("buttons changed while the extension runs: /instance at once, ocicat.json with another ETag", async () => {
		const w = await world();
		const anon = w.anon();
		const url = "/.well-known/ocicat.json";
		const before = await anon.get(url);
		const etag = before.res.headers.get("etag") ?? "";
		expect(before.res.headers.get("cache-control")).toBe("public, max-age=60");

		const host = w.ext.probe.host as HostApi;
		const other = { id: "other", label: METHOD.label, path: "/other" };
		expect(await host.auth.setLoginMethods([METHOD_PARTS, other])).toEqual({
			applied: true,
		});
		const published = [
			METHOD,
			{ ...METHOD, id: "other", href: `${EXT}/other` },
		];
		const res = await anon.get<InstanceDTO>("/instance");
		expect(res.body.auth.methods).toEqual(published);
		const on = await anon.get<Record<string, unknown>>(url, {
			"if-none-match": etag,
		});
		expect(on.status).toBe(200);
		expect(on.res.headers.get("etag") === etag).toBe(false);
		expect(OcicatJson.parse(on.body).auth.methods).toEqual(published);
	});
});

describe("host.auth.signIn", { timeout: 30_000 }, () => {
	it("creates the session and sets the same cookie as every other sign-in", async () => {
		const w = await world();
		w.ext.probe.signInAs = w.bea.user.id;
		const before = await w.sessions(w.bea.user.id);
		const c = w.anon();
		const res = await c.get(`${EXT}/login/start?next=%2Fw%2Facme`);
		expect(res.status).toBe(302);
		expect(res.res.headers.get("location")).toBe("https://ocicat.test/w/acme");
		expect(res.res.headers.get("cache-control")).toBe("no-store");
		expect(await w.sessions(w.bea.user.id)).toBe(before + 1);

		const byPassword = await w.anon().post("/auth/login", {
			email: "bea@example.com",
			password: SETUP_BODY.password,
		});
		const shape = (lines: string[]) =>
			lines.map((line) => line.replace(/=[^;]+/, "=…"));
		expect(shape(res.res.headers.getSetCookie())).toEqual(
			shape(byPassword.res.headers.getSetCookie()),
		);
		const me = await c.get<{ user: { id: string } }>("/auth/me");
		expect(me.status).toBe(200);
		expect(me.text).toContain(w.bea.user.id);
		expect((await c.get(CHUNK)).status).toBe(200);
	});

	it("closes the session it replaces, and no other", async () => {
		const w = await world();
		const old = w.cookieOf(w.ana);
		const bea = w.cookieOf(w.bea.client);
		w.ext.probe.signInAs = w.gus.user.id;
		expect((await w.ana.get(`${EXT}/login/start`)).status).toBe(302);
		expect((await w.script().get("/auth/me", old)).status).toBe(401);
		expect((await w.script().get("/auth/me", bea)).status).toBe(200);
		expect((await w.ana.get("/auth/me")).text).toContain(w.gus.user.id);
	});

	it("a disabled person, an agent and nobody are 403: no session, no cookie, the old one stays", async () => {
		const w = await world();
		const agent = await createAgent(w.t.ctx, w.admin, {
			workspaceId: w.ws.id,
			name: "Bot",
		});
		await setUserDisabled(w.t.ctx, w.admin, w.gus.user.id, true);
		for (const userId of [w.gus.user.id, agent.id, "no-such-user", ""]) {
			w.ext.probe.signInAs = userId;
			const before = await w.sessions(userId);
			const res = await w.bea.client.get<{ error: { code: string } }>(
				`${EXT}/login/start`,
			);
			expect(res.status, userId).toBe(403);
			expect(res.body.error.code, userId).toBe("forbidden");
			expect(res.res.headers.getSetCookie().length, userId).toBe(0);
			expect(await w.sessions(userId), userId).toBe(before);
		}
		expect((await w.bea.client.get("/auth/me")).status).toBe(200);
	});

	it("a token never becomes a session", async () => {
		const w = await world({
			parts: { bearerRules: [["GET", "/login/start"]] },
		});
		w.ext.probe.signInAs = w.admin.userId;
		const token = await mintToken(w.ana, w.ws.id);
		const before = await w.sessions(w.admin.userId);
		const res = await w.script().get(`${EXT}/login/start`, bearer(token.token));
		expect(res.status).toBe(403);
		expect(res.res.headers.getSetCookie().length).toBe(0);
		expect(await w.sessions(w.admin.userId)).toBe(before);
	});

	it("next never leaves the installation", async () => {
		const w = await world();
		w.ext.probe.signInAs = w.bea.user.id;
		for (const next of [
			"https://evil.example/",
			"//evil.example",
			"/\\evil.example",
			"\\\\evil.example",
			"@evil.example",
			".evil.example",
			":8443/x",
			"javascript:alert(1)",
			"/x://evil.example",
			"/\t/evil.example",
			"/\r\nset-cookie: a=1",
			" //evil.example",
			"w/acme",
			"",
			`/${"a".repeat(2100)}`,
		]) {
			const res = await w
				.anon()
				.get(`${EXT}/login/start?next=${encodeURIComponent(next)}`);
			expect(res.status, next).toBe(302);
			expect(res.res.headers.get("location"), next).toBe(
				"https://ocicat.test/",
			);
		}
		for (const next of ["/%2F%2Fevil.example", "/..//evil.example"]) {
			const res = await w
				.anon()
				.get(`${EXT}/login/start?next=${encodeURIComponent(next)}`);
			const to = new URL(res.res.headers.get("location") ?? "");
			expect(to.origin, next).toBe("https://ocicat.test");
		}
		const none = await w.anon().get(`${EXT}/login/start`);
		expect(none.res.headers.get("location")).toBe("https://ocicat.test/");
	});
});

describe("GET /api/v1/admin/extension", { timeout: 30_000 }, () => {
	it("is the installation admins' only", async () => {
		const w = await world();
		const wsAdmin = await w.t.addMember({
			workspace: w.ws.id,
			inviterId: w.admin.userId,
			email: "wsadmin@example.com",
			role: "admin",
		});
		expect((await w.anon().get("/admin/extension")).status).toBe(401);
		expect((await w.bea.client.get("/admin/extension")).status).toBe(403);
		expect((await w.gus.client.get("/admin/extension")).status).toBe(403);
		expect((await wsAdmin.client.get("/admin/extension")).status).toBe(403);
		const token = await mintToken(w.ana, w.ws.id);
		const byToken = await w
			.script()
			.get("/admin/extension", bearer(token.token));
		expect(byToken.status).toBe(403);

		const res = await w.ana.get("/admin/extension");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			state: "active",
			id: "sample",
			version: "1.0.0",
		});
		expect(res.res.headers.get("cache-control")).toBe("no-store");
		await setInstanceAdmin(w.t.ctx, w.admin, w.bea.user.id, {
			isInstanceAdmin: true,
		});
		expect((await w.bea.client.get("/admin/extension")).status).toBe(200);
	});

	it("says none, and why one failed", async () => {
		const w = await bootWork();
		expect((await w.ana.get("/admin/extension")).body).toEqual({
			state: "none",
		});
		await w.t.extensions.activate(sampleExtension({ throwIn: "setup" }));
		expect((await w.ana.get("/admin/extension")).body).toEqual({
			state: "failed",
			id: "sample",
			version: "1.0.0",
			message: "setup failed on purpose",
		});
	});

	it("words the host's own reason in the request's language", async () => {
		const w = await bootWork();
		await w.t.extensions.activate(
			sampleExtension({ parts: { routes: 1 as never } }),
		);
		for (const [lang, message] of [
			["es", "routes no es una aplicación de Hono"],
			["en", "routes is not a Hono app"],
		] as const) {
			const res = await w.ana.get("/admin/extension", {
				"accept-language": lang,
			});
			expect(res.body).toEqual({
				state: "failed",
				id: "sample",
				version: "1.0.0",
				message: expect.stringContaining(message),
			});
		}
	});
});
