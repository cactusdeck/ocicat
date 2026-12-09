import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
	type Actor,
	createTask,
	createWebhook,
	redeliver,
	updateWebhook,
	webhookEventDeliveries,
} from "@cactusdeck/pulso-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootWork } from "./testing/work";
import { createWebhookRunner, signBody } from "./webhooks";

/** The guide's Node example, loaded as a module (a data: URL: nothing is written to disk). */
async function loadGuideExample(guide: string) {
	const text = readFileSync(
		new URL(`../../../${guide}`, import.meta.url),
		"utf8",
	);
	const code = /^```js\n([\s\S]*?)^```$/m.exec(text)?.[1];
	if (!code) throw new Error("the Node example is missing from the guide");
	return (await import(
		/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
	)) as {
		verifyPulsoSignature: (
			secret: string,
			header: unknown,
			raw: string | Buffer,
			nowMs?: number,
		) => boolean;
		receiver: (
			secret: string,
			onEvent: (body: Record<string, unknown>, event: unknown) => void,
		) => Server;
	};
}

const servers: Server[] = [];
afterEach(async () => {
	vi.useRealTimers();
	for (const s of servers.splice(0)) {
		s.closeAllConnections();
		await new Promise<void>((r) => s.close(() => r()));
	}
});

describe.each([
	"docs/integrations/webhooks.md",
	"docs/es/integrations/webhooks.md",
])("the Node example of %s against the real sender", (guide) => {
	it("verifies the signature signBody makes, and refuses a changed body, another secret or an old timestamp", async () => {
		const { verifyPulsoSignature } = await loadGuideExample(guide);
		const secret = "whsec_0123456789abcdef";
		const body = JSON.stringify({ id: "e1", event: "task.created", n: "ñ" });
		const now = 1_790_000_000_000;
		const header = signBody(secret, Math.floor(now / 1000), body);
		expect(verifyPulsoSignature(secret, header, body, now)).toBe(true);
		expect(verifyPulsoSignature(secret, header, `${body}!`, now)).toBe(false);
		expect(verifyPulsoSignature("whsec_other", header, body, now)).toBe(false);
		expect(verifyPulsoSignature(secret, header, body, now + 301_000)).toBe(
			false,
		);
	});

	it("a receiver written from the guide accepts the delivery the runner really sends, once per event", async () => {
		const { receiver } = await loadGuideExample(guide);
		const w = await bootWork();
		const ctx = w.t.ctx;
		const actor: Actor = {
			kind: "user",
			userId: w.admin.userId,
			via: "web",
			sessionId: "sess",
		};
		// The secret is shown once, when the webhook is made; the receiver is built with it and
		// the webhook is then pointed at the receiver's address.
		const made = await createWebhook(ctx, actor, w.ws.id, {
			url: "http://127.0.0.1:9/placeholder",
			events: ["task.created"],
			allowPrivate: true,
		});
		const seen: { body: Record<string, unknown>; event: unknown }[] = [];
		const live = receiver(made.secret, (body, event) =>
			seen.push({ body, event }),
		);
		servers.push(live);
		await new Promise<void>((r) => live.listen(0, "127.0.0.1", r));
		const port = (live.address() as AddressInfo).port;
		await updateWebhook(ctx, actor, made.webhook.id, {
			url: `http://127.0.0.1:${port}/hook`,
			allowPrivate: true,
		});
		const runner = createWebhookRunner({
			ctx,
			isSelf: () => false,
			log: () => {},
		});
		const t = await createTask(ctx, actor, {
			projectId: w.open.id,
			title: "From the example",
		});
		// The test server's clock is fixed; the example checks the signature's age against the
		// real clock, so the clock (the date only: the sockets keep their timers) is set to it.
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(ctx.now());
		expect(await runner.tick()).toBe(1);
		expect(seen).toHaveLength(1);
		expect(seen[0]?.event).toBe("task.created");
		expect(seen[0]?.body).toMatchObject({
			event: "task.created",
			task: { id: t.id, title: "From the example" },
		});
		const [row] = await ctx.db.select().from(webhookEventDeliveries);
		expect(row).toMatchObject({ state: "done", status: 204 });
		// "Reenviar": a new delivery of the same event. The receiver answers 204 and, by the
		// event's id, does not process it twice.
		const again = await redeliver(ctx, actor, row?.id as string);
		expect(await runner.deliverNow(again)).toMatchObject({ state: "done" });
		const rows = await ctx.db.select().from(webhookEventDeliveries);
		expect(rows.map((r) => r.state)).toEqual(["done", "done"]);
		expect(seen).toHaveLength(1);
	});

	it("a receiver from the guide answers 401 to an unsigned or wrongly signed request", async () => {
		const { receiver } = await loadGuideExample(guide);
		const seen: unknown[] = [];
		const server = receiver("whsec_a", (b) => seen.push(b));
		servers.push(server);
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
		const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
		const body = JSON.stringify({ id: "x" });
		const post = (headers: Record<string, string>) =>
			fetch(url, { method: "POST", body, headers });
		expect((await post({})).status).toBe(401);
		const now = Math.floor(Date.now() / 1000);
		expect(
			(await post({ "ocicat-signature": signBody("whsec_b", now, body) }))
				.status,
		).toBe(401);
		expect(
			(await post({ "ocicat-signature": signBody("whsec_a", now, body) }))
				.status,
		).toBe(204);
		expect(seen).toHaveLength(1);
	});
});
