import { get } from "node:http";
import { connect } from "node:net";
import {
	type Actor,
	createComment,
	createTask,
	type Policy,
	runTx,
	schema,
} from "@cactusdeck/pulso-core";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { sampleExtension } from "./extensions/testing/sampleExtension";
import type { BeforeTool, ExtEnv, HostApi } from "./extensions/types";
import { mintToken } from "./testing/bearer";
import { TEST_SESSION_COOKIE } from "./testing/client";
import { bootMcp, INITIALIZE } from "./testing/mcp";
import { bootRealtime, TestSocket } from "./testing/realtime";
import { deferred, sleep, startShutdown, within } from "./testing/shutdown";

// Shutdown: nothing new is taken, and what was already in flight keeps the
// extension's policy and hook until it ends.

const HELD = "needs approval";
const holdAll: BeforeTool = async () => ({
	proceed: false,
	reply: { content: [{ type: "text", text: HELD }] },
});
const COMMENT = {
	jsonrpc: "2.0",
	id: 5,
	method: "tools/call",
	params: { name: "add_comment", arguments: { issue: "OPN-1", body: "no" } },
};
// The sample renames the app, and its brand holds while Pulso closes.
const CLOSING = {
	error: { code: "unavailable", message: "Sample is shutting down" },
};

async function world(
	parts: Record<string, unknown> = {},
	{ extension = true } = {},
) {
	const entered = deferred();
	/** Keeps the drain busy for its whole 5 s. */
	const routes = new Hono<ExtEnv>().get("/hung", () => {
		entered.resolve();
		return new Promise<never>(() => {});
	});
	const ext = sampleExtension({ parts: { routes, ...parts } });
	const r = await bootMcp({}, extension ? { extension: ext } : {});
	const task = await createTask(r.t.ctx, r.admin, {
		projectId: r.open.id,
		title: "T",
	});
	const cookie = `${TEST_SESSION_COOKIE}=${r.ana.cookies.get(TEST_SESSION_COOKIE)}`;
	const beaCookie = `${TEST_SESSION_COOKIE}=${r.bea.client.cookies.get(TEST_SESSION_COOKIE)}`;
	const origin = r.t.config.publicUrl;
	const token = await mintToken(r.ana, r.ws.id);
	const init = await r.raw({ token: token.token, body: INITIALIZE });
	const sessionId = init.headers.get("mcp-session-id") ?? "";
	await init.text();
	const answerOf = (res: Promise<Response>) =>
		res.then(
			async (got) => ({
				status: got.status,
				text: await got.text(),
				headers: got.headers,
			}),
			() => ({ status: 0, text: "", headers: new Headers() }),
		);
	const mcp = (body: unknown) =>
		answerOf(r.raw({ token: token.token, sessionId, body }));
	const busy = async () => {
		const answer = answerOf(
			fetch(`${r.url}/api/v1/ext/sample/hung`, { headers: { cookie } }),
		);
		await entered.promise;
		return answer;
	};
	const state = async () => ({
		tasks: (await r.t.ctx.db.select().from(schema.tasks))
			.map((t) => t.title)
			.sort(),
		comments: (await r.t.ctx.db.select().from(schema.comments)).length,
	});
	return {
		...r,
		ext,
		task,
		token,
		sessionId,
		cookie,
		beaCookie,
		origin,
		mcp,
		answerOf,
		busy,
		state,
	};
}

/** A JSON body whose end is sent on `finish()`, in flight until then. */
function slowBody(value: unknown) {
	const text = new TextEncoder().encode(JSON.stringify(value));
	const gate = deferred();
	const body = new ReadableStream<Uint8Array>({
		async start(controller) {
			controller.enqueue(text.slice(0, 5));
			await gate.promise;
			controller.enqueue(text.slice(5));
			controller.close();
		},
	});
	return { body, finish: () => gate.resolve() };
}

/** Ana's token, as a held call keeps it. */
const asker = (w: {
	admin: { userId: string };
	token: { id: string };
	ws: { id: string };
}): Actor => ({
	kind: "user",
	userId: w.admin.userId,
	via: "mcp",
	token: {
		id: w.token.id,
		workspaceId: w.ws.id,
		scope: "write",
		projectIds: null,
		clientName: null,
	},
});

