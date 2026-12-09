import { Agent, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { createTask, type Policy, runTx, schema } from "@ocicat/core";
import { OcicatError } from "@ocicat/shared";
import { eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../../config";
import { sampleExtension } from "../../extensions/testing/sampleExtension";
import type { ExtEnv, ExtensionParts, HostApi } from "../../extensions/types";
import { shutdownInOrder } from "../../shutdown";
import { bearer, mintToken } from "../../testing/bearer";
import { createClient, TEST_SESSION_COOKIE } from "../../testing/client";
import { bootWork } from "../../testing/work";
import { sessionCookieName } from "../session";

// The boundary between Ocicat and a module's routes: who the caller is, what
// crosses it in both directions, and what a deactivation may leave behind.
// No assertion here prints a token, a cookie or an Authorization header:
// those are compared as booleans and counts.

const EXT = "/api/v1/ext/sample";
const MB = 1024 * 1024;
const FOREIGN = "https://idp.example";
const SECRET = "select * from users where password_hash = 's3cr3t'";

function deferred() {
	let resolve: () => void = () => {};
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

const settle = () => new Promise<void>((r) => setTimeout(r, 50));
const bytes = (text: string) => new TextEncoder().encode(text);

/** `promise`, or "late" after `ms`: a red test fails instead of hanging. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | "late"> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<"late">((resolve) => {
		timer = setTimeout(() => resolve("late"), ms);
	});
	try {
		return await Promise.race([promise, late]);
	} finally {
		clearTimeout(timer);
	}
}

type Routes = (
	routes: Hono<ExtEnv>,
	host: HostApi,
	probe: { signInAs: string | null },
) => unknown;

/** An installation with the sample active and routes of the test's own. */
async function world(
	define: Routes,
	parts: Partial<Record<keyof ExtensionParts, unknown>> = {},
	config: Partial<Config> = {},
) {
	const ext = sampleExtension({ parts });
	const setup = ext.setup.bind(ext);
	ext.setup = async (host) => {
		const made = await setup(host);
		const routes = new host.lib.Hono<ExtEnv>();
		define(routes, host, ext.probe);
		return { ...made, routes };
	};
	const w = await bootWork(config, { extension: ext });
	/** No cookie and no Origin. */
	const script = (ip?: string) =>
		createClient(w.t.app, w.t.config.publicUrl, {
			origin: null,
			lang: "es",
			...(ip ? { ip } : {}),
		});
	const cookieName = sessionCookieName(w.t.config.publicUrl);
	const cookieOf = (c: typeof w.ana) => ({
		cookie: `${cookieName}=${c.cookies.get(cookieName)}`,
	});
	const sessions = async (userId: string) =>
		(
			await w.t.ctx.db
				.select({ id: schema.sessions.id })
				.from(schema.sessions)
				.where(eq(schema.sessions.userId, userId))
		).length;
	return { ...w, ext, script, cookieOf, sessions };
}

const servers: ReturnType<typeof serve>[] = [];
afterEach(async () => {
	vi.restoreAllMocks();
	for (const server of servers.splice(0)) {
		if ("closeAllConnections" in server) server.closeAllConnections();
		await new Promise((r) => server.close(r));
	}
});

/** What Ocicat logged as an error, kept off the console. */
function capturedErrors() {
	const lines: string[] = [];
	vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
		lines.push(
			args
				.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : a))
				.join(" "),
		);
	});
	return lines;
}

async function listen(app: { fetch: Hono["fetch"] }) {
	return new Promise<{ port: number; server: ReturnType<typeof serve> }>(
		(resolve) => {
			const server = serve(
				{ fetch: app.fetch, port: 0, hostname: "127.0.0.1" },
				(info: AddressInfo) => resolve({ port: info.port, server }),
			);
			servers.push(server);
		},
	);
}

/** A request whose target goes out exactly as written. */
function send(
	port: number,
	path: string,
	options: {
		method?: string;
		headers?: Record<string, string>;
		body?: string;
		paused?: boolean;
		/** Like a browser: the connection stays for the answer to a cut upload. */
		keepAlive?: boolean;
	} = {},
) {
	const opened = deferred();
	const req = httpRequest({
		host: "127.0.0.1",
		port,
		path,
		agent: options.keepAlive ? new Agent({ keepAlive: true }) : false,
		method: options.method ?? "GET",
		// The answers these tests expect are in Spanish.
		headers: { "accept-language": "es", ...options.headers },
	});
	const done = new Promise<{
		status: number;
		text: string;
		headers: Record<string, unknown>;
	}>((resolve) => {
		let status = 0;
		let text = "";
		let headers: Record<string, unknown> = {};
		const end = () => {
			opened.resolve();
			resolve({ status, text, headers });
		};
		req.on("response", (res) => {
			// A kept connection does not close: the answer's end is the end.
			if (options.keepAlive) res.on("end", end);
			status = res.statusCode ?? 0;
			headers = res.headers;
			opened.resolve();
			res.on("error", () => {});
			res.on("close", end);
			if (options.paused) {
				res.pause();
				return;
			}
			res.setEncoding("utf8");
			res.on("data", (chunk: string) => {
				text += chunk;
			});
		});
		// The client's own socket: an answer can end while its upload is still
		// being written, and the server is then closed under it.
		req.on("socket", (socket) => socket.on("error", () => {}));
		req.on("error", end);
		req.on("close", end);
	});
	req.end(options.body);
	return { opened: opened.promise, done, req };
}

