import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
	type Actor,
	agentWebhooks,
	createAgent,
	createTask,
	listAgents,
	setAgentWebhook,
	updateTask,
	webhookDeliveries,
} from "@cactusdeck/pulso-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootWork } from "./testing/work";
import {
	createWebhookRunner,
	DELIVERY_EVERY_MS,
	guardSecretKey,
	signBody,
	type WebhookPost,
} from "./webhooks";

const MIN = 60_000;
const servers: Server[] = [];
afterEach(async () => {
	for (const s of servers.splice(0)) {
		s.closeAllConnections();
		await new Promise<void>((r) => s.close(() => r()));
	}
});

type Seen = { headers: IncomingHttpHeaders; body: string; url: string };

/** A local HTTP server that records what it receives and answers with `status()`. */
async function listen(
	status: (n: number) => number | "hang" = () => 204,
	location?: string,
) {
	const seen: Seen[] = [];
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c: Buffer) => chunks.push(c));
		req.on("end", () => {
			seen.push({
				headers: req.headers,
				body: Buffer.concat(chunks).toString("utf8"),
				url: req.url ?? "",
			});
			const code = status(seen.length);
			if (code === "hang") return;
			res.writeHead(code, location ? { location } : {});
			res.end();
		});
	});
	servers.push(server);
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const port = (server.address() as AddressInfo).port;
	return { seen, port, url: `http://127.0.0.1:${port}/hook` };
}

async function world(opts: { url?: string; allowPrivate?: boolean } = {}) {
	const w = await bootWork();
	const ctx = w.t.ctx;
	const actor: Actor = {
		kind: "user",
		userId: w.admin.userId,
		via: "web",
		sessionId: "sess",
	};
	const agent = await createAgent(ctx, actor, {
		workspaceId: w.ws.id,
		name: "Bot",
	});
	const hook = opts.url
		? await setAgentWebhook(ctx, actor, agent.id, {
				url: opts.url,
				allowPrivate: opts.allowPrivate ?? true,
			})
		: null;
	const secret = hook?.secret ?? "";
	const assign = async (title = "Chore") => {
		const task = await createTask(ctx, actor, {
			projectId: w.open.id,
			title,
		});
		await updateTask(ctx, actor, task.id, { addAssigneeIds: [agent.id] });
		return task;
	};
	const row = async () => (await ctx.db.select().from(agentWebhooks))[0];
	const deliveries = () => ctx.db.select().from(webhookDeliveries);
	const logs: string[] = [];
	const runner = createWebhookRunner({
		ctx,
		isSelf: () => false,
		log: (line) => logs.push(line),
	});
	return {
		...w,
		ctx,
		actor,
		agent,
		secret,
		assign,
		row,
		deliveries,
		runner,
		logs,
	};
}

describe("signBody", () => {
	it("is t=<seconds>,v1=<hex hmac-sha256 of the secret over seconds, a dot and the body>", () => {
		const body = '{"event":"task.assigned"}';
		const expected = createHmac("sha256", "s3cret")
			.update(`1767225600.${body}`)
			.digest("hex");
		expect(signBody("s3cret", 1767225600, body)).toBe(
			`t=1767225600,v1=${expected}`,
		);
	});
});

