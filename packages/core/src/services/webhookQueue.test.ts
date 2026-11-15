import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { agentWebhooks, webhookDeliveries } from "../db/schema";
import {
	expectDefined,
	makeAgentWebhook,
	makeWebhookDelivery,
	seedTask,
} from "../testing/fixtures";
import { setupTasks } from "../testing/taskFixtures";
import { createAgent, disableAgent, setAgentWebhook } from "./agents";
import { removeMember } from "./members";
import {
	listDueDeliveries,
	pauseAllWebhooks,
	pauseWebhook,
	purgeDeliveries,
	recordDeliveryResult,
	WEBHOOK_PAUSE_AFTER,
	WEBHOOK_PENDING_MAX_AGE_MS,
	WEBHOOK_RETRY_DELAYS_MS,
} from "./webhookQueue";

const as = (userId: string): Actor => ({
	kind: "user",
	userId,
	via: "web",
	sessionId: "sess",
});

async function world() {
	const w = await setupTasks();
	const agent = await createAgent(w.ctx, as(w.ana.id), {
		workspaceId: w.ws.id,
		name: "Bot",
	});
	await makeAgentWebhook(w.ctx, { userId: agent.id });
	const t = await seedTask(w.ctx, {
		projectId: w.project.id,
		statusId: w.status("Por hacer").id,
	});
	const delivery = await makeWebhookDelivery(w.ctx, {
		userId: agent.id,
		taskId: t.id,
		nextAt: 1_000,
	});
	const webhook = async () =>
		expectDefined(
			(
				await w.ctx.db
					.select()
					.from(agentWebhooks)
					.where(eq(agentWebhooks.userId, agent.id))
			)[0],
		);
	const row = async (id = delivery.id) =>
		expectDefined(
			(
				await w.ctx.db
					.select()
					.from(webhookDeliveries)
					.where(eq(webhookDeliveries.id, id))
			)[0],
		);
	return { ...w, agent, t, delivery, webhook, row };
}

describe("listDueDeliveries", () => {
	it("returns pending rows that are due, with the webhook's address, mark and encrypted secret", async () => {
		const w = await world();
		expect(await listDueDeliveries(w.ctx, 999)).toEqual([]);
		const due = await listDueDeliveries(w.ctx, 1_000);
		expect(due).toEqual([
			{
				id: w.delivery.id,
				userId: w.agent.id,
				taskId: w.t.id,
				body: "{}",
				attempt: 0,
				url: "https://agent.example.com/hook",
				allowPrivate: false,
				secretEnc: "test-encrypted-secret",
			},
		]);
	});

	it("skips done and failed rows, a paused webhook and a disabled agent; oldest first, limited", async () => {
		const w = await world();
		await makeWebhookDelivery(w.ctx, {
			userId: w.agent.id,
			taskId: w.t.id,
			state: "done",
			nextAt: 1,
		});
		await makeWebhookDelivery(w.ctx, {
			userId: w.agent.id,
			taskId: w.t.id,
			nextAt: 500,
			id: "older",
		});
		const ids = (await listDueDeliveries(w.ctx, 2_000)).map((d) => d.id);
		expect(ids).toEqual(["older", w.delivery.id]);
		expect(await listDueDeliveries(w.ctx, 2_000, 1)).toHaveLength(1);
		await pauseWebhook(w.ctx, w.agent.id, "failures");
		expect(await listDueDeliveries(w.ctx, 2_000)).toEqual([]);
	});

	it("a disabled agent gets nothing; a removed webhook fails its pending rows", async () => {
		const w = await world();
		await disableAgent(w.ctx, as(w.ana.id), w.agent.id);
		expect(await listDueDeliveries(w.ctx, 2_000)).toEqual([]);
		const w2 = await world();
		await setAgentWebhook(w2.ctx, as(w2.ana.id), w2.agent.id, { url: null });
		expect(await listDueDeliveries(w2.ctx, 2_000)).toEqual([]);
		expect((await w2.row()).state).toBe("failed");
	});

	it("M9: an agent removed from the workspace gets nothing; its pending rows there are failed", async () => {
		const w = await world();
		await removeMember(w.ctx, as(w.ana.id), w.ws.id, w.agent.id);
		expect(await listDueDeliveries(w.ctx, 2_000)).toEqual([]);
		expect((await w.row()).state).toBe("failed");
		// Expiring is not a delivery failure: the webhook's counters stay as they were.
		expect((await w.webhook()).failures).toBe(0);
	});
});