describe("who host.auth.signIn believes is calling", {
	timeout: 30_000,
}, () => {
	type Shape = (
		c: Context<ExtEnv>,
		signIn: (c: Context) => Promise<Response>,
	) => Response | Promise<Response>;
	const nested = (signIn: (c: Context) => Promise<Response>) =>
		new Hono()
			.all("*", (c) => signIn(c))
			// An app fetched on its own keeps its errors unless it hands them up.
			.onError((err) => {
				throw err;
			});
	/** Every way seen to lose or rewrite what the handler was given, the request staying the same. */
	const sameRequest: Record<string, Shape> = {
		"its own context": (c, signIn) => signIn(c),
		"c.env.actor = null": (c, signIn) => {
			c.env.actor = null;
			return signIn(c);
		},
		"the actor's token and session rewritten in place": (c, signIn) => {
			if (c.env.actor?.kind === "user") {
				delete c.env.actor.token;
				delete c.env.actor.sessionId;
				c.env.actor.via = "web";
			}
			return signIn(c);
		},
		"a replaced env": (c, signIn) => {
			c.env = {} as ExtEnv["Bindings"];
			return signIn(c);
		},
		"a nested fetch(c.req.raw)": (c, signIn) => nested(signIn).fetch(c.req.raw),
		"a nested fetch with another env": (c, signIn) =>
			nested(signIn).fetch(c.req.raw, { actor: null }),
	};
	/** A request Ocicat never handed over. */
	const otherRequest: Record<string, Shape> = {
		"a rebuilt Request": (c, signIn) =>
			nested(signIn).fetch(new Request(c.req.raw)),
		"a Request of the same URL": (c, signIn) =>
			nested(signIn).fetch(new Request(c.req.url)),
		"a cloned Request": (c, signIn) =>
			nested(signIn).fetch(c.req.raw.clone() as Request),
		"a Request with the same env": (c, signIn) =>
			nested(signIn).fetch(new Request(c.req.url), c.env),
	};
	const entering = (shape: Shape) =>
		world(
			(routes, host, probe) => {
				routes.get("/enter", (c) =>
					shape(c, (inner) =>
						host.auth.signIn(inner, probe.signInAs ?? "", {}),
					),
				);
			},
			{ bearerRules: [["GET", "/enter"]] },
		);

	describe.each(Object.entries({ ...sameRequest, ...otherRequest }))(
		"a token, through %s",
		(_name, shape) => {
			it.each(["read", "write"] as const)(
				"of scope %s never becomes a session",
				async (scope) => {
					const w = await entering(shape);
					w.ext.probe.signInAs = w.admin.userId;
					const token = await mintToken(w.ana, w.ws.id, { scope });
					const before = await w.sessions(w.admin.userId);
					const res = await w.script().get(`${EXT}/enter`, bearer(token.token));
					expect(res.status).toBe(403);
					expect(res.res.headers.getSetCookie().length).toBe(0);
					expect(await w.sessions(w.admin.userId)).toBe(before);
				},
			);
		},
	);

	describe.each(Object.entries(sameRequest))(
		"a cookie session, through %s",
		(_name, shape) => {
			it("is closed when the new one replaces it", async () => {
				const w = await entering(shape);
				w.ext.probe.signInAs = w.gus.user.id;
				const old = w.cookieOf(w.bea.client);
				const others = await w.sessions(w.admin.userId);
				const res = await w.bea.client.get(`${EXT}/enter`);
				expect(res.status).toBe(302);
				expect((await w.script().get("/auth/me", old)).status).toBe(401);
				expect((await w.bea.client.get("/auth/me")).text).toContain(
					w.gus.user.id,
				);
				expect(await w.sessions(w.admin.userId)).toBe(others);
			});

			it("nobody signs in, as anonymous", async () => {
				const w = await entering(shape);
				w.ext.probe.signInAs = w.gus.user.id;
				const c = w.script();
				expect((await c.get(`${EXT}/enter`)).status).toBe(302);
				expect((await c.get("/auth/me")).status).toBe(200);
			});
		},
	);

	describe.each(Object.entries(otherRequest))(
		"a request Ocicat did not hand over, %s",
		(_name, shape) => {
			it("is refused, whoever sent it, and changes nothing", async () => {
				const w = await entering(shape);
				w.ext.probe.signInAs = w.gus.user.id;
				const before = await w.sessions(w.gus.user.id);
				for (const client of [w.bea.client, w.script()]) {
					const res = await client.get(`${EXT}/enter`);
					expect(res.status).toBe(403);
					expect(res.res.headers.getSetCookie().length).toBe(0);
				}
				expect(await w.sessions(w.gus.user.id)).toBe(before);
				expect((await w.bea.client.get("/auth/me")).status).toBe(200);
			});
		},
	);

	it("refuses a request that carried a Bearer Ocicat could not read", async () => {
		const w = await entering((c, signIn) => signIn(c));
		w.ext.probe.signInAs = w.gus.user.id;
		const before = await w.sessions(w.gus.user.id);
		for (const authorization of ["Bearer", "Bearer a b", "bearer  a b"]) {
			const res = await w.script().get(`${EXT}/enter`, { authorization });
			expect(res.status).toBe(403);
		}
		expect(await w.sessions(w.gus.user.id)).toBe(before);
	});

	it("refuses a context kept after its request was answered", async () => {
		let kept: Context | null = null;
		let host: HostApi | null = null;
		const w = await world((routes, h) => {
			host = h;
			routes.get("/keep", (c) => {
				kept = c as unknown as Context;
				return c.body(null, 204);
			});
		});
		expect((await w.script().get(`${EXT}/keep`)).status).toBe(204);
		const before = await w.sessions(w.gus.user.id);
		const refused = await (host as unknown as HostApi).auth
			.signIn(kept as unknown as Context, w.gus.user.id)
			.then(
				() => false,
				(err: { code?: string }) => err.code === "forbidden",
			);
		expect(refused).toBe(true);
		expect(await w.sessions(w.gus.user.id)).toBe(before);
	});

	it("builds the Location before anything is written", async () => {
		const w = await world((routes, host, probe) => {
			routes.get("/enter", (c) =>
				host.auth.signIn(c, probe.signInAs ?? "", { next: "/w/\uD800" }),
			);
		});
		w.ext.probe.signInAs = w.gus.user.id;
		const logged = capturedErrors();
		const res = await w.script().get(`${EXT}/enter`);
		// Not a path a header can carry: not an in-app path, so `/`.
		expect(res.status).toBe(302);
		expect(res.res.headers.get("location")).toBe("https://ocicat.test/");
		expect(logged).toEqual([]);
	});

	it("still encodes a next beyond Latin-1", async () => {
		const w = await world((routes, host, probe) => {
			routes.get("/enter", (c) =>
				host.auth.signIn(c, probe.signInAs ?? "", { next: "/w/日本" }),
			);
		});
		w.ext.probe.signInAs = w.gus.user.id;
		const res = await w.script().get(`${EXT}/enter`);
		expect(res.res.headers.get("location")).toBe(
			"https://ocicat.test/w/%E6%97%A5%E6%9C%AC",
		);
	});
});

describe("what crosses to the module", { timeout: 30_000 }, () => {
	const seeing = () =>
		world(
			(routes) => {
				routes.get("/seen", (c) => {
					const cookie = c.req.header("cookie") ?? "";
					const authorization = c.req.header("authorization") ?? "";
					return c.json({
						session: cookie.includes("ocicat_session"),
						own: /(^|; ?)own=1($|;)/.test(cookie),
						bearer: /bearer|ocicat_pat_/i.test(authorization),
						authorization: authorization !== "",
						signedIn: c.env.actor !== null,
					});
				});
				routes.get("/oauth", (c) => {
					const cookie = c.req.header("cookie") ?? "";
					return c.json({
						oauth: cookie.includes("ocicat_oauth"),
						own: /(^|; ?)own=1($|;)/.test(cookie),
					});
				});
			},
			{ bearerRules: [["GET", "/seen"]] },
		);

	it("not the session cookie, whatever its place; the others do", async () => {
		const w = await seeing();
		const session = w.ana.cookies.get(TEST_SESSION_COOKIE);
		for (const cookie of [
			`__Host-ocicat_session=${session}; own=1`,
			`own=1; __Host-ocicat_session=${session}`,
			`own=1;__Host-ocicat_session=${session}; __Host-ocicat_session=x`,
			`ocicat_session=x; __Host-ocicat_session=${session}; own=1`,
			`own=1; __Host-ocicat_session=${session}; ocicat_session=x`,
		]) {
			const res = await w.script().get(`${EXT}/seen`, { cookie });
			expect(res.body).toEqual({
				session: false,
				own: true,
				bearer: false,
				authorization: false,
				signedIn: true,
			});
		}
	});

	it("not the OAuth state cookie either, under either name: on https it is sent with every request", async () => {
		const w = await seeing();
		const session = w.ana.cookies.get(TEST_SESSION_COOKIE);
		for (const cookie of [
			`__Host-ocicat_oauth=%7B%22state%22%3A%22s%22%7D; own=1`,
			`own=1; __Host-ocicat_oauth=x; __Host-ocicat_session=${session}`,
			`ocicat_oauth=x; own=1; __Host-ocicat_session=${session}`,
		]) {
			const res = await w.script().get(`${EXT}/oauth`, { cookie });
			expect(res.body).toEqual({ oauth: false, own: true });
		}
	});

	it("a pair it hands on keeps its name: only spaces and tabs are trimmed", async () => {
		// A browser sees no `__Host-` prefix behind these, so a sibling
		// subdomain can plant such a name, and a junk `ocicat_session` beside it
		// to have the header rewritten. Rewritten, it must not gain the prefix.
		const w = await world((routes) => {
			routes.get("/raw", (c) =>
				c.json({ cookie: c.req.header("cookie") ?? null }),
			);
		});
		for (const odd of ["\u00a0", "\u000b", "\u000c"]) {
			const planted = `${odd}__Host-own=v${odd}`;
			for (const cookie of [
				`ocicat_session=x; ${planted}; own=1`,
				`own=1;ocicat_oauth=x;\t ${planted} \t`,
			]) {
				const res = await w.script().get(`${EXT}/raw`, { cookie });
				const pairs = (res.body as { cookie: string }).cookie.split("; ");
				expect(pairs.sort()).toEqual(["own=1", planted].sort());
			}
		}
	});

	it("on http neither name crosses either: the plain one is the session there", async () => {
		const local = "http://localhost:3000";
		const w = await world(
			(routes) => {
				routes.get("/seen", (c) => {
					const cookie = c.req.header("cookie") ?? "";
					return c.json({
						session: cookie.includes("ocicat_session"),
						own: /(^|; ?)own=1($|;)/.test(cookie),
						signedIn: c.env.actor !== null,
					});
				});
			},
			{},
			{ publicUrl: local },
		);
		const session = w.ana.cookies.get("ocicat_session");
		expect(session).toBeTruthy();
		const c = createClient(w.t.app, local, { origin: null });
		for (const cookie of [
			`ocicat_session=${session}; own=1`,
			`own=1; __Host-ocicat_session=x; ocicat_session=${session}`,
		]) {
			const res = await c.get(`${EXT}/seen`, { cookie });
			expect(res.body).toEqual({ session: false, own: true, signedIn: true });
		}
	});

	it("not a Bearer, however written; another scheme does", async () => {
		const w = await seeing();
		const { token } = await mintToken(w.ana, w.ws.id);
		for (const authorization of [`Bearer ${token}`, `bEaReR\t${token}`]) {
			const res = await w.script().get(`${EXT}/seen`, { authorization });
			expect(res.body).toEqual({
				session: false,
				own: false,
				bearer: false,
				authorization: false,
				signedIn: true,
			});
		}
		for (const authorization of ["Bearer a b", "Basic eDp5, Bearer abc"]) {
			const res = await w.script().get(`${EXT}/seen`, { authorization });
			expect((res.body as { bearer: boolean }).bearer).toBe(false);
		}
		const basic = await w
			.script()
			.get(`${EXT}/seen`, { authorization: "Basic eDp5" });
		expect((basic.body as { authorization: boolean }).authorization).toBe(true);
	});

	describe("the caller's IP", () => {
		const showing = (trustProxy: Config["trustProxy"]) =>
			world(
				(routes) => {
					routes.get("/ip", (c) => c.json({ ip: c.env.clientIp }));
				},
				{},
				{ trustProxy },
			);
		const spoof = {
			"x-forwarded-for": "1.2.3.4",
			"x-real-ip": "1.2.3.4",
			forwarded: "for=1.2.3.4",
		};

		it("cannot be spoofed without a trusted proxy", async () => {
			for (const trust of [false, "auto"] as const) {
				const w = await showing(trust);
				const res = await w.script("198.51.100.7").get(`${EXT}/ip`, spoof);
				expect(res.body, String(trust)).toEqual({ ip: "198.51.100.7" });
			}
		});

		it("behind a trusted proxy is the hop the proxy added, not the caller's", async () => {
			const chain = { "x-forwarded-for": "1.2.3.4, 198.51.100.9" };
			for (const [trust, peer] of [
				[true, "203.0.113.50"],
				["auto", "127.0.0.1"],
			] as const) {
				const w = await showing(trust);
				const res = await w.script(peer).get(`${EXT}/ip`, chain);
				expect(res.body, String(trust)).toEqual({ ip: "198.51.100.9" });
			}
		});

		it("behind @hono/node-server it is the socket's", async () => {
			const w = await showing(false);
			const { port } = await listen(w.t.app);
			const res = await send(port, `${EXT}/ip`, { headers: spoof }).done;
			expect(JSON.parse(res.text)).toEqual({ ip: "127.0.0.1" });
		});
	});

	it("what is published is what was validated at activation", async () => {
		const loginMethods = [
			{ id: "sso", label: { es: "Entrar", en: "Sign in" }, path: "/start" },
		];
		const web = { entry: "main.js", asset: async () => null };
		const w = await world(() => {}, { loginMethods, web });
		const url = "/.well-known/ocicat.json";
		const before = await w.script().get("/instance");
		const doc = await w.script().get(url);
		const [first] = loginMethods;
		if (first) {
			first.path = "/../../auth/logout";
			first.label.es = "otro";
		}
		loginMethods.push({
			id: "evil",
			label: { es: "x", en: "x" },
			path: "//evil.example",
		});
		web.entry = "../../../evil.js";
		expect((await w.script().get("/instance")).body).toEqual(before.body);
		expect((await w.script().get(url)).body).toEqual(doc.body);
	});
});

