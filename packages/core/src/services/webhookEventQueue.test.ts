import { WEBHOOK_HISTORY } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { webhookEventDeliveries, webhooks } from "../db/schema";
import { expectDefined } from "../testing/fixtures";
import { setupTasks } from "../testing/taskFixtures";
import { createTask } from "./tasks";
import {
	listDueEventDeliveries,
	listDueEventDeliveriesOf,
	listDueEventWebhooks,
	pauseAllWebhooks,
	purgeEventDeliveries,
	recordEventDeliveryResult,
	WEBHOOK_PAUSE_AFTER,
	WEBHOOK_PENDING_MAX_AGE_MS,
	WEBHOOK_RETRY_DELAYS_MS,
} from "./webhookQueue";
import { createWebhook } from "./webhooks";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

async function world() {
	const w = await setupTasks();
	const admin: Actor = {
		kind: "user",
		userId: w.ana.id,
		via: "web",
		sessionId: "sess",
	};
	const made = await createWebhook(w.ctx, admin, w.ws.id, {
		url: "https://hooks.example.com/pulso",
		events: ["task.created"],
	});
	const task = (title = "Tarea") =>
		createTask(w.ctx, admin, { projectId: w.project.id, title });
	const rows = () => w.ctx.db.select().from(webhookEventDeliveries);
	const hook = async () =>
		expectDefined((await w.ctx.db.select().from(webhooks))[0]);
	return { ...w, admin, made, task, rows, hook };
}

