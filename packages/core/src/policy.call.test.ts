import { describe, expect, it } from "vitest";
import type { Ctx, Policy } from "./ctx";
import { can, createAccessMemo } from "./policy";
import { getProject, readableProjectIds } from "./services/projects";
import { seedProject } from "./testing/fixtures";
import { as, setupTasks } from "./testing/taskFixtures";

/** A policy that only writes down the `q.call` it is shown, then lets the next one answer. */
function recorder() {
	const seen: { action: string; call: object | undefined }[] = [];
	const policy: Policy = async (q, next) => {
		seen.push({ action: q.action, call: q.call });
		return next();
	};
	return { seen, policy };
}

describe("q.call: the identity of one service call, shown to policies", () => {
	it("is the same for every check of one call and another one in the next call", async () => {
		const w = await setupTasks();
		for (const key of ["TWO", "THR", "FOU"])
			await seedProject(w.ctx, { workspaceId: w.ws.id, key });
		const r = recorder();
		const ctx: Ctx = { ...w.ctx, policies: [r.policy] };

		const first = await readableProjectIds(ctx, as(w.bob.id), w.ws.id);
		expect(first).toHaveLength(4);
		const firstCalls = r.seen.map((s) => s.call);
		expect(firstCalls).toHaveLength(4);
		const call = firstCalls[0];
		expect(call).toBeDefined();
		expect(firstCalls.every((c) => c === call)).toBe(true);
		// Only an identity: frozen, empty, nothing of the memo behind it.
		expect(Object.isFrozen(call)).toBe(true);
		expect(Object.keys(call ?? { x: 1 })).toEqual([]);
		expect(call).not.toHaveProperty("user");
		expect(call).not.toHaveProperty("db");

		r.seen.length = 0;
		await readableProjectIds(ctx, as(w.bob.id), w.ws.id);
		const second = r.seen.map((s) => s.call);
		expect(second).toHaveLength(4);
		expect(second[0]).toBeDefined();
		expect(second.every((c) => c === second[0])).toBe(true);
		expect(second[0]).not.toBe(call);
	});

	it("is absent from a lone check, and from checks made with a memo made for another actor", async () => {
		const w = await setupTasks();
		const r = recorder();
		const ctx: Ctx = { ...w.ctx, policies: [r.policy] };
		const resource = {
			type: "project",
			workspaceId: w.ws.id,
			projectId: w.project.id,
		} as const;
		await can(ctx, as(w.bob.id), "project.read", resource);
		expect(r.seen).toEqual([{ action: "project.read", call: undefined }]);

		// A memo is only usable for the actor (and db, and workspace) it was made for.
		r.seen.length = 0;
		const memo = createAccessMemo(ctx, as(w.ana.id), w.ws.id);
		await can(ctx, as(w.bob.id), "project.read", resource, ctx.db, memo);
		expect(r.seen).toEqual([{ action: "project.read", call: undefined }]);
	});

	it("is shared by the checks a project's detail makes for its viewer, and not between two details", async () => {
		const w = await setupTasks();
		const r = recorder();
		const ctx: Ctx = { ...w.ctx, policies: [r.policy] };
		await getProject(ctx, as(w.bob.id), w.ws.id, w.project.id);
		const detailChecks = r.seen.filter((s) => s.call !== undefined);
		expect(detailChecks.map((s) => s.action).sort()).toEqual([
			"project.comment",
			"project.manage",
			"project.share",
			"project.write",
		]);
		const call = detailChecks[0]?.call;
		expect(detailChecks.every((s) => s.call === call)).toBe(true);

		r.seen.length = 0;
		await getProject(ctx, as(w.bob.id), w.ws.id, w.project.id);
		const again = r.seen.filter((s) => s.call !== undefined);
		expect(again).toHaveLength(4);
		expect(again[0]?.call).not.toBe(call);
	});
});