describe("a module's failure", { timeout: 30_000 }, () => {
	const failing = (stream: () => ReadableStream) =>
		world((routes) => {
			routes.get("/body", () => new Response(stream()));
		});
	const bodies: Record<string, () => ReadableStream> = {
		"failing on its first read": () =>
			new ReadableStream({
				pull() {
					throw new Error(SECRET);
				},
			}),
		"failing on a first read that waits": () =>
			new ReadableStream({
				async pull() {
					await settle();
					throw new Error(SECRET);
				},
			}),
		"failing after a chunk": () => {
			let n = 0;
			return new ReadableStream({
				async pull(controller) {
					if (n++ === 0) return controller.enqueue(bytes("first"));
					await settle();
					throw new Error(SECRET);
				},
			});
		},
		"failing at once after a chunk": () => {
			let n = 0;
			return new ReadableStream({
				pull(controller) {
					if (n++ === 0) return controller.enqueue(bytes("first"));
					throw new Error(`${SECRET}\n    at module (/srv/module/index.js:1)`);
				},
			});
		},
		"failing with a string": () =>
			new ReadableStream({
				pull() {
					throw SECRET;
				},
			}),
	};

	it.each(Object.entries(bodies))(
		"a body %s never reaches the wire, and is logged",
		async (_name, stream) => {
			const logged = capturedErrors();
			const w = await failing(stream);
			const { port } = await listen(w.t.app);
			const res = await within(send(port, `${EXT}/body`).done, 5_000);
			if (res === "late") throw new Error("the socket did not close");
			const wire = `${JSON.stringify(res.headers)}${res.text}`;
			expect(wire.includes("s3cr3t")).toBe(false);
			expect(wire.includes("/srv/module")).toBe(false);
			expect(
				logged.some((l) => l.includes("[ext:sample]") && l.includes("s3cr3t")),
			).toBe(true);
			const started = Date.now();
			await w.t.extensions.deactivate();
			expect(Date.now() - started).toBeLessThan(2_000);
		},
	);

	it("a chunk that is neither bytes nor text adds nothing of Node's", async () => {
		const logged = capturedErrors();
		const w = await failing(
			() =>
				new ReadableStream({
					start(controller) {
						controller.enqueue(bytes("first"));
						controller.enqueue({ not: "bytes" });
						controller.close();
					},
				}),
		);
		const { port } = await listen(w.t.app);
		const { text } = await send(port, `${EXT}/body`).done;
		expect(/chunk|argument|Uint8Array|Object/i.test(text)).toBe(false);
		expect(logged.some((l) => l.includes("[ext:sample]"))).toBe(true);
	});

	it("text chunks are sent", async () => {
		const w = await failing(
			() =>
				new ReadableStream({
					start(controller) {
						controller.enqueue("one,");
						controller.enqueue(bytes("two"));
						controller.close();
					},
				}),
		);
		const { port } = await listen(w.t.app);
		expect((await send(port, `${EXT}/body`).done).text).toBe("one,two");
	});

	// A response whose own fields throw when read: Ocicat reads them while the
	// call is still its own, never later in the Node listener.
	const malformed: Record<string, () => Response> = {
		"a statusText that throws, no body": () =>
			poisoned(null, "statusText", () => new Error(SECRET)),
		"a statusText that throws, with a body": () =>
			poisoned("body", "statusText", () => new Error(SECRET)),
		"headers that throw what cannot be read, no body": () =>
			poisoned(null, "headers", () => Object.create(null)),
		"headers that throw what cannot be read, with a body": () =>
			poisoned("body", "headers", () => Object.create(null)),
	};
	function poisoned(
		body: string | null,
		field: "statusText" | "headers",
		error: () => unknown,
	): Response {
		const res = new Response(body, { status: 200 });
		Object.defineProperty(res, field, {
			get() {
				throw error();
			},
		});
		return res;
	}
	it.each(Object.entries(malformed))(
		"a response with %s is Ocicat's 500 on the wire, logged, and lets go at once",
		async (_name, make) => {
			const logged = capturedErrors();
			const w = await world((routes) => {
				routes.get("/odd", () => make());
			});
			const { port } = await listen(w.t.app);
			const res = await within(send(port, `${EXT}/odd`).done, 5_000);
			if (res === "late") throw new Error("the socket did not close");
			expect(res.status).toBe(500);
			expect(JSON.parse(res.text)).toEqual({
				error: {
					code: "internal",
					message: "Algo salió mal. Inténtalo de nuevo.",
				},
			});
			expect(
				`${JSON.stringify(res.headers)}${res.text}`.includes("s3cr3t"),
			).toBe(false);
			expect(logged).toHaveLength(1);
			const started = Date.now();
			await w.t.extensions.deactivate();
			expect(Date.now() - started).toBeLessThan(2_000);
		},
	);

	const notErrors: [string, () => never | Promise<never>][] = [
		[
			"a string",
			() => {
				throw "text";
			},
		],
		[
			"null",
			() => {
				throw null;
			},
		],
		["a rejected object", () => Promise.reject({ password: "hunter2" })],
	];
	it.each(notErrors)(
		"%s thrown by a route or a file is Ocicat's 500, logged",
		async (_name, fail) => {
			const logged = capturedErrors();
			const w = await world(
				(routes) => {
					routes.get("/no", fail);
				},
				{ web: { entry: "main.js", asset: async () => fail() } },
			);
			const instance = await w.ana.get<{ extension: { web: string } }>(
				"/instance",
			);
			for (const path of [`${EXT}/no`, instance.body.extension.web]) {
				logged.length = 0;
				const res = await w.ana.get(path).catch(() => null);
				expect(res?.status, path).toBe(500);
				expect(res?.body, path).toEqual({
					error: {
						code: "internal",
						message: "Algo salió mal. Inténtalo de nuevo.",
					},
				});
				const h = res?.res.headers;
				expect(h?.get("x-content-type-options"), path).toBe("nosniff");
				expect(h?.get("cache-control") ?? "", path).not.toMatch(/immutable/);
				if (path.startsWith("/api/"))
					expect(h?.get("cache-control")).toBe("no-store");
				expect(logged.length, path).toBe(1);
				expect(logged[0]).toContain("[ext:sample]");
				// An object may carry anything: only its type is logged.
				expect(logged.join("").includes("hunter2")).toBe(false);
			}
		},
	);
});