describe("the workspace webhook queue", () => {
	it("lists what is due with its webhook's address and sealed secret", async () => {
		const w = await world();
		await w.task();
		const due = await listDueEventDeliveries(w.ctx, w.ctx.now());
		expect(due).toHaveLength(1);
		expect(due[0]).toMatchObject({
			delivery: { webhookId: w.made.webhook.id, attempt: 0 },
			url: "https://hooks.example.com/pulso",
			allowPrivate: false,
		});
		expect(due[0]?.secretEnc).not.toContain(w.made.secret);
	});

	it("a paused or inactive webhook keeps its rows waiting; one stale for a day is given up", async () => {
		const w = await world();
		await w.task();
		await w.ctx.db.update(webhooks).set({ active: false });
		expect(await listDueEventDeliveries(w.ctx, w.ctx.now())).toHaveLength(0);
		await w.ctx.db
			.update(webhooks)
			.set({ active: true, pausedReason: "failures" });
		expect(await listDueEventDeliveries(w.ctx, w.ctx.now())).toHaveLength(0);
		expect((await w.rows())[0]?.state).toBe("pending");
		w.ctx.advance(WEBHOOK_PENDING_MAX_AGE_MS + 1);
		await w.ctx.db.update(webhooks).set({ pausedReason: null });
		expect(await listDueEventDeliveries(w.ctx, w.ctx.now())).toHaveLength(0);
		expect((await w.rows())[0]?.state).toBe("failed");
	});

	it("lists the webhooks with due rows (longest waiting first) and each one's due rows", async () => {
		const w = await world();
		const second = await createWebhook(w.ctx, w.admin, w.ws.id, {
			url: "https://hooks.example.com/other",
			events: ["task.created"],
		});
		const paused = await createWebhook(w.ctx, w.admin, w.ws.id, {
			url: "https://hooks.example.com/paused",
			events: ["task.created"],
		});
		await w.ctx.db
			.update(webhooks)
			.set({ pausedReason: "failures" })
			.where(eq(webhooks.id, paused.webhook.id));
		await w.task("A");
		w.ctx.advance(1);
		await w.task("B");
		// The first webhook's row of A is done: the second now waits longest.
		const [firstA] = await listDueEventDeliveriesOf(
			w.ctx,
			w.made.webhook.id,
			w.ctx.now(),
		);
		await recordEventDeliveryResult(
			w.ctx,
			expectDefined(firstA).delivery.id,
			w.ctx.now(),
			{ ok: true, status: 204 },
			{ durationMs: 1 },
		);
		expect(await listDueEventWebhooks(w.ctx, w.ctx.now())).toEqual([
			second.webhook.id,
			w.made.webhook.id,
		]);
		const ofSecond = await listDueEventDeliveriesOf(
			w.ctx,
			second.webhook.id,
			w.ctx.now(),
		);
		expect(ofSecond).toHaveLength(2);
		expect(
			ofSecond.every((d) => d.delivery.webhookId === second.webhook.id),
		).toBe(true);
		expect(ofSecond[0]?.delivery.at).toBeLessThan(
			ofSecond[1]?.delivery.at ?? 0,
		);
		expect(
			await listDueEventDeliveriesOf(w.ctx, paused.webhook.id, w.ctx.now()),
		).toHaveLength(0);
		// A row stale for a day is given up when the webhooks are listed.
		w.ctx.advance(WEBHOOK_PENDING_MAX_AGE_MS + 1);
		expect(await listDueEventWebhooks(w.ctx, w.ctx.now())).toEqual([]);
		expect((await w.rows()).filter((r) => r.state === "pending")).toHaveLength(
			0,
		);
	});

	it("records success with status and duration and clears the failures", async () => {
		const w = await world();
		await w.task();
		const [d] = await listDueEventDeliveries(w.ctx, w.ctx.now());
		const out = await recordEventDeliveryResult(
			w.ctx,
			expectDefined(d).delivery.id,
			w.ctx.now(),
			{ ok: true, status: 204 },
			{ durationMs: 37 },
		);
		expect(out).toMatchObject({ state: "done", paused: false });
		expect((await w.rows())[0]).toMatchObject({
			state: "done",
			attempt: 1,
			status: 204,
			durationMs: 37,
			lastAt: w.ctx.now(),
		});
		expect(await w.hook()).toMatchObject({
			lastStatus: 204,
			lastAt: w.ctx.now(),
			failures: 0,
		});
	});

	it("retries like the agent webhooks, gives up after 5 attempts and pauses after 10 failures in a row", async () => {
		const w = await world();
		await w.task();
		const [d] = await listDueEventDeliveries(w.ctx, w.ctx.now());
		const id = expectDefined(d).delivery.id;
		for (const wait of WEBHOOK_RETRY_DELAYS_MS) {
			const out = await recordEventDeliveryResult(
				w.ctx,
				id,
				w.ctx.now(),
				{ ok: false, status: 500 },
				{ durationMs: 5 },
			);
			expect(out).toMatchObject({
				state: "pending",
				nextAt: w.ctx.now() + wait,
			});
			w.ctx.advance(wait);
		}
		const last = await recordEventDeliveryResult(
			w.ctx,
			id,
			w.ctx.now(),
			{ ok: false, status: null },
			{ durationMs: 5 },
		);
		expect(last?.state).toBe("failed");
		expect((await w.rows())[0]).toMatchObject({
			state: "failed",
			attempt: 5,
			status: null,
		});
		for (let i = 5; i < WEBHOOK_PAUSE_AFTER; i++) {
			await w.task(`T${i}`);
			const due = await listDueEventDeliveries(w.ctx, w.ctx.now());
			const out = await recordEventDeliveryResult(
				w.ctx,
				expectDefined(due[0]).delivery.id,
				w.ctx.now(),
				{ ok: false, status: 503 },
				{ durationMs: 5 },
			);
			expect(out?.paused).toBe(i === WEBHOOK_PAUSE_AFTER - 1);
		}
		expect(await w.hook()).toMatchObject({
			failures: WEBHOOK_PAUSE_AFTER,
			pausedReason: "failures",
		});
	});

	it("a skipped delivery is final and does not count against the webhook; a one-shot failure is final too", async () => {
		const w = await world();
		await w.task();
		await w.task("B");
		const [a, b] = await listDueEventDeliveries(w.ctx, w.ctx.now());
		await recordEventDeliveryResult(
			w.ctx,
			expectDefined(a).delivery.id,
			w.ctx.now(),
			{ skipped: true },
			{ durationMs: null },
		);
		await recordEventDeliveryResult(
			w.ctx,
			expectDefined(b).delivery.id,
			w.ctx.now(),
			{ ok: false, status: 500 },
			{ durationMs: 1, final: true },
		);
		const rows = await w.rows();
		expect(rows.find((r) => r.id === a?.delivery.id)).toMatchObject({
			state: "skipped",
			status: null,
		});
		expect(rows.find((r) => r.id === b?.delivery.id)).toMatchObject({
			state: "failed",
			attempt: 1,
		});
		expect((await w.hook()).failures).toBe(1);
	});

	it("pauseAllWebhooks pauses workspace webhooks too", async () => {
		const w = await world();
		expect(await pauseAllWebhooks(w.ctx, "secret")).toBe(1);
		expect((await w.hook()).pausedReason).toBe("secret");
		expect(await pauseAllWebhooks(w.ctx, "secret")).toBe(0);
	});

	it(`purges finished rows after a week and keeps at most ${WEBHOOK_HISTORY} finished per webhook`, async () => {
		const w = await world();
		for (let i = 0; i < WEBHOOK_HISTORY + 11; i++) {
			await w.task(`T${i}`);
			w.ctx.advance(1);
		}
		const all = await w.rows();
		await w.ctx.db
			.update(webhookEventDeliveries)
			.set({ state: "done", lastAt: w.ctx.now() });
		// One stays pending: never purged by count or age.
		await w.ctx.db
			.update(webhookEventDeliveries)
			.set({ state: "pending", lastAt: null })
			.where(eq(webhookEventDeliveries.id, expectDefined(all[0]).id));
		expect(await purgeEventDeliveries(w.ctx, w.ctx.now(), 7 * DAY)).toBe(10);
		const kept = await w.rows();
		expect(kept.filter((r) => r.state === "done")).toHaveLength(
			WEBHOOK_HISTORY,
		);
		expect(kept.filter((r) => r.state === "pending")).toHaveLength(1);
		w.ctx.advance(7 * DAY + 1);
		expect(await purgeEventDeliveries(w.ctx, w.ctx.now(), 7 * DAY)).toBe(
			WEBHOOK_HISTORY,
		);
		expect(await w.rows()).toHaveLength(1);
	});
});