describe("delivery", () => {
	it("posts the stored body with a verifiable signature and a stable delivery id", async () => {
		const target = await listen();
		const w = await world({ url: target.url });
		const task = await w.assign();
		const [pending] = await w.deliveries();
		expect(await w.runner.tick()).toBe(1);
		expect(target.seen).toHaveLength(1);
		const got = target.seen[0] as Seen;
		expect(got.url).toBe("/hook");
		expect(got.body).toBe(pending?.body);
		expect(got.headers["content-type"]).toMatch(/^application\/json/);
		expect(got.headers["ocicat-delivery"]).toBe(pending?.id);
		const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(
			String(got.headers["ocicat-signature"]),
		);
		expect(m).not.toBeNull();
		expect(Number(m?.[1])).toBe(Math.floor(w.ctx.now() / 1000));
		const mac = createHmac("sha256", w.secret)
			.update(`${m?.[1]}.${got.body}`)
			.digest("hex");
		expect(m?.[2]).toBe(mac);
		// References only: no title, description or comments.
		const parsed = JSON.parse(got.body) as Record<string, unknown>;
		expect(parsed).toMatchObject({
			event: "task.assigned",
			taskId: task.id,
			workspaceId: w.ws.id,
		});
		expect(got.body).not.toContain("Chore");
		expect((await w.deliveries())[0]).toMatchObject({
			state: "done",
			attempt: 1,
		});
		expect(await w.row()).toMatchObject({ lastStatus: 204, failures: 0 });
		expect(await w.runner.tick()).toBe(0);
		expect(target.seen).toHaveLength(1);
	});

	it("delivery carries ocicat-signature and ocicat-delivery, and no other header of its own", async () => {
		const target = await listen();
		const w = await world({ url: target.url });
		await w.assign();
		const [pending] = await w.deliveries();
		expect(await w.runner.tick()).toBe(1);
		const got = target.seen[0] as Seen;
		expect(got.headers["ocicat-delivery"]).toBe(pending?.id);
		expect(
			/^t=\d+,v1=[0-9a-f]{64}$/.test(String(got.headers["ocicat-signature"])),
		).toBe(true);
		expect(
			Object.keys(got.headers)
				.filter((h) => h.startsWith("ocicat-"))
				.sort(),
		).toEqual(["ocicat-delivery", "ocicat-signature"]);
	});

	it("retries at 1 min, 5 min, 30 min and 2 h with the same delivery id, then gives up", async () => {
		const target = await listen(() => 500);
		const w = await world({ url: target.url });
		await w.assign();
		const waits = [1, 5, 30, 120].map((m) => m * MIN);
		await w.runner.tick();
		expect(target.seen).toHaveLength(1);
		for (const [i, wait] of waits.entries()) {
			w.ctx.advance(wait - 1);
			expect(await w.runner.tick()).toBe(0);
			expect(target.seen).toHaveLength(i + 1);
			w.ctx.advance(1);
			expect(await w.runner.tick()).toBe(1);
			expect(target.seen).toHaveLength(i + 2);
		}
		const ids = new Set(target.seen.map((s) => s.headers["ocicat-delivery"]));
		expect(ids.size).toBe(1);
		expect((await w.deliveries())[0]).toMatchObject({
			state: "failed",
			attempt: 5,
		});
		w.ctx.advance(24 * 60 * MIN);
		expect(await w.runner.tick()).toBe(0);
		expect(target.seen).toHaveLength(5);
		expect(await w.row()).toMatchObject({ lastStatus: 500, failures: 5 });
	});

	it("a retry that succeeds ends the sequence and clears the failures", async () => {
		const target = await listen((n) => (n < 3 ? 503 : 200));
		const w = await world({ url: target.url });
		await w.assign();
		await w.runner.tick();
		w.ctx.advance(MIN);
		await w.runner.tick();
		w.ctx.advance(5 * MIN);
		await w.runner.tick();
		expect(target.seen).toHaveLength(3);
		expect((await w.deliveries())[0]?.state).toBe("done");
		expect(await w.row()).toMatchObject({ failures: 0, lastStatus: 200 });
	});

	it("10 failures in a row pause the webhook and say so; nothing more is sent until it is started again", async () => {
		const target = await listen(() => 500);
		const w = await world({ url: target.url });
		for (let i = 0; i < 10; i++) {
			await w.assign(`T${i}`);
			await w.runner.tick();
		}
		expect(target.seen).toHaveLength(10);
		expect(await w.row()).toMatchObject({
			failures: 10,
			pausedReason: "failures",
		});
		expect(w.logs.join("\n")).toMatch(/paus/i);
		const listed = await listAgents(w.ctx, w.actor, w.ws.id);
		expect(listed[0]?.webhook?.paused).toBe("failures");
		w.ctx.advance(3 * 60 * MIN);
		expect(await w.runner.tick()).toBe(0);
		await w.assign("other");
		expect(await w.runner.tick()).toBe(0);
		expect(target.seen).toHaveLength(10);
		// Resuming sends what is waiting.
		await setAgentWebhook(w.ctx, w.actor, w.agent.id, {
			url: target.url,
			resume: true,
		});
		expect(await w.runner.tick()).toBeGreaterThan(0);
		expect(target.seen.length).toBeGreaterThan(10);
	});

	it("a request that does not answer within the timeout fails like any other", async () => {
		const target = await listen(() => "hang");
		const w = await world({ url: target.url });
		const quick = createWebhookRunner({
			ctx: w.ctx,
			isSelf: () => false,
			timeoutMs: 80,
		});
		await w.assign();
		await quick.tick();
		expect(await w.row()).toMatchObject({ lastStatus: 0, failures: 1 });
		expect((await w.deliveries())[0]).toMatchObject({
			state: "pending",
			attempt: 1,
		});
	});
});