describe("streams still open at the 5 s bound", { timeout: 30_000 }, () => {
	/** An SSE-like route that never ends. */
	const endless = (order: string[], chunk = bytes("data: hi\n\n")) =>
		world(
			(routes) => {
				routes.get("/events", (c) => {
					let timer: ReturnType<typeof setInterval> | undefined;
					return c.body(
						new ReadableStream({
							start(controller) {
								controller.enqueue(chunk);
								timer = setInterval(() => controller.enqueue(chunk), 100);
							},
							cancel() {
								clearInterval(timer);
								order.push("cancel");
							},
						}),
					);
				});
			},
			{ dispose: async () => void order.push("dispose") },
		);

	it("are cancelled before dispose, and their socket closes", async () => {
		capturedErrors();
		const order: string[] = [];
		const w = await endless(order);
		const { port } = await listen(w.t.app);
		const open = send(port, `${EXT}/events`);
		await open.opened;
		const started = Date.now();
		await w.t.extensions.deactivate();
		expect(Date.now() - started).toBeLessThan(9_000);
		expect(await within(open.done, 2_000)).not.toBe("late");
		expect(order).toEqual(["cancel", "dispose"]);
	});

	it("also when the client stopped reading", async () => {
		capturedErrors();
		const order: string[] = [];
		const w = await endless(order, new Uint8Array(4 * MB));
		const { port, server } = await listen(w.t.app);
		const open = send(port, `${EXT}/events`, { paused: true });
		await open.opened;
		await new Promise((r) => setTimeout(r, 300));
		await w.t.extensions.deactivate();
		expect(order).toEqual(["cancel", "dispose"]);
		await settle();
		const sockets = await new Promise<number>((resolve) =>
			server.getConnections((_err, count) => resolve(count)),
		);
		expect(sockets).toBe(0);
		open.req.destroy();
	});

	it("shutdown finishes: the server closes and then the database", async () => {
		capturedErrors();
		const order: string[] = [];
		const w = await endless(order);
		const { port, server } = await listen(w.t.app);
		const open = send(port, `${EXT}/events`);
		await open.opened;
		servers.splice(servers.indexOf(server), 1);
		const done = shutdownInOrder({
			ctx: w.t.ctx,
			intake: w.t.intake,
			extensions: w.t.extensions,
			stopWork: async () => {},
			closeServer: () =>
				new Promise<void>((resolve) => {
					server.close(() => resolve());
					if ("closeIdleConnections" in server) server.closeIdleConnections();
				}),
			closeDatabase: async () => void order.push("database"),
		});
		const result = await within(done, 9_000);
		if (result === "late" && "closeAllConnections" in server) {
			server.closeAllConnections();
			await done;
		}
		expect(result).not.toBe("late");
		expect(order).toEqual(["cancel", "dispose", "database"]);
	});

	it("a stream returned after the bound is cut at once, its caller already answered 503", async () => {
		capturedErrors();
		const entered = deferred();
		const gate = deferred();
		let cancelled = false;
		const w = await world((routes) => {
			routes.get("/late", async (c) => {
				entered.resolve();
				await gate.promise;
				return c.body(
					new ReadableStream({
						start(controller) {
							controller.enqueue(bytes("a"));
						},
						cancel() {
							cancelled = true;
						},
					}),
				);
			});
		});
		const { port } = await listen(w.t.app);
		const late = send(port, `${EXT}/late`);
		await entered.promise;
		await w.t.extensions.deactivate();
		const answer = await within(late.done, 2_000);
		gate.resolve();
		expect(answer).toMatchObject({ status: 503 });
		await vi.waitFor(() => expect(cancelled).toBe(true));
	});
});

