import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
	type Actor,
	createTask,
	createWebhook,
	pingWebhook,
	updateTask,
	updateWebhook,
	webhookEventDeliveries,
	webhooks,
} from "@cactusdeck/pulso-core";
import { afterEach, describe, expect, it } from "vitest";
import { bootWork } from "./testing/work";
import { createWebhookRunner, guardSecretKey } from "./webhooks";

const servers: Server[] = [];
afterEach(async () => {
	for (const s of servers.splice(0)) {
		s.closeAllConnections();
		await new Promise<void>((r) => s.close(() => r()));
	}
});

type Seen = { headers: IncomingHttpHeaders; body: string };

async function listen(status: (n: number) => number | "hang" = () => 204) {
	const seen: Seen[] = [];
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c: Buffer) => chunks.push(c));
		req.on("end", () => {
			seen.push({
				headers: req.headers,
				body: Buffer.concat(chunks).toString("utf8"),
			});
			const code = status(seen.length);
			if (code === "hang") return;
			res.writeHead(code);
			res.end();
		});
	});
	servers.push(server);
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const port = (server.address() as AddressInfo).port;
	return { seen, url: `http://127.0.0.1:${port}/hook` };
}

function verifies(secret: string, header: unknown, body: string): boolean {
	const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(header));
	if (!m) return false;
	const mac = createHmac("sha256", secret)
		.update(`${m[1]}.${body}`)
		.digest("hex");
	return mac === m[2];
}

async function world(url: string) {
	const w = await bootWork();
	const ctx = w.t.ctx;
	const actor: Actor = {
		kind: "user",
		userId: w.admin.userId,
		via: "web",
		sessionId: "sess",
	};
	const made = await createWebhook(ctx, actor, w.ws.id, {
		url,
		events: ["task.created", "task.updated"],
		allowPrivate: true,
	});
	const logs: string[] = [];
	const runner = createWebhookRunner({
		ctx,
		isSelf: () => false,
		log: (line) => logs.push(line),
	});
	const task = (title = "Tarea") =>
		createTask(ctx, actor, { projectId: w.open.id, title });
	const rows = () => ctx.db.select().from(webhookEventDeliveries);
	const hook = async () => (await ctx.db.select().from(webhooks))[0];
	return { ...w, ctx, actor, made, runner, logs, task, rows, hook };
}