// `Classified` is the one `bootWork` brings.
const UNTOUCHED = { tasks: ["Classified", "T"], comments: 0 };
const beaNeverWrites =
	(bea: () => string): Policy =>
	({ actor, action }, next) =>
		action === "project.write" &&
		actor.kind === "user" &&
		actor.userId === bea()
			? Promise.resolve(false)
			: next();

describe("a new request during the drain", { timeout: 25_000 }, () => {
	it("a held tool is refused, and does not commit", async () => {
		let asked = 0;
		const w = await world({
			beforeTool: async (q: Parameters<BeforeTool>[0]) => {
				asked++;
				return holdAll(q);
			},
		});
		expect((await w.mcp(COMMENT)).text).toContain(HELD);
		const hung = w.busy();
		await sleep(150);
		const shutdown = startShutdown(w.t, w.server);
		await sleep(300);
		const during = await w.mcp(COMMENT);
		expect(await shutdown.finished()).toBe(true);
		expect(during.status).toBe(503);
		expect(JSON.parse(during.text)).toEqual(CLOSING);
		expect(asked).toBe(1);
		expect(await w.state()).toEqual(UNTOUCHED);
		expect((await hung).status).toBe(503);
	});

	it("with nothing hung and a slow dispose, it does not commit either", async () => {
		const w = await world({
			beforeTool: holdAll,
			dispose: () => sleep(1_000),
		});
		const shutdown = startShutdown(w.t, w.server);
		await sleep(300);
		const during = await w.mcp(COMMENT);
		expect(await shutdown.finished()).toBe(true);
		expect([503, 0]).toContain(during.status);
		expect(await w.state()).toEqual(UNTOUCHED);
	});

	it("a REST write that only the module's policy forbids is refused", async () => {
		let bea = "";
		const w = await world({ policy: beaNeverWrites(() => bea) });
		bea = w.bea.user.id;
		const write = () =>
			w.answerOf(
				fetch(`${w.url}/api/v1/tasks/${w.task.id}`, {
					method: "PATCH",
					headers: {
						cookie: w.beaCookie,
						origin: w.origin,
						"content-type": "application/json",
					},
					body: JSON.stringify({ title: "Changed" }),
				}),
			);
		expect((await write()).status).toBe(403);
		const hung = w.busy();
		await sleep(150);
		const shutdown = startShutdown(w.t, w.server);
		await sleep(300);
		const during = await write();
		expect(await shutdown.finished()).toBe(true);
		expect(during.status).toBe(503);
		expect(JSON.parse(during.text)).toEqual(CLOSING);
		expect(await w.state()).toEqual(UNTOUCHED);
		await hung;
	});

	it("every surface answers 503 at once: REST, extension, MCP, OAuth, documents, files", async () => {
		const w = await world();
		const web = w.t.extensions.published().extension?.web as string;
		w.t.intake.refuseNew();
		const bearer = { authorization: `Bearer ${w.token.token}` };
		const json = { "content-type": "application/json", origin: w.origin };
		const requests: Array<[string, RequestInit]> = [
			["/api/v1/health", {}],
			["/api/v1/instance", {}],
			[`/api/v1/tasks/${w.task.id}`, { headers: bearer }],
			["/api/v1/auth/login", { method: "POST", headers: json, body: "{}" }],
			["/api/v1/ext/sample/hello", { headers: { cookie: w.cookie } }],
			["/api/v1/realtime", {}],
			[web, { headers: { cookie: w.cookie } }],
			["/mcp", { method: "POST", headers: bearer, body: "{}" }],
			["/mcp", { method: "GET", headers: bearer }],
			["/mcp", { method: "DELETE", headers: bearer }],
			["/oauth/token", { method: "POST", body: "grant_type=refresh_token" }],
			["/oauth/register", { method: "POST", headers: json, body: "{}" }],
			["/oauth/authorize", {}],
			["/.well-known/ocicat.json", {}],
			["/.well-known/oauth-authorization-server", {}],
			["/theme.css", {}],
			["/", {}],
		];
		for (const [path, init] of requests) {
			const res = await w.answerOf(fetch(`${w.url}${path}`, init));
			expect([path, res.status]).toEqual([path, 503]);
			expect(JSON.parse(res.text)).toEqual(CLOSING);
			expect(res.headers.get("cache-control")).toBe("no-store");
			expect(res.headers.get("connection")).toBe("close");
		}
	});

	it("the health check stops saying healthy as shutdown begins", async () => {
		const w = await world();
		const hung = w.busy();
		await sleep(150);
		expect(await (await fetch(`${w.url}/api/v1/health`)).json()).toMatchObject({
			ok: true,
		});
		const shutdown = startShutdown(w.t, w.server);
		const health = await w.answerOf(fetch(`${w.url}/api/v1/health`));
		expect(await shutdown.finished()).toBe(true);
		expect(health.status).toBe(503);
		expect(health.text).not.toContain('"ok"');
		await hung;
	});

	it("without an extension too", async () => {
		const w = await world({}, { extension: false });
		w.t.intake.refuseNew();
		expect((await w.mcp(COMMENT)).status).toBe(503);
	});

	it("a WebSocket upgrade is refused 503", async () => {
		const r = await bootRealtime();
		r.t.intake.refuseNew();
		const status = await TestSocket.open(r.wsUrl, {
			cookie: r.cookieOf(r.ana),
			origin: r.origin,
		}).then(
			() => 0,
			(e: { status: number }) => e.status,
		);
		expect(status).toBe(503);
	});

	it("so is one that was being authenticated", async () => {
		const gate = deferred();
		const asked = deferred();
		const r = await bootRealtime({
			authenticate: async () => {
				asked.resolve();
				await gate.promise;
				return { userId: "u", sessionId: "s" };
			},
		});
		const status = TestSocket.open(r.wsUrl, {
			cookie: r.cookieOf(r.ana),
			origin: r.origin,
		}).then(
			() => 0,
			(e: { status: number }) => e.status,
		);
		await asked.promise;
		r.t.intake.refuseNew();
		gate.resolve();
		expect(await status).toBe(503);
	});
});