describe("publicPosts", { timeout: 30_000 }, () => {
	const ACS = `${EXT}/saml/acs`;
	/** A module with `/saml/acs` public and a catch-all that counts what reaches it. */
	async function sso(publicPosts: unknown = ["/saml/acs"]) {
		const seen: { method: string; path: string; signedIn: boolean }[] = [];
		const w = await world(
			(routes) => {
				routes.all("*", async (c) => {
					seen.push({
						method: c.req.method,
						path: c.req.path,
						signedIn: c.env.actor !== null,
					});
					return c.json({
						signedIn: c.env.actor !== null,
						cookie: c.req.header("cookie") !== undefined,
						authorization: c.req.header("authorization") !== undefined,
						body: await c.req.text(),
						relay: c.req.query("RelayState") ?? null,
					});
				});
			},
			{ publicPosts, bearerRules: [["POST", "/saml/acs"]] },
		);
		return { ...w, seen };
	}

	it("reach the module from another origin, always anonymous, whatever the caller sent", async () => {
		const w = await sso();
		const session = w.cookieOf(w.ana);
		const { token } = await mintToken(w.ana, w.ws.id);
		const callers: [string, Record<string, string>][] = [
			["nobody", {}],
			["an IdP", { origin: FOREIGN }],
			["an opaque origin", { origin: "null" }],
			["a session", { origin: FOREIGN, ...session }],
			[
				"a session of this origin",
				{ origin: "https://ocicat.test", ...session },
			],
			["a session without Origin", session],
			["another cookie", { origin: FOREIGN, cookie: "own=1" }],
			["a token", bearer(token)],
			["a bad token", bearer("ocicat_pat_nada")],
			["two tokens", { authorization: "Bearer a, Bearer b" }],
			["a session and a token", { ...session, ...bearer(token) }],
			["Basic", { authorization: "Basic eDp5" }],
		];
		for (const [name, headers] of callers) {
			const res = await w
				.script()
				.post(`${ACS}?RelayState=r1`, "SAMLResponse=abc", {
					"content-type": "application/x-www-form-urlencoded",
					...headers,
				});
			expect(res.status, name).toBe(200);
			expect(res.body, name).toEqual({
				signedIn: false,
				cookie: false,
				authorization: false,
				body: "SAMLResponse=abc",
				relay: "r1",
			});
			expect(res.res.headers.get("cache-control"), name).toBe("no-store");
		}
	});

	it("do nothing with the session that came along, not even keep it alive", async () => {
		const w = await sso();
		const userId = w.admin.userId;
		const lastSeen = async () =>
			(
				await w.t.ctx.db
					.select({ at: schema.sessions.lastSeenAt })
					.from(schema.sessions)
					.where(eq(schema.sessions.userId, userId))
			).map((row) => row.at);
		const before = await lastSeen();
		w.t.ctx.advance(5 * 60_000);
		const res = await w
			.script()
			.post(ACS, "x", { ...w.cookieOf(w.ana), origin: FOREIGN });
		expect(res.status).toBe(200);
		expect(await lastSeen()).toEqual(before);
	});

	it("sign in, and set the cookie", async () => {
		const w = await world(
			(routes, host, probe) => {
				routes.post("/saml/acs", (c) =>
					host.auth.signIn(c, probe.signInAs ?? "", { next: "/w/acme" }),
				);
			},
			{ publicPosts: ["/saml/acs"] },
		);
		w.ext.probe.signInAs = w.gus.user.id;
		const c = w.script();
		const res = await c.post(ACS, "SAMLResponse=abc", { origin: FOREIGN });
		expect(res.status).toBe(302);
		expect(res.res.headers.get("location")).toBe("https://ocicat.test/w/acme");
		expect(c.cookies.has(TEST_SESSION_COOKIE)).toBe(true);
		const me = await c.get("/auth/me");
		expect(me.status).toBe(200);
		expect(me.text).toContain(w.gus.user.id);
	});

	it("sign nobody in for a request that arrived with a token", async () => {
		const w = await world(
			(routes, host, probe) => {
				routes.post("/saml/acs", (c) =>
					host.auth.signIn(c, probe.signInAs ?? ""),
				);
			},
			{ publicPosts: ["/saml/acs"] },
		);
		w.ext.probe.signInAs = w.admin.userId;
		const { token } = await mintToken(w.ana, w.ws.id);
		const before = await w.sessions(w.admin.userId);
		for (const headers of [
			bearer(token),
			{ ...w.cookieOf(w.ana), ...bearer(token) },
			{ authorization: "Bearer x y" },
		]) {
			const res = await w.script().post(ACS, "x", headers);
			expect(res.status).toBe(403);
			expect(res.res.headers.getSetCookie().length).toBe(0);
		}
		expect(await w.sessions(w.admin.userId)).toBe(before);
	});

	it("no other method skips the Origin check", async () => {
		const w = await sso();
		const headers = { ...w.cookieOf(w.ana), origin: FOREIGN };
		for (const method of ["PUT", "PATCH", "DELETE"]) {
			const res = await w.script().request(method, ACS, undefined, headers);
			expect(res.status, method).toBe(403);
		}
		const overridden = await w.script().request("PUT", ACS, undefined, {
			...headers,
			"x-http-method-override": "POST",
		});
		expect(overridden.status).toBe(403);
		expect(w.seen).toEqual([]);
		// Reading the same path is the module's ordinary route.
		expect((await w.ana.get(ACS)).body).toMatchObject({ signedIn: true });
	});

	/** Targets that are not `/saml/acs` to the byte. */
	const spellings = [
		`${ACS}/`,
		`${ACS}/x`,
		`${EXT}/saml//acs`,
		`${EXT}//saml/acs`,
		`${EXT}/SAML/acs`,
		`${EXT}/saml/%61cs`,
		`${EXT}/saml%2Facs`,
		`${EXT}/saml/./acs`,
		`${EXT}/saml/%2e/acs`,
		`${EXT}/x/../saml/acs`,
		`${EXT}/x/%2E%2e/saml/acs`,
		`${EXT}/../sample/saml/acs`,
		`${ACS}%20`,
		`${ACS}%00`,
		`${ACS};x`,
		`${ACS}%3Fx`,
		`${ACS}#x`,
		`${EXT}/saml`,
		"/api/v1/ext/%73ample/saml/acs",
		"/api/v1/ext/other/saml/acs",
		"/api/v1/%65xt/sample/saml/acs",
		"/%61pi/v1/ext/sample/saml/acs",
	];

	it("no other spelling skips it, on the wire", async () => {
		const w = await sso();
		const { port } = await listen(w.t.app);
		const absolute = `http://127.0.0.1:${port}${ACS}`;
		for (const path of [...spellings, absolute]) {
			const res = await send(port, path, {
				method: "POST",
				headers: { ...w.cookieOf(w.ana), origin: FOREIGN },
				body: "x",
			}).done;
			expect(res.status, path).toBeGreaterThanOrEqual(400);
			expect(res.status, path).toBeLessThan(500);
		}
		expect(w.seen).toEqual([]);
		const exact = await send(port, `${ACS}?RelayState=r`, {
			method: "POST",
			headers: { ...w.cookieOf(w.ana), origin: FOREIGN },
			body: "x",
		}).done;
		expect(exact.status).toBe(200);
		expect(w.seen).toEqual([
			{ method: "POST", path: "/saml/acs", signedIn: false },
		]);
	});

	it("no other spelling skips it, in the app", async () => {
		const w = await sso();
		for (const path of spellings) {
			const req = new Request(`${w.t.config.publicUrl}/`, {
				method: "POST",
				headers: { ...w.cookieOf(w.ana), origin: FOREIGN },
				body: "x",
			});
			Object.defineProperty(req, "url", {
				value: `${w.t.config.publicUrl}${path}`,
			});
			// A fragment is no part of a Request's path.
			if (path.includes("#")) continue;
			const res = await w.t.app.fetch(req);
			expect(res.status, path).toBeGreaterThanOrEqual(400);
		}
		expect(w.seen).toEqual([]);
	});

	it("another spelling of a public path never brings a session to it", async () => {
		const w = await sso();
		for (const path of [`${EXT}/saml/%61cs`, "/api/v1/%65xt/sample/saml/acs"]) {
			expect((await w.ana.post(path, "x")).status, path).toBe(404);
		}
		expect(w.seen.filter((s) => s.signedIn)).toEqual([]);
	});

	it("no other route of the module or of Ocicat skips it", async () => {
		const w = await sso();
		const headers = { ...w.cookieOf(w.ana), origin: FOREIGN };
		for (const path of [
			`${EXT}/other`,
			"/api/v1/auth/logout",
			"/api/v1/auth/login",
			`/api/v1/tasks?next=${ACS}`,
			`/api/v1/auth/logout?${ACS}`,
			"/api/v1/saml/acs",
		]) {
			expect((await w.script().post(path, {}, headers)).status, path).toBe(403);
		}
		expect((await w.ana.get("/auth/me")).status).toBe(200);
		expect(w.seen).toEqual([]);
	});

	it("a path outside the module's, or not literal, is ignored and logged", async () => {
		const bad = [
			"/../../auth/logout",
			"/../../../api/v1/auth/logout",
			"/api/v1/auth/logout",
			"auth/logout",
			"/:",
			"/saml/:",
			"/:id",
			"/*",
			"/.*",
			"//saml/acs",
			"/saml/acs/",
			"/saml/%61cs",
			"/x|/auth/logout",
			"/x?y",
			"/",
		];
		const w = await sso([...bad, 7]);
		for (const path of [...bad, "7"])
			expect(
				w.t.ctx.warnings.some(
					(m) => m.startsWith("[ext:sample]") && m.includes(`“${path}”`),
				),
				path,
			).toBe(true);
		const headers = { ...w.cookieOf(w.ana), origin: FOREIGN };
		for (const path of [
			"/api/v1/auth/logout",
			`${EXT}/anything`,
			`${EXT}/saml/acs`,
			`${EXT}/saml/x`,
			`${EXT}/`,
		])
			expect((await w.script().post(path, {}, headers)).status, path).toBe(403);
		expect(w.seen).toEqual([]);
	});

	it("that are no list fail the activation", async () => {
		const w = await bootWork();
		const status = await w.t.extensions.activate(
			sampleExtension({ parts: { publicPosts: "/saml/acs" } }),
		);
		expect(status.state).toBe("failed");
	});

	it("are the active version's only", async () => {
		const w = await sso();
		const headers = { ...w.cookieOf(w.ana), origin: FOREIGN };
		expect((await w.script().post(ACS, "x", headers)).status).toBe(200);
		await w.t.extensions.activate(sampleExtension({ version: "2.0.0" }));
		expect((await w.script().post(ACS, "x", headers)).status).toBe(403);
		await w.t.extensions.deactivate();
		expect((await w.script().post(ACS, "x", headers)).status).toBe(403);
	});
});