describe("workspace webhooks: sending", () => {
	it("posts a signed body built at send time with pulso-event and pulso-delivery", async () => {
		const target = await listen();
		const w = await world(target.url);
		const t = await w.task("Visible");
		expect(await w.runner.tick()).toBe(1);
		expect(target.seen).toHaveLength(1);
		const got = target.seen[0] as Seen;
		const [row] = await w.rows();
		expect(got.headers["content-type"]).toMatch(/^application\/json/);
		expect(got.headers["pulso-event"]).toBe("task.created");
		expect(got.headers["pulso-delivery"]).toBe(row?.id);
		expect(
			verifies(w.made.secret, got.headers["pulso-signature"], got.body),
		).toBe(true);
		const body = JSON.parse(got.body) as Record<string, unknown>;
		expect(body).toMatchObject({
			id: row?.eventId,
			event: "task.created",
			workspaceId: w.ws.id,
			projectId: w.open.id,
			task: { id: t.id, ref: "OPN-1", title: "Visible" },
		});
		expect(row).toMatchObject({ state: "done", attempt: 1, status: 204 });
		expect(row?.durationMs).toEqual(expect.any(Number));
		expect(await w.hook()).toMatchObject({ lastStatus: 204, failures: 0 });
	});

	it("a delivery whose creator can no longer read the task is skipped, never posted", async () => {
		const target = await listen();
		const w = await world(target.url);
		await w.task();
		await w.ctx.db.update(webhooks).set({ createdBy: null });
		await w.runner.tick();
		expect(target.seen).toHaveLength(0);
		expect((await w.rows())[0]).toMatchObject({ state: "skipped" });
		expect((await w.hook())?.failures).toBe(0);
	});

	it("rotating the secret with deliveries waiting: they are signed with the new one", async () => {
		const target = await listen();
		const w = await world(target.url);
		await w.task();
		const rotated = await updateWebhook(w.ctx, w.actor, w.made.webhook.id, {
			rotateSecret: true,
		});
		await w.runner.tick();
		const got = target.seen[0] as Seen;
		expect(
			verifies(
				String(rotated.secret),
				got.headers["pulso-signature"],
				got.body,
			),
		).toBe(true);
		expect(
			verifies(w.made.secret, got.headers["pulso-signature"], got.body),
		).toBe(false);
	});

	it("10 failures in a row pause the webhook and say so, without the address", async () => {
		const target = await listen(() => 500);
		const w = await world(target.url);
		for (let i = 0; i < 10; i++) {
			await w.task(`T${i}`);
			await w.runner.tick();
		}
		expect(await w.hook()).toMatchObject({
			failures: 10,
			pausedReason: "failures",
		});
		expect(w.logs.join("\n")).toMatch(/paus/i);
		expect(w.logs.join("\n")).not.toContain("127.0.0.1");
		await w.task("otra");
		await w.runner.tick();
		expect(target.seen).toHaveLength(10);
	});

	it("a receiver slower than the timeout fails like any other", async () => {
		const target = await listen(() => "hang");
		const w = await world(target.url);
		const quick = createWebhookRunner({
			ctx: w.ctx,
			isSelf: () => false,
			timeoutMs: 80,
		});
		await w.task();
		await quick.tick();
		expect((await w.rows())[0]).toMatchObject({
			state: "pending",
			attempt: 1,
			status: null,
		});
		expect((await w.hook())?.failures).toBe(1);
	});

	it("an unreadable secret pauses the webhook once and sends nothing", async () => {
		const target = await listen();
		const w = await world(target.url);
		await w.task("A");
		await w.task("B");
		await w.ctx.db.update(webhooks).set({ secretEnc: "otra-clave" });
		await w.runner.tick();
		expect(target.seen).toHaveLength(0);
		expect((await w.hook())?.pausedReason).toBe("secret");
		expect(w.logs.filter((l) => /secreto/.test(l))).toHaveLength(1);
		expect(w.logs.join("\n")).not.toContain("otra-clave");
	});

	it("the update of one task in one change is one post", async () => {
		const target = await listen();
		const w = await world(target.url);
		const t = await w.task();
		await w.runner.tick();
		await updateTask(w.ctx, w.actor, t.id, { title: "x", priority: "high" });
		await w.runner.tick();
		expect(target.seen).toHaveLength(2);
		const body = JSON.parse((target.seen[1] as Seen).body) as {
			changes: string[];
		};
		expect(body.changes.sort()).toEqual(["priority", "title"]);
	});
});

describe("deliverNow (Probar, Reenviar)", () => {
	it("sends a ping at once, even to a paused webhook, and answers with the result", async () => {
		const target = await listen(() => 202);
		const w = await world(target.url);
		await w.ctx.db.update(webhooks).set({ pausedReason: "failures" });
		const id = await pingWebhook(w.ctx, w.actor, w.made.webhook.id);
		const dto = await w.runner.deliverNow(id);
		expect(dto).toMatchObject({
			id,
			event: "ping",
			state: "done",
			attempt: 1,
			status: 202,
		});
		expect(target.seen).toHaveLength(1);
		const got = target.seen[0] as Seen;
		expect(got.headers["pulso-event"]).toBe("ping");
		expect(JSON.parse(got.body)).toMatchObject({
			event: "ping",
			projectId: null,
		});
		// It does not go out a second time from the loop.
		w.ctx.advance(10 * 60_000);
		await w.ctx.db.update(webhooks).set({ pausedReason: null });
		await w.runner.tick();
		expect(target.seen).toHaveLength(1);
	});

	it("a failed ping is final and reported", async () => {
		const target = await listen(() => 500);
		const w = await world(target.url);
		const id = await pingWebhook(w.ctx, w.actor, w.made.webhook.id);
		const dto = await w.runner.deliverNow(id);
		expect(dto).toMatchObject({ state: "failed", status: 500 });
	});
});

describe("guardSecretKey", () => {
	it("pauses workspace webhooks when the key is new", async () => {
		const target = await listen();
		const w = await world(target.url);
		const lines: string[] = [];
		expect(await guardSecretKey(w.ctx, false, (l) => lines.push(l))).toBe(1);
		expect((await w.hook())?.pausedReason).toBe("secret");
		expect(lines).toHaveLength(1);
	});
});