describe("final wave M1: a slow resolver", () => {
	it("does not hold the pass: the delivery fails within the deadline and is retried later", async () => {
		const w = await world({
			url: "https://slow.example.com/hook",
			allowPrivate: false,
		});
		const runner = createWebhookRunner({
			ctx: w.ctx,
			isSelf: () => false,
			lookup: () => new Promise<string[]>(() => {}),
			timeoutMs: 80,
		});
		await w.assign();
		const started = Date.now();
		expect(await runner.tick()).toBe(1);
		expect(Date.now() - started).toBeLessThan(2_000);
		expect(await w.row()).toMatchObject({ lastStatus: 0, failures: 1 });
		expect((await w.deliveries())[0]).toMatchObject({
			state: "pending",
			attempt: 1,
		});
	});
});

describe("redirects and addresses", () => {
	it("a redirect is not followed: the second server is never called and the delivery counts as failed", async () => {
		const second = await listen();
		const first = await listen(() => 302, second.url);
		const w = await world({ url: first.url });
		await w.assign();
		await w.runner.tick();
		expect(first.seen).toHaveLength(1);
		expect(second.seen).toHaveLength(0);
		expect(await w.row()).toMatchObject({ lastStatus: 302, failures: 1 });
		expect((await w.deliveries())[0]?.state).toBe("pending");
	});

	it("loopback is refused without the local-network mark and used with it", async () => {
		const target = await listen();
		const w = await world({ url: target.url, allowPrivate: false });
		await w.assign();
		await w.runner.tick();
		expect(target.seen).toHaveLength(0);
		expect(await w.row()).toMatchObject({ lastStatus: 0, failures: 1 });
		await setAgentWebhook(w.ctx, w.actor, w.agent.id, {
			url: target.url,
			allowPrivate: true,
		});
		w.ctx.advance(MIN);
		await w.runner.tick();
		expect(target.seen).toHaveLength(1);
	});

	it("the cloud metadata address is never contacted, with or without the mark", async () => {
		const w = await world({
			url: "http://169.254.169.254/latest/meta-data",
			allowPrivate: true,
		});
		const post = vi.fn<WebhookPost>(async () => ({ status: 200 }));
		const guarded = createWebhookRunner({
			ctx: w.ctx,
			post,
			isSelf: () => false,
		});
		await w.assign();
		await guarded.tick();
		expect(post).not.toHaveBeenCalled();
		expect(await w.row()).toMatchObject({ lastStatus: 0, failures: 1 });
	});

	it("connects to the address that was checked, not to a second lookup (rebinding)", async () => {
		const target = await listen();
		const w = await world({
			url: `http://rebind.test:${target.port}/hook`,
			allowPrivate: true,
		});
		// First answer is the checked one; any later lookup would give a metadata address.
		let calls = 0;
		const rebinding = createWebhookRunner({
			ctx: w.ctx,
			isSelf: () => false,
			lookup: async () => (++calls === 1 ? ["127.0.0.1"] : ["169.254.169.254"]),
		});
		await w.assign();
		await rebinding.tick();
		expect(target.seen).toHaveLength(1);
		expect(target.seen[0]?.headers.host).toBe(`rebind.test:${target.port}`);
		expect(calls).toBe(1);
	});
});