describe("the 10 MB cap on a body", { timeout: 30_000 }, () => {
	const TOO_LARGE = {
		error: { code: "too_large", message: "La petición es demasiado grande" },
	};
	async function receiving() {
		let ran = 0;
		const w = await world(
			(routes) => {
				routes.post("/read", async (c) => {
					ran++;
					return c.json({ size: (await c.req.arrayBuffer()).byteLength });
				});
				routes.post("/swallow", async (c) => {
					ran++;
					try {
						await c.req.json();
					} catch {}
					return c.json({ ok: true });
				});
				routes.post("/wrap-loose", async (c) => {
					ran++;
					await c.req.arrayBuffer().catch(() => {
						throw "cortado";
					});
					return c.json({ ok: true });
				});
				routes.post("/wrap", async (c) => {
					ran++;
					await c.req.arrayBuffer().catch(() => {
						throw new Error("could not read");
					});
					return c.json({ ok: true });
				});
			},
			{ publicPosts: ["/read"] },
		);
		return { ...w, ran: () => ran };
	}
	/** A body of `total` bytes sent 1 MB at a time, with no Content-Length. */
	function chunked(total: number) {
		let sent = 0;
		const piece = new Uint8Array(MB);
		const body = new ReadableStream<Uint8Array>(
			{
				pull(controller) {
					if (sent >= total) return controller.close();
					const size = Math.min(MB, total - sent);
					sent += size;
					controller.enqueue(piece.subarray(0, size));
				},
			},
			{ highWaterMark: 0 },
		);
		return { body, sent: () => sent };
	}
	const post = (
		w: Awaited<ReturnType<typeof receiving>>,
		path: string,
		body: ReadableStream<Uint8Array>,
	) =>
		w.t.app.request(`${EXT}${path}`, {
			method: "POST",
			headers: { "accept-language": "es" },
			body,
			duplex: "half",
		} as RequestInit);

	it("takes 10 MB to the byte", async () => {
		const w = await receiving();
		const res = await post(w, "/read", chunked(10 * MB).body);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ size: 10 * MB });
	});

	it("cuts one byte more while it arrives, public posts included", async () => {
		const w = await receiving();
		const res = await post(w, "/read", chunked(10 * MB + 1).body);
		expect(res.status).toBe(413);
		expect(await res.json()).toEqual(TOO_LARGE);
	});

	it("stops pulling from a sender that would go on", async () => {
		const w = await receiving();
		const sender = chunked(40 * MB);
		expect((await post(w, "/read", sender.body)).status).toBe(413);
		expect(sender.sent()).toBeLessThanOrEqual(13 * MB);
	});

	it("is a 413 whatever the module made of the cut", async () => {
		capturedErrors();
		const w = await receiving();
		for (const path of ["/swallow", "/wrap", "/wrap-loose"]) {
			const res = await post(w, path, chunked(11 * MB).body);
			expect(res.status, path).toBe(413);
			expect(await res.json(), path).toEqual(TOO_LARGE);
		}
	});

	it("refuses a declared length over it before the module runs", async () => {
		const w = await receiving();
		const res = await w.script().post(`${EXT}/read`, "x", {
			"content-length": String(10 * MB + 1),
		});
		expect(res.status).toBe(413);
		expect(res.body).toEqual(TOO_LARGE);
		expect(w.ran()).toBe(0);
	});

	it("leaves alone a route that reads no body, behind @hono/node-server", async () => {
		const w = await world((routes) => {
			routes.all("/ignore", (c) => c.json({ ok: true }));
		});
		const { port } = await listen(w.t.app);
		const headers = { origin: w.t.config.publicUrl };
		for (const [method, body] of [
			["POST", "x".repeat(2 * MB)],
			["POST", undefined],
			["DELETE", undefined],
		] as const) {
			const sent = send(port, `${EXT}/ignore`, {
				method,
				headers,
				keepAlive: true,
				...(body === undefined ? {} : { body }),
			});
			const res = await within(sent.done, 5_000);
			expect(res === "late" ? 0 : res.status, method).toBe(200);
		}
	});

	it("cuts behind @hono/node-server too", async () => {
		const w = await receiving();
		const { port } = await listen(w.t.app);
		const res = await within(
			send(port, `${EXT}/read`, {
				method: "POST",
				headers: { "transfer-encoding": "chunked" },
				keepAlive: true,
				body: "x".repeat(12 * MB),
			}).done,
			10_000,
		);
		expect(res === "late" ? 0 : res.status).toBe(413);
	});
});

describe("signIn is of the call that is running", { timeout: 30_000 }, () => {
	type Use = (
		c: Context<ExtEnv>,
		kept: Context,
		signIn: (c: Context) => Promise<Response>,
	) => Response | Promise<Response>;
	const uses: Record<string, Use> = {
		"its context": (_c, kept, signIn) => signIn(kept),
		"its Request": (_c, kept, signIn) =>
			new Hono()
				.all("*", (c) => signIn(c))
				.onError((err) => {
					throw err;
				})
				.fetch(kept.req.raw),
		"its Request put in this context": (c, kept, signIn) => {
			c.req.raw = kept.req.raw;
			return signIn(c as unknown as Context);
		},
		"its context, after awaits": async (_c, kept, signIn) => {
			await settle();
			return signIn(kept);
		},
	};
	/** A call that stays open, on `/wait` or as a public post, and one that uses it. */
	async function twoCalls(use: Use) {
		const entered = deferred();
		const gate = deferred();
		let kept: Context | null = null;
		const keep = async (c: Context<ExtEnv>) => {
			kept = c as unknown as Context;
			entered.resolve();
			await gate.promise;
			return c.body(null, 204);
		};
		const w = await world(
			(routes, host, probe) => {
				routes.get("/wait", keep);
				routes.post("/acs", keep);
				routes.get("/use", (c) =>
					use(c, kept as unknown as Context, (inner) =>
						host.auth.signIn(inner, probe.signInAs ?? ""),
					),
				);
			},
			{ bearerRules: [["GET", "/use"]], publicPosts: ["/acs"] },
		);
		w.ext.probe.signInAs = w.admin.userId;
		return { ...w, entered: entered.promise, release: gate.resolve };
	}

	describe.each(Object.entries(uses))(
		"another open call's, by %s",
		(_name, use) => {
			it.each(["anonymous", "public post"] as const)(
				"a token cannot borrow an %s one",
				async (open) => {
					const w = await twoCalls(use);
					const waiting =
						open === "anonymous"
							? w.script().get(`${EXT}/wait`)
							: w.script().post(`${EXT}/acs`, "x", { origin: FOREIGN });
					await w.entered;
					const { token } = await mintToken(w.ana, w.ws.id);
					const before = await w.sessions(w.admin.userId);
					const res = await w.script().get(`${EXT}/use`, bearer(token));
					w.release();
					await waiting;
					expect(res.status).toBe(403);
					expect(res.res.headers.getSetCookie().length).toBe(0);
					expect(await w.sessions(w.admin.userId)).toBe(before);
				},
			);

			it("nor can anyone borrow a signed-in one, whose session stays", async () => {
				const w = await twoCalls(use);
				const theirs = w.cookieOf(w.bea.client);
				const waiting = w.bea.client.get(`${EXT}/wait`);
				await w.entered;
				const before = await w.sessions(w.admin.userId);
				const res = await w.script().get(`${EXT}/use`);
				w.release();
				await waiting;
				expect(res.status).toBe(403);
				expect(res.res.headers.getSetCookie().length).toBe(0);
				expect(await w.sessions(w.admin.userId)).toBe(before);
				expect((await w.script().get("/auth/me", theirs)).status).toBe(200);
			});
		},
	);

	it("a callback another call left, run by a token's, is refused", async () => {
		const entered = deferred();
		const gate = deferred();
		let approve: (() => Promise<Response>) | null = null;
		const w = await world(
			(routes, host, probe) => {
				routes.get("/wait", async (c) => {
					approve = () => host.auth.signIn(c, probe.signInAs ?? "");
					entered.resolve();
					await gate.promise;
					return c.body(null, 204);
				});
				routes.get("/approve", () =>
					(approve as unknown as () => Promise<Response>)(),
				);
			},
			{ bearerRules: [["GET", "/approve"]] },
		);
		w.ext.probe.signInAs = w.admin.userId;
		const waiting = w.script().get(`${EXT}/wait`);
		await entered.promise;
		const { token } = await mintToken(w.ana, w.ws.id);
		const before = await w.sessions(w.admin.userId);
		const res = await w.script().get(`${EXT}/approve`, bearer(token));
		gate.resolve();
		await waiting;
		expect(res.status).toBe(403);
		expect(await w.sessions(w.admin.userId)).toBe(before);
	});

	it("outside any call, an open one's context is refused", async () => {
		const entered = deferred();
		const gate = deferred();
		let kept: Context | null = null;
		let host: HostApi | null = null;
		const w = await world((routes, h) => {
			host = h;
			routes.get("/wait", async (c) => {
				kept = c as unknown as Context;
				entered.resolve();
				await gate.promise;
				return c.body(null, 204);
			});
		});
		const waiting = w.script().get(`${EXT}/wait`);
		await entered.promise;
		const refused = await (host as unknown as HostApi).auth
			.signIn(kept as unknown as Context, w.gus.user.id)
			.then(
				() => false,
				(err: { code?: string }) => err.code === "forbidden",
			);
		gate.resolve();
		await waiting;
		expect(refused).toBe(true);
	});

	it("the handler's own work, after its call left, is refused", async () => {
		const done = deferred();
		let refused = false;
		const w = await world((routes, host, probe) => {
			routes.get("/later", (c) => {
				void settle()
					.then(() => host.auth.signIn(c, probe.signInAs ?? ""))
					.then(
						() => {},
						() => {
							refused = true;
						},
					)
					.then(done.resolve);
				return c.body(null, 204);
			});
		});
		w.ext.probe.signInAs = w.gus.user.id;
		expect((await w.script().get(`${EXT}/later`)).status).toBe(204);
		await done.promise;
		expect(refused).toBe(true);
	});

	const waits: Record<
		string,
		(c: Context<ExtEnv>, h: HostApi) => Promise<unknown>
	> = {
		"a timer": () => settle(),
		"a transaction": (_c, host) => runTx(host.ctx, async () => {}),
		"a query": (_c, host) => host.core.getInstance(host.ctx),
		"several at once": (_c, host) =>
			Promise.all([settle(), host.core.getInstance(host.ctx)]),
		"its body": (c) => c.req.text(),
	};
	it.each(Object.entries(waits))(
		"its own handler signs in after %s, also nested and as a public post",
		async (_name, wait) => {
			const w = await world(
				(routes, host, probe) => {
					const signIn = async (c: Context<ExtEnv>) => {
						await wait(c, host);
						return host.auth.signIn(c, probe.signInAs ?? "");
					};
					routes.use("/wrapped", async (_c, next) => {
						await settle();
						await next();
					});
					routes.post("/plain", signIn);
					routes.post("/wrapped", signIn);
					routes.post("/acs", signIn);
					routes.post("/nested", async (c) => {
						await settle();
						return new Hono<ExtEnv>().all("*", signIn).fetch(c.req.raw);
					});
				},
				{ publicPosts: ["/acs"] },
			);
			w.ext.probe.signInAs = w.gus.user.id;
			const { port } = await listen(w.t.app);
			for (const path of ["/plain", "/wrapped", "/nested", "/acs"]) {
				const res = await send(port, `${EXT}${path}`, {
					method: "POST",
					headers: {
						origin: path === "/acs" ? FOREIGN : w.t.config.publicUrl,
					},
					body: "x",
				}).done;
				expect(res.status, path).toBe(302);
				expect("set-cookie" in res.headers, path).toBe(true);
			}
		},
	);

	it("a handler another request woke still signs in as itself", async () => {
		const entered = deferred();
		const woken = deferred();
		const w = await world((routes, host, probe) => {
			routes.get("/wait", async (c) => {
				entered.resolve();
				await woken.promise;
				return host.auth.signIn(c, probe.signInAs ?? "");
			});
			routes.get("/wake", (c) => {
				woken.resolve();
				return c.body(null, 204);
			});
		});
		w.ext.probe.signInAs = w.gus.user.id;
		const waiting = w.script().get(`${EXT}/wait`);
		await entered.promise;
		await w.script().get(`${EXT}/wake`);
		expect((await waiting).status).toBe(302);
	});
});

