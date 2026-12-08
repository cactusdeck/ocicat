import { createTask, schema } from "@cactusdeck/pulso-core";
import { z } from "@cactusdeck/pulso-shared";
import { describe, expect, it, vi } from "vitest";
import { sampleExtension } from "../extensions/testing/sampleExtension";
import type { BeforeTool, ExtensionTool } from "../extensions/types";
import { mintToken } from "../testing/bearer";
import { bootMcp, INITIALIZE } from "../testing/mcp";
import { deferred, sleep, startShutdown, within } from "../testing/shutdown";
import { SESSION_IDLE_MS } from "./sessions";

// Every HTTP answer of /mcp settles: the SDK sends none for a cancelled
// request, nor for one whose session closed.

const never = () => new Promise<never>(() => {});
const rpc = (method: string, params: unknown, id?: string | number) => ({
	jsonrpc: "2.0",
	...(id === undefined ? {} : { id }),
	method,
	params,
});
const cancel = (requestId: string | number) =>
	rpc("notifications/cancelled", { requestId, reason: "timeout" });
const BULK = {
	name: "bulk_update",
	arguments: { issues: ["OPN-1"], changes: { priority: "high" } },
};
const HUNG_CALL = {
	tool: { name: "sample_hung", arguments: {} },
	beforeTool: BULK,
};

/** A session whose calls can hang in a module's tool or in its `beforeTool`. */
async function world() {
	let entered = 0;
	const tools: ExtensionTool[] = [
		{
			name: "hung",
			description: "Never ends.",
			input: z.object({}),
			write: false,
			run: () => {
				entered++;
				return never();
			},
		},
	];
	const beforeTool: BeforeTool = async ({ name }) => {
		if (name !== "bulk_update") return { proceed: true };
		entered++;
		return never();
	};
	const ext = sampleExtension({ parts: { tools, beforeTool } });
	const r = await bootMcp({}, { extension: ext });
	await createTask(r.t.ctx, r.admin, { projectId: r.open.id, title: "T" });
	const token = await mintToken(r.ana, r.ws.id);
	const init = await r.raw({ token: token.token, body: INITIALIZE });
	const sessionId = init.headers.get("mcp-session-id") ?? "";
	await init.text();
	/** A request of that session, read to its end. */
	const post = (body: unknown, method = "POST") =>
		r
			.raw({
				method,
				token: token.token,
				sessionId,
				...(method === "POST" ? { body } : {}),
			})
			.then(async (res) => ({ status: res.status, text: await res.text() }));
	const revoke = async () => {
		expect((await r.ana.delete(`/tokens/${token.id}`)).status).toBeLessThan(
			300,
		);
	};
	const untilEntered = (n = 1) =>
		vi.waitFor(() => expect(entered).toBe(n), { timeout: 3_000 });
	return { ...r, ext, token, post, revoke, untilEntered };
}
type World = Awaited<ReturnType<typeof world>>;