describe("secrets", () => {
	it("a secret the key cannot read pauses the webhook, sends nothing and asks to rotate; rotating restarts it", async () => {
		const target = await listen();
		const w = await world({ url: target.url });
		await w.ctx.db.update(agentWebhooks).set({ secretEnc: "garbage" });
		await w.assign();
		await w.runner.tick();
		expect(target.seen).toHaveLength(0);
		expect(await w.row()).toMatchObject({ pausedReason: "secret" });
		expect((await w.deliveries())[0]).toMatchObject({
			state: "pending",
			attempt: 0,
		});
		expect(w.logs.join("\n")).toMatch(/secret/i);
		const rotated = await setAgentWebhook(w.ctx, w.actor, w.agent.id, {
			url: target.url,
			rotateSecret: true,
		});
		await w.runner.tick();
		expect(target.seen).toHaveLength(1);
		const got = target.seen[0] as Seen;
		const t = /t=(\d+)/.exec(String(got.headers["ocicat-signature"]))?.[1];
		expect(String(got.headers["ocicat-signature"])).toContain(
			createHmac("sha256", rotated.secret ?? "")
				.update(`${t}.${got.body}`)
				.digest("hex"),
		);
	});

	it("an unreadable secret logs one line per webhook, however many deliveries were due", async () => {
		const target = await listen();
		const w = await world({ url: target.url });
		await w.ctx.db.update(agentWebhooks).set({ secretEnc: "garbage" });
		await w.assign("One");
		await w.assign("Two");
		await w.assign("Three");
		expect(await w.runner.tick()).toBe(3);
		await w.runner.tick();
		expect(target.seen).toHaveLength(0);
		expect(w.logs.filter((l) => /secret/i.test(l))).toHaveLength(1);
	});

	it("the secret never shows up in logs or in what agents are listed", async () => {
		const target = await listen(() => 500);
		const w = await world({ url: target.url });
		const spies = [
			vi.spyOn(console, "log"),
			vi.spyOn(console, "warn"),
			vi.spyOn(console, "error"),
		];
		await w.assign();
		await w.runner.tick();
		const out = JSON.stringify([
			w.logs,
			w.ctx.warnings,
			spies.map((s) => s.mock.calls),
			await listAgents(w.ctx, w.actor, w.ws.id),
		]);
		expect(w.secret.length).toBeGreaterThan(20);
		expect(out).not.toContain(w.secret);
		expect(out).not.toContain("secretEnc");
		for (const s of spies) s.mockRestore();
	});
});

describe("the timer", () => {
	it("ticks on its own every 15 to 30 seconds, never overlaps and stops cleanly", async () => {
		vi.useFakeTimers();
		try {
			const w = await world();
			const gate: { release: () => void } = { release: () => {} };
			let running = 0;
			let peak = 0;
			const post = vi.fn<WebhookPost>(async () => {
				running++;
				peak = Math.max(peak, running);
				await new Promise<void>((r) => {
					gate.release = r;
				});
				running--;
				return { status: 200 };
			});
			const runner = createWebhookRunner({
				ctx: w.ctx,
				post,
				isSelf: () => false,
				lookup: async () => ["8.8.8.8"],
			});
			expect(DELIVERY_EVERY_MS).toBeGreaterThanOrEqual(15_000);
			expect(DELIVERY_EVERY_MS).toBeLessThanOrEqual(30_000);
			await setAgentWebhook(w.ctx, w.actor, w.agent.id, {
				url: "https://hook.example.com/a",
			});
			await w.assign();
			runner.start();
			await vi.advanceTimersByTimeAsync(DELIVERY_EVERY_MS - 1);
			expect(post).toHaveBeenCalledTimes(0);
			await vi.advanceTimersByTimeAsync(1);
			// The tick reads the database first: on a real PostgreSQL that is I/O
			// the fake clock does not wait for.
			await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
			// A slow delivery in flight: the next tick finds it running and skips.
			await w.assign("two");
			await vi.advanceTimersByTimeAsync(DELIVERY_EVERY_MS * 2);
			expect(peak).toBe(1);
			gate.release();
			await vi.advanceTimersByTimeAsync(DELIVERY_EVERY_MS);
			gate.release();
			const stopping = runner.stop();
			gate.release();
			await stopping;
			const calls = post.mock.calls.length;
			await vi.advanceTimersByTimeAsync(DELIVERY_EVERY_MS * 5);
			expect(post.mock.calls.length).toBe(calls);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("guardSecretKey", () => {
	it("a key file that did not exist while webhooks do pauses them all and tells the admin; an existing key touches nothing", async () => {
		const w = await world({ url: "https://hook.example.com/a" });
		const lines: string[] = [];
		expect(await guardSecretKey(w.ctx, true, (l) => lines.push(l))).toBe(0);
		expect(await w.row()).toMatchObject({ pausedReason: null });
		expect(lines).toEqual([]);
		expect(await guardSecretKey(w.ctx, false, (l) => lines.push(l))).toBe(1);
		expect(await w.row()).toMatchObject({ pausedReason: "secret" });
		expect(lines.join("\n")).toMatch(/secret\.key/);
		expect(lines.join("\n")).toMatch(/rotate/i);
		// GitHub integrations are not paused (nothing is sent to them) but cannot verify either.
		expect(lines.join("\n")).toMatch(
			/GitHub integrations.*rotate their secret/,
		);
	});

	it("a new installation (no webhooks yet) says nothing", async () => {
		const w = await world();
		const lines: string[] = [];
		expect(await guardSecretKey(w.ctx, false, (l) => lines.push(l))).toBe(0);
		expect(lines).toEqual([]);
	});
});
