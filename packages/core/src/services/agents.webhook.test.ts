import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { agentWebhooks } from "../db/schema";
import { expectDefined } from "../testing/fixtures";
import { setupTasks } from "../testing/taskFixtures";
import { createAgent, listAgents, setAgentWebhook } from "./agents";
import { pauseWebhook } from "./webhookQueue";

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
	const row = async () =>
		expectDefined(
			(
				await w.ctx.db
					.select()
					.from(agentWebhooks)
					.where(eq(agentWebhooks.userId, agent.id))
			)[0],
		);
	const set = (input: Parameters<typeof setAgentWebhook>[3]) =>
		setAgentWebhook(w.ctx, as(w.ana.id), agent.id, input);
	return { ...w, agent, row, set };
}

describe("setAgentWebhook: allowPrivate, pause and resume", () => {
	it("allowPrivate is set on creation and on an existing address, and the DTO shows it", async () => {
		const w = await world();
		const made = await w.set({
			url: "http://10.0.0.5/hook",
			allowPrivate: true,
		});
		expect(made.webhook).toMatchObject({ allowPrivate: true, paused: null });
		expect((await w.row()).allowPrivate).toBe(true);
		const off = await w.set({
			url: "http://10.0.0.5/hook",
			allowPrivate: false,
		});
		expect(off.webhook?.allowPrivate).toBe(false);
		// Omitted: left as it was.
		await w.set({ url: "http://10.0.0.5/hook", allowPrivate: true });
		await w.set({ url: "http://10.0.0.5/hook" });
		expect((await w.row()).allowPrivate).toBe(true);
	});

	it("moving the address takes the mark from the input, never from before", async () => {
		const w = await world();
		await w.set({ url: "http://10.0.0.5/hook", allowPrivate: true });
		await w.set({ url: "http://10.0.0.6/hook" });
		expect((await w.row()).allowPrivate).toBe(false);
		await w.set({ url: "http://10.0.0.7/hook", allowPrivate: true });
		expect((await w.row()).allowPrivate).toBe(true);
	});

	it("a paused webhook shows why; rotating, moving, resuming or changing the mark starts it again", async () => {
		const w = await world();
		await w.set({ url: "https://hook.example.com/a" });
		for (const [reason, change] of [
			["failures", { resume: true }],
			["secret", { rotateSecret: true }],
			["failures", { allowPrivate: true }],
			["failures", { url: "https://hook.example.com/b" }],
		] as const) {
			await w.ctx.db.update(agentWebhooks).set({ failures: 10 });
			await pauseWebhook(w.ctx, w.agent.id, reason);
			const listed = (await listAgents(w.ctx, as(w.ana.id), w.ws.id)).find(
				(a) => a.id === w.agent.id,
			);
			expect(listed?.webhook?.paused).toBe(reason);
			const current = (await w.row()).url;
			await w.set({ url: current, ...change });
			expect(await w.row()).toMatchObject({ pausedReason: null, failures: 0 });
		}
	});

	it("saving the same address with nothing to change leaves a pause in place", async () => {
		const w = await world();
		await w.set({ url: "https://hook.example.com/a" });
		await pauseWebhook(w.ctx, w.agent.id, "failures");
		await w.set({ url: "https://hook.example.com/a" });
		expect((await w.row()).pausedReason).toBe("failures");
	});
});