describe.each(["tool", "beforeTool"] as const)(
	"a hung %s",
	{
		timeout: 25_000,
	},
	(kind) => {
		const variants: Array<[string, (w: World) => Promise<unknown>]> = [
			["raw notifications/cancelled", (w) => w.post(cancel(7))],
			["the session deleted", (w) => w.post(undefined, "DELETE")],
			[
				"the token revoked, then the sweep",
				async (w) => {
					await w.revoke();
					await w.t.mcp.sweep();
				},
			],
		];
		it.each(variants)(
			"%s: answered then, and shutdown still closes",
			async (_what, happen) => {
				const w = await world();
				const before = await w.t.ctx.db.select().from(schema.tasks);
				const answer = w.post(rpc("tools/call", HUNG_CALL[kind], 7));
				await w.untilEntered();
				await happen(w);
				const settled = await within(answer, 1_500);
				const shutdown = startShutdown(w.t, w.server);
				expect(await shutdown.finished()).toBe(true);
				expect(settled).not.toBe("late");
				const { status, text } = settled as Awaited<typeof answer>;
				expect([200, 404]).toContain(status);
				expect(JSON.parse(text).error.message).toBeTruthy();
				expect(shutdown.order).toEqual(["database"]);
				expect(w.ext.probe.calls).toContain("sample:dispose");
				expect(await w.t.ctx.db.select().from(schema.tasks)).toEqual(before);
			},
		);

		it("the SDK client timed out: shutdown still closes", async () => {
			const w = await world();
			const client = await w.connect(w.token.token);
			client.onerror = () => {};
			const { name, arguments: args } = HUNG_CALL[kind];
			const gaveUp = await client
				.callTool({ name, arguments: args }, undefined, { timeout: 500 })
				.then(
					() => false,
					() => true,
				);
			expect(gaveUp).toBe(true);
			await w.untilEntered();
			await sleep(100); // its `notifications/cancelled` arrives
			const shutdown = startShutdown(w.t, w.server);
			expect(await shutdown.finished()).toBe(true);
			expect(shutdown.order).toEqual(["database"]);
			expect(w.ext.probe.calls).toContain("sample:dispose");
		});

		it("revoked, then a plain deactivation: the caller was let go", async () => {
			const w = await world();
			const answer = w.post(rpc("tools/call", HUNG_CALL[kind], 7));
			await w.untilEntered();
			await w.revoke();
			await w.t.mcp.sweep();
			await w.t.extensions.deactivate();
			expect(await within(answer, 1_000)).not.toBe("late");
		});
	},
);

