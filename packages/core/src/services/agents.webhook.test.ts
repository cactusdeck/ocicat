import { PulsoError } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { agentWebhooks } from "../db/schema";
import { expectDefined, seedMembership, seedUser } from "../testing/fixtures";
import { rejection, setupTasks } from "../testing/taskFixtures";
import {
	createAgent,
	listAgents,
	setAgentWebhook,
	type WebhookAddressCheck,
} from "./agents";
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

describe("final wave I2: the local-network mark belongs to installation admins", () => {
	async function withWorkspaceAdmin() {
		const w = await world();
		const wanda = await seedUser(w.ctx, { name: "Wanda" });
		await seedMembership(w.ctx, {
			workspaceId: w.ws.id,
			userId: wanda.id,
			role: "admin",
		});
		const asWanda = (input: Parameters<typeof setAgentWebhook>[3]) =>
			setAgentWebhook(w.ctx, as(wanda.id), w.agent.id, input);
		return { ...w, asWanda };
	}

	it("a workspace admin who does not run the installation cannot set the mark", async () => {
		const w = await withWorkspaceAdmin();
		const made = await rejection(
			w.asWanda({ url: "http://127.0.0.1:2019/stop", allowPrivate: true }),
		);
		expect(made?.code).toBe("forbidden");
		expect(made?.details?.field).toBe("allowPrivate");
		await w.asWanda({ url: "https://hook.example.com/a" });
		const marked = await rejection(
			w.asWanda({ url: "https://hook.example.com/a", allowPrivate: true }),
		);
		expect(marked?.code).toBe("forbidden");
		const moved = await rejection(
			w.asWanda({ url: "http://10.0.0.9/hook", allowPrivate: true }),
		);
		expect(moved?.code).toBe("forbidden");
		expect((await w.row()).allowPrivate).toBe(false);
		expect((await w.row()).url).toBe("https://hook.example.com/a");
	});

	it("an existing mark is kept by a workspace admin's saves, can be cleared, and not set again", async () => {
		const w = await withWorkspaceAdmin();
		await w.set({ url: "http://10.0.0.5/hook", allowPrivate: true });
		// Saving the same address with the mark, rotating or resuming keeps it.
		await w.asWanda({ url: "http://10.0.0.5/hook", allowPrivate: true });
		await w.asWanda({ url: "http://10.0.0.5/hook", rotateSecret: true });
		await w.asWanda({ url: "http://10.0.0.5/hook", resume: true });
		expect((await w.row()).allowPrivate).toBe(true);
		// Moving it while keeping the mark would set it on a new address.
		expect(
			(
				await rejection(
					w.asWanda({ url: "http://10.0.0.6/hook", allowPrivate: true }),
				)
			)?.code,
		).toBe("forbidden");
		await w.asWanda({ url: "http://10.0.0.5/hook", allowPrivate: false });
		expect((await w.row()).allowPrivate).toBe(false);
		expect(
			(
				await rejection(
					w.asWanda({ url: "http://10.0.0.5/hook", allowPrivate: true }),
				)
			)?.code,
		).toBe("forbidden");
	});

	it("the installation admin sets it as before", async () => {
		const w = await withWorkspaceAdmin();
		const r = await w.set({ url: "http://10.0.0.5/hook", allowPrivate: true });
		expect(r.webhook?.allowPrivate).toBe(true);
	});
});

describe("final wave I4: the address is checked before it is saved", () => {
	it("the server's check sees the address and the mark the save would leave, and its refusal saves nothing", async () => {
		const w = await world();
		const seen: [string, boolean][] = [];
		const check = async (url: string, allowPrivate: boolean) => {
			seen.push([url, allowPrivate]);
			if (url.includes("10.0.0.") && !allowPrivate)
				throw new PulsoError("validation", "privada", {
					field: "url",
					reason: "private",
				});
		};
		const save = (input: Parameters<typeof setAgentWebhook>[3]) =>
			setAgentWebhook(w.ctx, as(w.ana.id), w.agent.id, input, check);
		const refused = await rejection(save({ url: "http://10.0.0.5/hook" }));
		expect(refused).toMatchObject({
			code: "validation",
			details: { field: "url", reason: "private" },
		});
		expect(await w.ctx.db.select().from(agentWebhooks)).toHaveLength(0);
		await save({ url: "http://10.0.0.5/hook", allowPrivate: true });
		// Omitted mark on the same address: the stored one is what gets checked.
		await save({ url: "http://10.0.0.5/hook", rotateSecret: true });
		// A new address without the mark is a public-only address.
		expect((await rejection(save({ url: "http://10.0.0.6/hook" })))?.code).toBe(
			"validation",
		);
		await save({ url: null });
		expect(seen).toEqual([
			["http://10.0.0.5/hook", false],
			["http://10.0.0.5/hook", true],
			["http://10.0.0.5/hook", true],
			["http://10.0.0.6/hook", false],
		]);
	});
});

describe("N1: only an installation admin learns why an address was refused", () => {
	it("the check is told which agent and whether the person runs the installation", async () => {
		const w = await world();
		const wanda = await seedUser(w.ctx, { name: "Wanda" });
		await seedMembership(w.ctx, {
			workspaceId: w.ws.id,
			userId: wanda.id,
			role: "admin",
		});
		const seen: unknown[] = [];
		const check: WebhookAddressCheck = async (_url, _mark, who) => {
			seen.push(who);
		};
		await setAgentWebhook(
			w.ctx,
			as(w.ana.id),
			w.agent.id,
			{ url: "https://hook.example.com/a" },
			check,
		);
		await setAgentWebhook(
			w.ctx,
			as(wanda.id),
			w.agent.id,
			{ url: "https://hook.example.com/b" },
			check,
		);
		expect(seen).toEqual([
			{ subject: `agente ${w.agent.id}`, detailed: true },
			{ subject: `agente ${w.agent.id}`, detailed: false },
		]);
	});
});