describe("recordDeliveryResult", () => {
	it("a 2xx finishes the row and resets the webhook's failures", async () => {
		const w = await world();
		await w.ctx.db.update(agentWebhooks).set({ failures: 4, lastStatus: 500 });
		const out = await recordDeliveryResult(w.ctx, w.delivery.id, 5_000, {
			ok: true,
			status: 204,
		});
		expect(out).toEqual({ state: "done", nextAt: null, paused: false });
		expect(await w.row()).toMatchObject({ state: "done", attempt: 1 });
		expect(await w.webhook()).toMatchObject({
			failures: 0,
			lastStatus: 204,
			lastAt: 5_000,
		});
	});

	it("failures retry after 1 minute, 5 minutes, 30 minutes and 2 hours, then the row is failed", async () => {
		const w = await world();
		expect(WEBHOOK_RETRY_DELAYS_MS).toEqual([
			60_000,
			5 * 60_000,
			30 * 60_000,
			2 * 3_600_000,
		]);
		let now = 10_000;
		for (const delay of WEBHOOK_RETRY_DELAYS_MS) {
			const out = await recordDeliveryResult(w.ctx, w.delivery.id, now, {
				ok: false,
				status: 503,
			});
			expect(out).toEqual({
				state: "pending",
				nextAt: now + delay,
				paused: false,
			});
			now += delay;
		}
		const last = await recordDeliveryResult(w.ctx, w.delivery.id, now, {
			ok: false,
			status: null,
		});
		expect(last).toEqual({ state: "failed", nextAt: null, paused: false });
		expect(await w.row()).toMatchObject({ state: "failed", attempt: 5 });
		expect(await w.webhook()).toMatchObject({
			failures: 5,
			lastStatus: 0,
			lastAt: now,
		});
	});

	it("10 failures in a row pause the webhook; a success in between starts the count again", async () => {
		const w = await world();
		const fail = (id: string) =>
			recordDeliveryResult(w.ctx, id, 1, { ok: false, status: 500 });
		for (let i = 0; i < WEBHOOK_PAUSE_AFTER - 1; i++) {
			const id = `d${i}`;
			await makeWebhookDelivery(w.ctx, {
				id,
				userId: w.agent.id,
				taskId: w.t.id,
			});
			expect((await fail(id))?.paused).toBe(false);
		}
		await recordDeliveryResult(w.ctx, w.delivery.id, 1, {
			ok: true,
			status: 200,
		});
		expect((await w.webhook()).failures).toBe(0);
		for (let i = 0; i < WEBHOOK_PAUSE_AFTER; i++) {
			const id = `e${i}`;
			await makeWebhookDelivery(w.ctx, {
				id,
				userId: w.agent.id,
				taskId: w.t.id,
			});
			const out = await fail(id);
			expect(out?.paused).toBe(i === WEBHOOK_PAUSE_AFTER - 1);
		}
		expect(await w.webhook()).toMatchObject({
			failures: WEBHOOK_PAUSE_AFTER,
			pausedReason: "failures",
		});
	});

	it("a row that was undone meanwhile (gone) or already finished is left alone", async () => {
		const w = await world();
		await w.ctx.db.delete(webhookDeliveries);
		expect(
			await recordDeliveryResult(w.ctx, w.delivery.id, 1, {
				ok: false,
				status: 500,
			}),
		).toBeNull();
		expect((await w.webhook()).failures).toBe(0);
	});
});

