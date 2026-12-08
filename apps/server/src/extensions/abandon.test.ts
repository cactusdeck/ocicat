import { createTask, schema } from "@cactusdeck/pulso-core";
import { z } from "@cactusdeck/pulso-shared";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shutdownInOrder } from "../shutdown";
import { mintToken } from "../testing/bearer";
import { createClient, TEST_SESSION_COOKIE } from "../testing/client";
import { ask, bootMcp } from "../testing/mcp";
import { sampleExtension } from "./testing/sampleExtension";
import type { BeforeTool, ExtEnv, ExtensionTool } from "./types";

// A module's call that never answers, raced against the host giving up on it.

afterEach(() => {
	vi.restoreAllMocks();
});

const never = () => new Promise<never>(() => {});

function deferred() {
	let resolve: () => void = () => {};
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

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

/** One module call of each kind that never ends, and how many were entered. */
function hanging() {
	const entered: string[] = [];
	const hang = (what: string) => {
		entered.push(what);
		return never();
	};
	const routes = new Hono<ExtEnv>()
		.get("/hung", () => hang("route"))
		.post("/upload", async (c) => {
			entered.push("upload");
			await c.req.arrayBuffer();
			return c.body(null, 204);
		});
	const tools: ExtensionTool[] = [
		{
			name: "hung",
			description: "Never ends.",
			input: z.object({}),
			write: false,
			run: () => hang("tool"),
		},
		{
			name: "unparsed",
			description: "Its schema never ends.",
			input: z.object({}).refine(() => hang("schema")),
			write: false,
			run: async () => ({ content: [] }),
		},
	];
	const beforeTool: BeforeTool = ({ name }) =>
		name === "bulk_update"
			? hang("beforeTool")
			: Promise.resolve({ proceed: true });
	const extension = sampleExtension({
		parts: {
			routes,
			bearerRules: [["GET", "/hung"]],
			web: { entry: "main.js", asset: () => hang("asset") },
			tools,
			beforeTool,
		},
	});
	return { entered, extension };
}

describe("an abandoned call", { timeout: 30_000 }, () => {
	it("a clean shutdown with one of each kind hung", async () => {
		const { entered, extension } = hanging();
		const r = await bootMcp({}, { extension });
		for (const title of ["A", "B", "C"])
			await createTask(r.t.ctx, r.admin, { projectId: r.open.id, title });
		const before = await r.t.ctx.db.select().from(schema.tasks);
		const token = await mintToken(r.ana, r.ws.id);
		const mcp = await r.connect(token.token);
		// What the client says of a stream cut by the shutdown is not the point.
		mcp.onerror = () => {};
		const cookie = `${TEST_SESSION_COOKIE}=${r.ana.cookies.get(TEST_SESSION_COOKIE)}`;
		const web = r.t.extensions.published().extension?.web as string;

		const http = [
			fetch(`${r.url}/api/v1/ext/sample/hung`, { headers: { cookie } }),
			fetch(`${r.url}${web}`, { headers: { cookie } }),
			fetch(`${r.url}/api/v1/ext/sample/upload`, {
				method: "POST",
				headers: { cookie, origin: r.t.config.publicUrl },
				// An upload that never ends.
				body: new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode("a"));
					},
				}),
				duplex: "half",
			} as RequestInit),
		].map((req) =>
			req.then(
				async (res) => ({ status: res.status, text: await res.text() }),
				() => ({ status: 0, text: "" }),
			),
		);
		const tools = [
			ask(mcp, "sample_hung"),
			ask(mcp, "sample_unparsed"),
			ask(mcp, "bulk_update", {
				issues: ["OPN-1", "OPN-2", "OPN-3"],
				changes: { priority: "high" },
			}),
		];
		await vi.waitFor(() => expect(entered).toHaveLength(6), { timeout: 5_000 });

		const order: string[] = [];
		const { server } = r;
		const started = Date.now();
		const done = shutdownInOrder({
			ctx: r.t.ctx,
			intake: r.t.intake,
			extensions: r.t.extensions,
			stopWork: () => r.t.mcp.stop(),
			closeServer: () =>
				new Promise<void>((resolve) => {
					server.close(() => resolve());
					if ("closeIdleConnections" in server) server.closeIdleConnections();
				}),
			closeDatabase: async () => void order.push("database"),
		});
		const finished = await within(done, 9_000);
		const took = Date.now() - started;
		if (finished === "late" && "closeAllConnections" in server) {
			server.closeAllConnections();
			await done;
		}
		expect(finished).not.toBe("late");
		expect(took).toBeGreaterThanOrEqual(4_900);
		expect(order).toEqual(["database"]);
		expect(extension.probe.calls).toContain("sample:dispose");

		const [route, asset, upload] = await Promise.all(http);
		expect(route?.status).toBe(503);
		expect(JSON.parse(route?.text ?? "{}").error.code).toBe("unavailable");
		expect(asset?.status).toBe(503);
		// The sender of a cut upload may see its socket close instead.
		expect([503, 0]).toContain(upload?.status);
		const answers = await within(Promise.all(tools), 2_000);
		expect(answers).not.toBe("late");
		for (const answer of answers as Awaited<(typeof tools)[number]>[]) {
			expect(answer.isError).toBe(true);
			expect(answer.text).toContain("se desactivó");
		}
		expect(await r.t.ctx.db.select().from(schema.tasks)).toEqual(before);
	});

	it("a 503 of the API: the standard body, no cache, and the token's answer too", async () => {
		const { entered, extension } = hanging();
		const r = await bootMcp({}, { extension });
		const web = r.t.extensions.published().extension?.web as string;
		const token = await mintToken(r.ana, r.ws.id);
		const script = createClient(r.t.app, r.t.config.publicUrl, {
			origin: null,
			lang: "es",
		});
		const answers = [
			r.ana.get("/api/v1/ext/sample/hung"),
			r.ana.get(web),
			script.get("/api/v1/ext/sample/hung", {
				authorization: `Bearer ${token.token}`,
			}),
		];
		await vi.waitFor(() => expect(entered).toHaveLength(3));
		await r.t.extensions.deactivate();
		const all = await within(Promise.all(answers), 2_000);
		expect(all).not.toBe("late");
		for (const res of all as Awaited<(typeof answers)[number]>[]) {
			expect(res.status).toBe(503);
			expect(res.body).toEqual({
				error: {
					code: "unavailable",
					message: "La extensión se desactivó antes de responder",
				},
			});
			expect(res.res.headers.get("cache-control")).toBe("no-store");
		}
	});

	it("is let go: what the hook lets through later never runs", async () => {
		const entered = deferred();
		const gate = deferred();
		const beforeTool: BeforeTool = async () => {
			entered.resolve();
			await gate.promise;
			return { proceed: true };
		};
		const r = await bootMcp(
			{},
			{ extension: sampleExtension({ parts: { beforeTool } }) },
		);
		await createTask(r.t.ctx, r.admin, { projectId: r.open.id, title: "T" });
		const token = await mintToken(r.ana, r.ws.id);
		const client = await r.connect(token.token);
		const answer = ask(client, "add_comment", { issue: "OPN-1", body: "x" });
		await entered.promise;
		await r.t.extensions.deactivate();
		gate.resolve();
		const res = await within(answer, 2_000);
		expect(res).toMatchObject({ isError: true });
		await new Promise((r) => setTimeout(r, 100));
		expect(await r.t.ctx.db.select().from(schema.comments)).toEqual([]);
	});

	it("a call that ends inside the 5 s answers normally, also at shutdown", async () => {
		const entered = deferred();
		const tools: ExtensionTool[] = [
			{
				name: "slow",
				description: "Takes a moment.",
				input: z.object({}),
				write: false,
				run: async () => {
					entered.resolve();
					await new Promise((r) => setTimeout(r, 200));
					return { content: [{ type: "text", text: "a tiempo" }] };
				},
			},
		];
		const r = await bootMcp(
			{},
			{ extension: sampleExtension({ parts: { tools } }) },
		);
		const token = await mintToken(r.ana, r.ws.id);
		const client = await r.connect(token.token);
		client.onerror = () => {};
		const answer = ask(client, "sample_slow");
		await entered.promise;
		await r.t.extensions.deactivate();
		await r.t.mcp.stop();
		expect(await within(answer, 2_000)).toEqual({
			isError: false,
			text: "a tiempo",
		});
	});
});