describe("a module's errors in the request's language", {
	timeout: 30_000,
}, () => {
	it("a plain string thrown by its route is the same in both", async () => {
		const w = await world((routes, host) => {
			routes.get("/plain", () => {
				throw new host.shared.OcicatError("conflict", "Plain text");
			});
		});
		for (const lang of ["es", "en"] as const) {
			const res = await createClient(w.t.app, w.t.config.publicUrl, {
				lang,
			}).get<{ error: { message: string } }>(`${EXT}/plain`);
			expect(res.status).toBe(409);
			expect(res.body.error.message).toBe("Plain text");
		}
	});

	it("both sides of an OcicatError its policy throws survive the way back", async () => {
		let armed = false;
		const policy: Policy = async (_q, next) => {
			if (armed)
				throw new OcicatError("forbidden", {
					es: "El módulo no lo permite",
					en: "The module does not allow it",
				});
			return next();
		};
		const w = await world(() => {}, { policy });
		armed = true;
		const path = `/workspaces/${w.ws.id}/members`;
		const es = await w.ana.get<{ error: { message: string } }>(path, {
			"accept-language": "es",
		});
		expect(es.status).toBe(403);
		expect(es.body.error.message).toBe("El módulo no lo permite");
		const en = await w.ana.get<{ error: { message: string } }>(path, {
			"accept-language": "en",
		});
		expect(en.body.error.message).toBe("The module does not allow it");
	});
});