describe("what was in flight keeps the policy and the hook", {
	timeout: 25_000,
}, () => {
	it("a tool call that reaches the hook during the drain is held", async () => {
		const w = await world({ beforeTool: holdAll });
		const slow = slowBody(COMMENT);
		const answer = w.answerOf(
			fetch(w.mcpUrl, {
				method: "POST",
				headers: {
					authorization: `Bearer ${w.token.token}`,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					"mcp-session-id": w.sessionId,
				},
				body: slow.body,
				duplex: "half",
			} as RequestInit),
		);
		await sleep(150);
		const shutdown = startShutdown(w.t, w.server);
		await sleep(300);
		slow.finish();
		const res = await answer;
		expect(await shutdown.finished()).toBe(true);
		expect(res.text).toContain(HELD);
		expect(await w.state()).toEqual(UNTOUCHED);
	});

	it("a REST write that only the policy forbids is still forbidden", async () => {
		let bea = "";
		const w = await world({ policy: beaNeverWrites(() => bea) });
		bea = w.bea.user.id;
		const slow = slowBody({ title: "Changed" });
		const answer = w.answerOf(
			fetch(`${w.url}/api/v1/tasks/${w.task.id}`, {
				method: "PATCH",
				headers: {
					cookie: w.beaCookie,
					origin: w.origin,
					"content-type": "application/json",
				},
				body: slow.body,
				duplex: "half",
			} as RequestInit),
		);
		await sleep(150);
		const shutdown = startShutdown(w.t, w.server);
		await sleep(300);
		slow.finish();
		const res = await answer;
		expect(await shutdown.finished()).toBe(true);
		expect(res.status).toBe(403);
		expect(await w.state()).toEqual(UNTOUCHED);
	});

	it("also when no connection waits for it any more", async () => {
		let bea = "";
		const w = await world({ policy: beaNeverWrites(() => bea) });
		bea = w.bea.user.id;
		const slow = slowBody({ title: "Changed" });
		const answer = Promise.resolve(
			w.t.app.request(`/api/v1/tasks/${w.task.id}`, {
				method: "PATCH",
				headers: {
					cookie: w.beaCookie,
					origin: w.origin,
					"content-type": "application/json",
				},
				body: slow.body,
				duplex: "half",
			} as RequestInit),
		);
		await sleep(150);
		// Nothing for the server to wait for.
		const shutdown = startShutdown(w.t);
		await sleep(300);
		slow.finish();
		const res = await answer;
		expect(await shutdown.finished()).toBe(true);
		expect(res.status).toBe(403);
		expect(await w.state()).toEqual(UNTOUCHED);
	});

	it.each([false, true])(
		"a tool past its hook, cancelled=%s: the policy still decides",
		async (cancelled) => {
			const entered = deferred();
			const policy: Policy = ({ action }, next) =>
				action === "project.comment" ? Promise.resolve(false) : next();
			const w = await world({
				policy,
				beforeTool: async () => {
					entered.resolve();
					await sleep(700);
					return { proceed: true };
				},
			});
			const answer = w.mcp(COMMENT);
			await entered.promise;
			if (cancelled)
				await w.mcp({
					jsonrpc: "2.0",
					method: "notifications/cancelled",
					params: { requestId: COMMENT.id },
				});
			const shutdown = startShutdown(w.t, w.server);
			expect(await shutdown.finished()).toBe(true);
			expect(await within(answer, 1_000)).not.toBe("late");
			expect(await w.state()).toEqual(UNTOUCHED);
		},
	);

	it("a route in flight can still use host.mcp.run", async () => {
		const gate = deferred();
		const entered = deferred();
		let host: HostApi | null = null;
		let asker: Actor | null = null;
		const routes = new Hono<ExtEnv>().get("/approve", async (c) => {
			entered.resolve();
			await gate.promise;
			const reply = await (host as unknown as HostApi).mcp.run(
				"add_comment",
				{ issue: "OPN-1", body: "aprobado" },
				asker as unknown as Actor,
			);
			return c.json({ refused: reply.isError === true });
		});
		const w = await world({ routes });
		host = w.ext.probe.host as HostApi;
		asker = {
			kind: "user",
			userId: w.admin.userId,
			via: "mcp",
			token: {
				id: w.token.id,
				workspaceId: w.ws.id,
				scope: "write",
				projectIds: null,
				clientName: null,
			},
		};
		const answer = w.answerOf(
			fetch(`${w.url}/api/v1/ext/sample/approve`, {
				headers: { cookie: w.cookie },
			}),
		);
		await entered.promise;
		const shutdown = startShutdown(w.t, w.server);
		await sleep(200);
		gate.resolve();
		expect(JSON.parse((await answer).text)).toEqual({ refused: false });
		expect(await shutdown.finished()).toBe(true);
		expect((await w.state()).comments).toBe(1);
	});

	it("an answer still going out arrives whole", async () => {
		const size = 24 * 1024 * 1024;
		const w = await world({
			web: {
				entry: "main.js",
				asset: async () => ({
					body: new Uint8Array(size),
					type: "text/javascript",
				}),
			},
		});
		const web = w.t.extensions.published().extension?.web as string;
		let got = 0;
		const started = deferred();
		const ended = deferred();
		const request = get(`${w.url}${web}`, { headers: { cookie: w.cookie } });
		request.on("error", () => ended.resolve());
		request.on("response", (res) => {
			// A client that reads slowly: most of it waits in the server's socket.
			res.pause();
			started.resolve();
			setTimeout(() => res.resume(), 800);
			res.on("data", (chunk: Buffer) => {
				got += chunk.length;
			});
			res.on("error", () => ended.resolve());
			res.on("close", () => ended.resolve());
		});
		await started.promise;
		await sleep(100);
		const shutdown = startShutdown(w.t, w.server);
		expect(await within(ended.promise, 8_000)).not.toBe("late");
		expect(await shutdown.finished()).toBe(true);
		expect(got).toBe(size);
	});

	it("a pipelined request whose connection is gone holds nothing", async () => {
		const w = await world();
		const socket = connect(Number(new URL(w.url).port), "127.0.0.1");
		await new Promise((r) => socket.once("connect", r));
		socket.on("error", () => {});
		socket.write(
			`GET /api/v1/ext/sample/hung HTTP/1.1\r\nHost: x\r\nCookie: ${w.cookie}\r\n\r\n` +
				"GET /api/v1/health HTTP/1.1\r\nHost: x\r\n\r\n",
		);
		await sleep(300);
		socket.destroy();
		await sleep(100);
		const shutdown = startShutdown(w.t, w.server);
		expect(await shutdown.finished()).toBe(true);
	});

	it("16 pipelined requests on one connection add no listener past the limit", async () => {
		const w = await world({}, { extension: false });
		const warnings: string[] = [];
		const onWarning = (warning: Error) => warnings.push(warning.name);
		process.on("warning", onWarning);
		try {
			const socket = connect(Number(new URL(w.url).port), "127.0.0.1");
			await new Promise((r) => socket.once("connect", r));
			socket.on("error", () => {});
			let got = "";
			socket.setEncoding("utf8");
			socket.on("data", (chunk: string) => {
				got += chunk;
			});
			socket.write("GET /api/v1/health HTTP/1.1\r\nHost: x\r\n\r\n".repeat(16));
			const deadline = Date.now() + 5_000;
			while ((got.match(/HTTP\/1\.1 200/g) ?? []).length < 16) {
				if (Date.now() > deadline) throw new Error("not all 16 answered");
				await sleep(20);
			}
			socket.destroy();
			await sleep(50);
			expect(warnings).not.toContain("MaxListenersExceededWarning");
		} finally {
			process.off("warning", onWarning);
		}
	});

	it("a client that went away while its answer went out holds nothing", async () => {
		const w = await world();
		const cut = new AbortController();
		const stream = await w.raw({
			method: "GET",
			token: w.token.token,
			sessionId: w.sessionId,
		});
		expect(stream.status).toBe(200);
		await stream.body?.cancel();
		const open = fetch(`${w.url}/api/v1/health`, { signal: cut.signal }).catch(
			() => null,
		);
		cut.abort();
		await open;
		const shutdown = startShutdown(w.t, w.server);
		expect(await shutdown.finished(3_000)).toBe(true);
	});

	it("an open MCP stream ends with the shutdown", async () => {
		const w = await world();
		const stream = await w.raw({
			method: "GET",
			token: w.token.token,
			sessionId: w.sessionId,
		});
		expect(stream.status).toBe(200);
		const read = stream.text().catch(() => "");
		const shutdown = startShutdown(w.t, w.server);
		expect(await shutdown.finished(3_000)).toBe(true);
		expect(await within(read, 1_000)).not.toBe("late");
	});

	it("what a module's loop runs through host.mcp.run ends before the policy goes", async () => {
		const entered = deferred();
		const policy: Policy = async ({ action }, next) => {
			if (action === "project.comment") return false;
			if (action === "project.read") {
				entered.resolve();
				await sleep(300);
			}
			return next();
		};
		const w = await world({ policy });
		const host = w.ext.probe.host as HostApi;
		const run = host.mcp.run(
			"add_comment",
			{ issue: "OPN-1", body: "no" },
			{
				kind: "user",
				userId: w.admin.userId,
				via: "mcp",
				token: {
					id: w.token.id,
					workspaceId: w.ws.id,
					scope: "write",
					projectIds: null,
					clientName: null,
				},
			},
		);
		await entered.promise;
		const shutdown = startShutdown(w.t);
		expect((await run).isError).toBe(true);
		expect(await shutdown.finished()).toBe(true);
		expect(await w.state()).toEqual(UNTOUCHED);
	});

	it("a call of the module that never leaves gets the 5 s once, not twice", async () => {
		const w = await world();
		// Entered by the module's own work and never left: not a request, nor `mcp.run`.
		expect(w.t.extensions.enter()).not.toBeNull();
		const shutdown = startShutdown(w.t);
		expect(await shutdown.finished(7_500)).toBe(true);
		expect(w.ext.probe.calls).toContain("sample:dispose");
	});

	it("a host.mcp.run that never ends keeps the policy: shutdown never unplugs under it", async () => {
		const entered = deferred();
		let armed = false;
		const policy: Policy = ({ action }, next) => {
			if (!armed || action !== "project.read") return next();
			entered.resolve();
			return new Promise<never>(() => {});
		};
		const w = await world({ policy });
		armed = true;
		// A read: hung outside any transaction, so only the host waits for it.
		void (w.ext.probe.host as HostApi).mcp.run("list_projects", {}, asker(w));
		await entered.promise;
		const shutdown = startShutdown(w.t);
		expect(await shutdown.finished(7_500)).toBe(false);
		expect(w.t.extensions.status().state).toBe("active");
		expect(w.ext.probe.calls).not.toContain("sample:dispose");
	});

	it.each([
		["325 ms, started 4.8 s in", 4_800, 325],
		["a slow one, started 3 s in", 3_000, 3_000],
	])(
		"a host.mcp.run of %s still meets the policy",
		async (_what, startAt, takes) => {
			let slow = false;
			const policy: Policy = async ({ action }, next) => {
				if (action === "project.comment") return false;
				if (slow && action === "project.read") {
					slow = false;
					await sleep(takes);
				}
				return next();
			};
			const w = await world({ policy });
			const hung = w.busy();
			await sleep(150);
			const shutdown = startShutdown(w.t, w.server);
			await sleep(startAt);
			slow = true;
			const reply = await (w.ext.probe.host as HostApi).mcp.run(
				"add_comment",
				{ issue: "OPN-1", body: "no" },
				asker(w),
			);
			expect(reply.isError).toBe(true);
			expect(await shutdown.finished()).toBe(true);
			expect(await w.state()).toEqual(UNTOUCHED);
			await hung;
		},
	);

	it("a host.mcp.run that enters past the bound is refused", async () => {
		let armed = false;
		const w = await world({
			hooks: {
				afterCommit: [
					async () => {
						if (!armed) return;
						armed = false;
						// Holds the unplugging past the bound.
						await sleep(6_000);
					},
				],
			},
		});
		armed = true;
		await createTask(w.t.ctx, asker(w), { projectId: w.open.id, title: "U" });
		const hung = w.busy();
		await sleep(150);
		const shutdown = startShutdown(w.t, w.server);
		await sleep(5_200);
		expect(w.t.extensions.status().state).toBe("active");
		const reply = await (w.ext.probe.host as HostApi).mcp.run(
			"list_projects",
			{},
			asker(w),
		);
		expect(reply.isError).toBe(true);
		expect(reply.content[0]?.text).toContain("cerrando");
		expect(await shutdown.finished()).toBe(true);
		await hung;
	});

	it.each(["write", "run"] as const)(
		"an afterCommit listener in flight (%s) keeps the policy and mcp.run",
		async (what) => {
			let armed = false;
			const seen: string[] = [];
			let host: HostApi | null = null;
			const policy: Policy = ({ action }, next) =>
				action === "project.comment" ? Promise.resolve(false) : next();
			const w = await world({
				policy,
				hooks: {
					afterCommit: [
						async (e: {
							kind: string;
							actor: Actor;
							entries?: { taskId: string }[];
						}) => {
							if (!armed || e.kind !== "task") return;
							armed = false;
							seen.push("in");
							await sleep(700);
							if (what === "write") {
								const taskId = e.entries?.[0]?.taskId ?? "";
								const outcome = await createComment(w.t.ctx, e.actor, taskId, {
									body: "from the listener",
								}).then(
									() => "wrote",
									() => "refused",
								);
								seen.push(outcome);
								return;
							}
							await runTx(w.t.ctx, async () => {});
							const reply = await (host as unknown as HostApi).mcp.run(
								"list_projects",
								{},
								asker(w),
							);
							seen.push(reply.isError ? "run refused" : "run done");
						},
					],
				},
			});
			host = w.ext.probe.host as HostApi;
			armed = true;
			await createTask(w.t.ctx, asker(w), { projectId: w.open.id, title: "U" });
			await vi.waitFor(() => expect(seen).toEqual(["in"]));
			const shutdown = startShutdown(w.t, w.server);
			expect(await shutdown.finished()).toBe(true);
			expect(seen).toEqual(["in", what === "write" ? "refused" : "run done"]);
			expect((await w.state()).comments).toBe(0);
		},
	);

	it("the extension is unplugged last, and disposed before the database closes", async () => {
		const seen: string[] = [];
		const w = await world({
			dispose: async () => void seen.push("dispose"),
			stop: async () => void seen.push("stop"),
		});
		const stopped = vi.spyOn(w.t.mcp, "stop").mockImplementation(async () => {
			seen.push(`work:${w.t.extensions.status().state}`);
		});
		const shutdown = startShutdown(w.t);
		expect(await shutdown.finished()).toBe(true);
		stopped.mockRestore();
		expect([...seen, ...shutdown.order]).toEqual([
			"work:active",
			"stop",
			"dispose",
			"database",
		]);
	});
});