describe("pausing", () => {
	it("pauseWebhook records the reason once and says whether it changed anything; pauseAllWebhooks pauses every webhook still running", async () => {
		const w = await world();
		expect(await pauseWebhook(w.ctx, w.agent.id, "secret")).toBe(true);
		expect((await w.webhook()).pausedReason).toBe("secret");
		expect(await pauseWebhook(w.ctx, w.agent.id, "failures")).toBe(false);
		expect((await w.webhook()).pausedReason).toBe("secret");
		expect(await pauseWebhook(w.ctx, "no-such-agent", "secret")).toBe(false);
		const other = await createAgent(w.ctx, as(w.ana.id), {
			workspaceId: w.ws.id,
			name: "Bot 2",
		});
		await makeAgentWebhook(w.ctx, { userId: other.id });
		expect(await pauseAllWebhooks(w.ctx, "secret")).toBe(1);
	});
});

describe("purgeDeliveries", () => {
	it("drops finished rows older than the age and keeps pending and recent ones", async () => {
		const w = await world();
		const mk = (id: string, state: "done" | "failed" | "pending", at: number) =>
			makeWebhookDelivery(w.ctx, {
				id,
				userId: w.agent.id,
				taskId: w.t.id,
				state,
				nextAt: at,
			});
		await mk("old-done", "done", 100);
		await mk("old-failed", "failed", 100);
		await mk("old-pending", "pending", 100);
		await mk("new-done", "done", 9_000);
		expect(await purgeDeliveries(w.ctx, 10_000, 5_000)).toBe(2);
		const left = (await w.ctx.db.select().from(webhookDeliveries)).map(
			(r) => r.id,
		);
		expect(left.sort()).toEqual(
			["new-done", "old-pending", w.delivery.id].sort(),
		);
	});
});

describe("final wave I6: stale pending rows expire instead of going out", () => {
	it("resuming a paused webhook sends only what waited less than 24 h; the rest is failed", async () => {
		const w = await world();
		const now = w.ctx.now();
		await w.ctx.db.delete(webhookDeliveries);
		await pauseWebhook(w.ctx, w.agent.id, "failures");
		const old = [];
		for (let i = 0; i < 3; i++)
			old.push(
				await makeWebhookDelivery(w.ctx, {
					userId: w.agent.id,
					taskId: w.t.id,
					nextAt: now - 2 * 86_400_000 + i,
				}),
			);
		const recent = await makeWebhookDelivery(w.ctx, {
			userId: w.agent.id,
			taskId: w.t.id,
			nextAt: now - 3_600_000,
		});
		const edge = await makeWebhookDelivery(w.ctx, {
			userId: w.agent.id,
			taskId: w.t.id,
			nextAt: now - WEBHOOK_PENDING_MAX_AGE_MS,
		});
		await setAgentWebhook(w.ctx, as(w.ana.id), w.agent.id, {
			url: (await w.webhook()).url,
			resume: true,
		});
		const due = await listDueDeliveries(w.ctx, now);
		expect(due.map((d) => d.id).sort()).toEqual([recent.id, edge.id].sort());
		for (const o of old) expect((await w.row(o.id)).state).toBe("failed");
		// Expiring is not a delivery failure: the webhook's counters stay as they were.
		expect((await w.webhook()).failures).toBe(0);
	});

	it("a disabled agent's old rows expire too, so enabling it later sends nothing stale", async () => {
		const w = await world();
		const now = w.ctx.now();
		await w.ctx.db.delete(webhookDeliveries);
		const stale = await makeWebhookDelivery(w.ctx, {
			userId: w.agent.id,
			taskId: w.t.id,
			nextAt: now - 3 * 86_400_000,
		});
		await disableAgent(w.ctx, as(w.ana.id), w.agent.id);
		expect(await listDueDeliveries(w.ctx, now)).toEqual([]);
		expect((await w.row(stale.id)).state).toBe("failed");
	});
});