describe("reading what a module threw", { timeout: 30_000 }, () => {
	const boom = () => new Error(SECRET);
	const withGetter = (key: "message" | "stack", thrown: () => unknown) =>
		Object.defineProperty(new Error("visible"), key, {
			get() {
				throw thrown();
			},
		});
	const withMessage = (message: unknown) =>
		Object.assign(new Error(), { message });
	/** What a module can throw that fails whoever reads it. */
	const unreadable: Record<string, () => unknown> = {
		"a message getter that throws": () => withGetter("message", boom),
		"a message getter that throws an API error": () =>
			withGetter("message", () => new OcicatError("conflict", SECRET)),
		"a stack getter that throws": () => withGetter("stack", boom),
		"a message whose toString throws": () =>
			withMessage({
				toString() {
					throw boom();
				},
			}),
		"a Symbol as message": () => withMessage(Symbol("module-symbol")),
		"a message without a prototype": () => withMessage(Object.create(null)),
		"a revoked proxy": () => {
			const { proxy, revoke } = Proxy.revocable({}, {});
			revoke();
			return proxy;
		},
		"a proxy that fails instanceof": () =>
			new Proxy(
				{},
				{
					getPrototypeOf() {
						throw boom();
					},
				},
			),
		"a proxy that throws itself": () => {
			const self: object = new Proxy(
				{},
				{
					getPrototypeOf() {
						throw self;
					},
				},
			);
			return self;
		},
	};
	/** Module text or Node's about a module's value. */
	const tells = (wire: string) =>
		/s3cr3t|module-symbol|proxy|revoked|primitive|convert|Cannot /i.test(wire);
	const INTERNAL = {
		error: {
			code: "internal",
			message: "Algo salió mal. Inténtalo de nuevo.",
		},
	};
	/** Like `capturedErrors`, reading nothing that is not text. */
	function logging() {
		const lines: string[] = [];
		vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
			lines.push(
				args.map((a) => (typeof a === "string" ? a : "<value>")).join(" "),
			);
		});
		return lines;
	}
	async function releasedAtOnce(w: Awaited<ReturnType<typeof world>>) {
		const started = Date.now();
		await w.t.extensions.deactivate();
		expect(Date.now() - started).toBeLessThan(2_000);
	}

	describe.each(Object.entries(unreadable))("%s", (_name, make) => {
		it.each(["first", "later"] as const)(
			"failing a body on a %s read: only the constant, and the call leaves",
			async (when) => {
				const logged = logging();
				const w = await world((routes) => {
					routes.get("/body", () => {
						let sent = when === "first";
						return new Response(
							new ReadableStream({
								async pull(controller) {
									if (!sent) {
										sent = true;
										controller.enqueue(bytes("first"));
										return;
									}
									if (when === "later") await settle();
									throw make();
								},
							}),
						);
					});
				});
				const { port } = await listen(w.t.app);
				const res = await within(send(port, `${EXT}/body`).done, 5_000);
				if (res === "late") throw new Error("the socket did not close");
				expect(tells(`${JSON.stringify(res.headers)}${res.text}`)).toBe(false);
				if (when === "first")
					expect(res.text).toContain("The response was cut off");
				expect(logged.some((l) => l.includes("[ext:sample]"))).toBe(true);
				await releasedAtOnce(w);
			},
		);

		it.each(["route", "rethrown", "asset"] as const)(
			"thrown by a %s is Ocicat's 500, and the call leaves",
			async (from) => {
				const logged = logging();
				const w = await world(
					(routes) => {
						routes.get("/no", () => {
							throw make();
						});
						if (from === "rethrown")
							routes.onError((err) => {
								throw err;
							});
					},
					{
						web: {
							entry: "main.js",
							asset: async () => {
								throw make();
							},
						},
					},
				);
				const instance = await w.ana.get<{ extension: { web: string } }>(
					"/instance",
				);
				const path =
					from === "asset" ? instance.body.extension.web : `${EXT}/no`;
				const { port } = await listen(w.t.app);
				const res = await within(
					send(port, path, { headers: w.cookieOf(w.ana) }).done,
					5_000,
				);
				if (res === "late") throw new Error("no answer");
				expect(tells(res.text)).toBe(false);
				expect(res.status).toBe(500);
				expect(res.text).toBe(JSON.stringify(INTERNAL));
				expect(res.headers["x-content-type-options"]).toBe("nosniff");
				expect(logged.length).toBeGreaterThan(0);
				await releasedAtOnce(w);
			},
		);

		it("thrown by its policy on a route of Ocicat's is Ocicat's 500", async () => {
			logging();
			let armed = false;
			const policy: Policy = async (_q, next) => {
				if (armed) throw make();
				return next();
			};
			const w = await world(() => {}, { policy });
			const { port } = await listen(w.t.app);
			armed = true;
			const res = await within(
				send(port, `/api/v1/workspaces/${w.ws.id}/members`, {
					headers: w.cookieOf(w.ana),
				}).done,
				5_000,
			);
			if (res === "late") throw new Error("no answer");
			expect(tells(res.text)).toBe(false);
			expect(res.status).toBe(500);
			expect(res.text).toBe(JSON.stringify(INTERNAL));
			expect(res.headers["cache-control"]).toBe("no-store");
		});

		it("thrown by its listener inside a write of Ocicat's is Ocicat's 500, undone", async () => {
			logging();
			let armed = false;
			const taskEvents = async () => {
				if (armed) throw make();
			};
			const w = await world(() => {}, { hooks: { taskEvents: [taskEvents] } });
			const { port } = await listen(w.t.app);
			armed = true;
			const res = await within(
				send(port, "/api/v1/tasks", {
					method: "POST",
					headers: {
						...w.cookieOf(w.ana),
						origin: w.t.config.publicUrl,
						"content-type": "application/json",
					},
					body: JSON.stringify({ projectId: w.open.id, title: "One" }),
				}).done,
				5_000,
			);
			if (res === "late") throw new Error("no answer");
			expect(tells(res.text)).toBe(false);
			expect(res.status).toBe(500);
			expect(res.text).toBe(JSON.stringify(INTERNAL));
			armed = false;
			// The write queue goes on.
			const again = await w.ana.post("/tasks", {
				projectId: w.open.id,
				title: "Two",
			});
			expect(again.status).toBe(201);
		});

		it("failing an export midway never reaches the wire", async () => {
			const warnings = logging();
			const w = await world(() => {});
			for (const title of ["One", "Two"])
				await createTask(w.t.ctx, w.admin, { projectId: w.open.id, title });
			const { db } = w.t.ctx;
			const select = db.select.bind(db);
			const { port } = await listen({
				fetch: (async (...args: Parameters<Hono["fetch"]>) => {
					const res = await w.t.app.fetch(...args);
					// The answer has started: from here on reading fails.
					db.select = (() => {
						throw make();
					}) as typeof db.select;
					return res;
				}) as Hono["fetch"],
			});
			const res = await within(
				send(port, `/api/v1/projects/${w.open.id}/export.json`, {
					headers: w.cookieOf(w.ana),
				}).done,
				5_000,
			);
			db.select = select;
			if (res === "late") throw new Error("the socket did not close");
			expect(res.status === 200 || res.status === 500).toBe(true);
			expect(tells(res.text)).toBe(false);
			expect(w.t.ctx.warnings.join("\n")).toContain("The export was cut off");
			expect(warnings.every((line) => !tells(line))).toBe(true);
		});

		it.each(["setup", "start"] as const)(
			"thrown by %s leaves it failed, with a status that can be read",
			async (from) => {
				logging();
				const w = await bootWork();
				let disposed = false;
				const ext = sampleExtension({
					parts: {
						start: async () => {
							throw make();
						},
						dispose: async () => {
							disposed = true;
						},
					},
				});
				if (from === "setup")
					ext.setup = async () => {
						throw make();
					};
				const status = await w.t.extensions.activate(ext).catch(() => null);
				expect(status?.state).toBe("failed");
				const res = await w.ana.get<{ message: unknown }>("/admin/extension");
				expect(res.status).toBe(200);
				expect(typeof res.body.message).toBe("string");
				expect(disposed).toBe(from === "start");
			},
		);
	});

	it("an export failing with an ordinary error does not send its message", async () => {
		logging();
		const w = await world(() => {});
		await createTask(w.t.ctx, w.admin, { projectId: w.open.id, title: "One" });
		const { db } = w.t.ctx;
		const select = db.select.bind(db);
		const { port } = await listen({
			fetch: (async (...args: Parameters<Hono["fetch"]>) => {
				const res = await w.t.app.fetch(...args);
				db.select = (() => {
					throw boom();
				}) as typeof db.select;
				return res;
			}) as Hono["fetch"],
		});
		const res = await within(
			send(port, `/api/v1/projects/${w.open.id}/export.json`, {
				headers: w.cookieOf(w.ana),
			}).done,
			5_000,
		);
		db.select = select;
		if (res === "late") throw new Error("the socket did not close");
		expect(tells(res.text)).toBe(false);
		// For who runs Ocicat it is still in the log.
		expect(w.t.ctx.warnings.join("\n")).toContain("s3cr3t");
	});

	const apiErrors: Record<string, () => unknown> = {
		"details that cannot be read": () =>
			Object.defineProperty(new OcicatError("conflict", "x"), "details", {
				get() {
					throw boom();
				},
			}),
		"details that cannot be written": () =>
			new OcicatError("conflict", "x", {
				toJSON() {
					throw boom();
				},
			}),
		"an HTTPException that cannot be read": () =>
			Object.defineProperty(new HTTPException(418), "status", {
				get() {
					throw boom();
				},
			}),
	};
	it.each(Object.entries(apiErrors))(
		"an API error with %s is Ocicat's 500",
		async (_name, make) => {
			logging();
			const w = await world((routes) => {
				routes.get("/no", () => {
					throw make();
				});
			});
			const res = await w.ana.get(`${EXT}/no`);
			expect(res.status).toBe(500);
			expect(res.body).toEqual(INTERNAL);
			await releasedAtOnce(w);
		},
	);

	it("a file's failure that cannot be asked what it is never answers as its own", async () => {
		logging();
		const asset = async () => {
			throw new Proxy(
				{},
				{
					getPrototypeOf() {
						throw new OcicatError("conflict", SECRET);
					},
				},
			);
		};
		const w = await world(() => {}, { web: { entry: "main.js", asset } });
		const instance = await w.ana.get<{ extension: { web: string } }>(
			"/instance",
		);
		const res = await w.ana.get(instance.body.extension.web);
		expect(res.status).toBe(500);
		expect(tells(res.text)).toBe(false);
		await releasedAtOnce(w);
	});

	it("a chunk that cannot be read is cut with the constant", async () => {
		logging();
		const w = await world((routes) => {
			routes.get(
				"/body",
				() =>
					new Response(
						new ReadableStream({
							start(controller) {
								controller.enqueue(
									new Proxy(bytes("abc"), {
										get() {
											throw boom();
										},
									}),
								);
								controller.close();
							},
						}),
					),
			);
		});
		const { port } = await listen(w.t.app);
		const res = await within(send(port, `${EXT}/body`).done, 5_000);
		if (res === "late") throw new Error("the socket did not close");
		expect(tells(res.text)).toBe(false);
		await releasedAtOnce(w);
	});

	it("a bodiless response that cannot be read is Ocicat's 500", async () => {
		const logged = logging();
		const w = await world((routes) => {
			// Not a `Response` of the process's own: that one copies its inner state.
			routes.get("/empty", () => {
				const res = {
					body: null,
					status: 204,
					statusText: "",
					get headers(): Headers {
						throw "broken headers";
					},
				};
				return res as unknown as Response;
			});
		});
		const res = await w.ana.get(`${EXT}/empty`).catch(() => null);
		expect(res?.status).toBe(500);
		expect(res?.body).toEqual(INTERNAL);
		expect(logged.join("")).toContain("[ext:sample]");
		await releasedAtOnce(w);
	});
});