describe("an MCP answer always settles", { timeout: 25_000 }, () => {
	it("cancelling one of a batch keeps the other's answer", async () => {
		const w = await world();
		const answer = w.post([
			rpc("tools/call", HUNG_CALL.tool, "slow"),
			rpc("tools/call", { name: "list_projects", arguments: {} }, "fast"),
		]);
		await w.untilEntered();
		await sleep(200);
		await w.post(cancel("slow"));
		const settled = await within(answer, 1_500);
		expect(settled).not.toBe("late");
		const all = JSON.parse((settled as Awaited<typeof answer>).text) as {
			id: string;
			result?: { content: unknown };
			error?: { message: string };
		}[];
		expect(all.find((m) => m.id === "slow")?.error?.message).toMatch(
			/cancelled/,
		);
		expect(JSON.stringify(all.find((m) => m.id === "fast")?.result)).toContain(
			"OPN",
		);
	});

	it("cancelling a call that already answered, while its batch waits, keeps its answer", async () => {
		const w = await world();
		const answer = w.post([
			rpc(
				"tools/call",
				{ name: "add_comment", arguments: { issue: "OPN-1", body: "yes" } },
				"done",
			),
			rpc("tools/call", HUNG_CALL.tool, "slow"),
		]);
		await w.untilEntered();
		await vi.waitFor(async () =>
			expect(await w.t.ctx.db.select().from(schema.comments)).toHaveLength(1),
		);
		await sleep(100);
		await w.post(cancel("done"));
		await w.post(cancel("slow"));
		const settled = await within(answer, 1_500);
		expect(settled).not.toBe("late");
		const all = JSON.parse((settled as Awaited<typeof answer>).text) as {
			id: string;
			result?: { isError?: boolean };
			error?: unknown;
		}[];
		const done = all.find((m) => m.id === "done");
		expect(done?.error).toBeUndefined();
		expect(done?.result?.isError).not.toBe(true);
		expect(all.find((m) => m.id === "slow")?.error).toBeDefined();
	});

	it("a cancellation before its request, in one batch, still answers", async () => {
		const w = await world();
		const answer = w.post([cancel(7), rpc("tools/call", HUNG_CALL.tool, 7)]);
		expect(await within(answer, 1_500)).not.toBe("late");
	});

	it("a cancellation in the same batch as its request", async () => {
		const w = await world();
		const answer = w.post([rpc("tools/call", HUNG_CALL.tool, 7), cancel(7)]);
		expect(await within(answer, 1_500)).not.toBe("late");
	});

	it("one cancelled before it started never runs", async () => {
		const w = await world();
		const { name, args } = {
			name: "add_comment",
			args: { issue: "OPN-1", body: "no" },
		};
		await w.post([rpc("tools/call", { name, arguments: args }, 7), cancel(7)]);
		await w.t.intake.idle();
		expect(await w.t.ctx.db.select().from(schema.comments)).toEqual([]);
	});

	it("a slow tool of Community, cancelled, without any extension: answered at once, and shutdown waits for it", async () => {
		const r = await bootMcp();
		await createTask(r.t.ctx, r.admin, { projectId: r.open.id, title: "T" });
		const token = await mintToken(r.ana, r.ws.id);
		const init = await r.raw({ token: token.token, body: INITIALIZE });
		const sessionId = init.headers.get("mcp-session-id") ?? "";
		await init.text();
		const entered = deferred();
		let ended = false;
		// A read, slow outside any transaction: one would hold PGlite's only
		// connection, and with it the cancellation's own request.
		r.t.ctx.policies = [
			async ({ action }, next) => {
				if (action === "project.read" && !ended) {
					entered.resolve();
					await sleep(800);
					ended = true;
				}
				return next();
			},
		];
		const send = (body: unknown) =>
			r.raw({ token: token.token, sessionId, body }).then((res) => res.text());
		const answer = send(
			rpc("tools/call", { name: "list_projects", arguments: {} }, 7),
		);
		await entered.promise;
		await send(cancel(7));
		expect(await within(answer, 400)).toContain("cancelled");
		const shutdown = startShutdown(r.t, r.server);
		expect(await shutdown.finished(3_000)).toBe(true);
		expect(ended).toBe(true);
	});

	it("id 0 is an id like any other", async () => {
		const w = await world();
		const answer = w.post(rpc("tools/call", HUNG_CALL.tool, 0));
		await w.untilEntered();
		await w.post(cancel(0));
		expect(await within(answer, 1_500)).not.toBe("late");
	});

	it("two requests with the same id both end with the session", async () => {
		const w = await world();
		const first = w.post(rpc("tools/call", HUNG_CALL.tool, 7));
		await w.untilEntered();
		const second = w.post(rpc("tools/call", HUNG_CALL.tool, 7));
		await w.untilEntered(2);
		await w.post(undefined, "DELETE");
		expect(await within(Promise.all([first, second]), 1_500)).not.toBe("late");
	});

	it("an idle session that closes answers what was waiting", async () => {
		const w = await world();
		const answer = w.post(rpc("tools/call", HUNG_CALL.tool, 7));
		await w.untilEntered();
		w.t.ctx.advance(SESSION_IDLE_MS + 1);
		await w.t.mcp.sweep();
		const settled = await within(answer, 1_500);
		expect(settled).toMatchObject({ status: 404 });
	});

	it("a revoked token's next request closes and answers it", async () => {
		const w = await world();
		const answer = w.post(rpc("tools/call", HUNG_CALL.tool, 7));
		await w.untilEntered();
		await w.revoke();
		expect((await w.post(rpc("ping", {}, 8))).status).toBe(401);
		expect(await within(answer, 1_500)).not.toBe("late");
	});

	it("mcp.stop() answers 503 to a hung call and to a body that never ends", async () => {
		const w = await world();
		const hung = w.post(rpc("tools/call", HUNG_CALL.tool, 7));
		await w.untilEntered();
		const closing = deferred();
		const slow = fetch(w.mcpUrl, {
			method: "POST",
			headers: {
				authorization: `Bearer ${w.token.token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode("{"));
					void closing.promise.then(() => {
						try {
							controller.close();
						} catch {
							// The server already answered and let go of it.
						}
					});
				},
			}),
			duplex: "half",
		} as RequestInit).then(
			(res) => res.status,
			() => 0,
		);
		await sleep(100);
		expect(await within(w.t.mcp.stop(), 7_000)).not.toBe("late");
		const settled = await within(hung, 1_000);
		expect(settled).toMatchObject({ status: 503 });
		expect(JSON.parse((settled as Awaited<typeof hung>).text).error.code).toBe(
			"unavailable",
		);
		// A cut upload's sender may see its socket close instead.
		expect([503, 0]).toContain(await within(slow, 2_000));
		closing.resolve();
	});
});
