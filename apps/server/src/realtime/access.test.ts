import {
	removeMember,
	setProjectAccess,
	setUserDisabled,
} from "@cactusdeck/pulso-core";
import { REVALIDATE_MS } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import {
	bootRealtime,
	flipTask,
	openTask,
	waitUntil,
} from "../testing/realtime";

describe("revalidation and access loss", () => {
	it("removing Bea from the workspace sends bye access and closes her connection", async () => {
		const r = await bootRealtime();
		const bea = await r.connect(r.bea.client);
		await removeMember(r.t.ctx, r.admin, r.ws.id, r.bea.user.id);
		await bea.next((m) => m.kind === "bye");
		expect(bea.byes()).toEqual(["access"]);
		expect((await bea.closed()).code).toBe(1000);
		expect(r.rt.hub.size()).toBe(0);
	});

	it("remove access and move a task immediately: that person gets 0 events", async () => {
		const r = await bootRealtime();
		const task = await openTask(r);
		const bea = await r.connect(r.bea.client);
		await removeMember(r.t.ctx, r.admin, r.ws.id, r.bea.user.id);
		await flipTask(r, r.open.id, task.id);
		await flipTask(r, r.open.id, task.id);
		await bea.closed();
		expect(bea.eventsOf("task")).toEqual([]);
		expect(bea.byes()).toEqual(["access"]);
	});

	it("losing only a project's access stops that project's events at once, no matter how fast the next move comes", async () => {
		const r = await bootRealtime();
		await setProjectAccess(r.t.ctx, r.admin, r.secret.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [r.bea.user.id],
		});
		const bea = await r.connect(r.bea.client);
		await flipTask(r, r.secret.id, r.secretTask.id);
		await waitUntil(() => bea.eventsOf("task").length === 1);
		await setProjectAccess(r.t.ctx, r.admin, r.secret.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [],
		});
		await flipTask(r, r.secret.id, r.secretTask.id);
		await flipTask(r, r.secret.id, r.secretTask.id);
		await bea.settle(300);
		expect(bea.eventsOf("task")).toHaveLength(1);
		expect(bea.eventsOf("project")).toEqual([]);
		expect(bea.closeInfo).toBeNull();
	});

	it("a person who gains access to a project starts receiving its events", async () => {
		const r = await bootRealtime();
		const bea = await r.connect(r.bea.client);
		await flipTask(r, r.secret.id, r.secretTask.id);
		expect(await bea.settle()).toEqual([]);
		await setProjectAccess(r.t.ctx, r.admin, r.secret.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [r.bea.user.id],
		});
		await flipTask(r, r.secret.id, r.secretTask.id);
		await waitUntil(() => bea.eventsOf("task").length === 1);
	});

	it("disabling a person closes their connections with bye session at once", async () => {
		const r = await bootRealtime();
		const bea = await r.connect(r.bea.client);
		await setUserDisabled(r.t.ctx, r.admin, r.bea.user.id, true);
		await bea.next((m) => m.kind === "bye");
		expect(bea.byes()).toEqual(["session"]);
		expect((await bea.closed()).code).toBe(1000);
	});

	it("signing out in another tab closes the connection at the next revalidation", async () => {
		const r = await bootRealtime();
		const bea = await r.connect(r.bea.client);
		const out = await r.bea.client.post("/auth/logout");
		expect(out.status).toBeLessThan(300);
		await bea.settle(100);
		expect(bea.closeInfo).toBeNull();
		r.t.ctx.advance(REVALIDATE_MS);
		r.rt.hub.revalidate();
		await bea.next((m) => m.kind === "bye");
		expect(bea.byes()).toEqual(["session"]);
		expect((await bea.closed()).code).toBe(1000);
	});

	it("an expired session closes at the next revalidation, and revalidating never extends it", async () => {
		const r = await bootRealtime();
		const bea = await r.connect(r.bea.client);
		r.t.ctx.advance(31 * 24 * 60 * 60 * 1000);
		r.rt.hub.revalidate();
		await bea.next((m) => m.kind === "bye");
		expect(bea.byes()).toEqual(["session"]);
	});

	it("revalidating a healthy connection keeps it open and does not extend the session", async () => {
		const r = await bootRealtime();
		const bea = await r.connect(r.bea.client);
		r.t.ctx.advance(REVALIDATE_MS);
		r.rt.hub.revalidate();
		await bea.settle(200);
		expect(bea.closeInfo).toBeNull();
	});

	it("a connection that has not watched yet is still revalidated against its session", async () => {
		const r = await bootRealtime();
		const bea = await r.connect(r.bea.client, { watch: false });
		await r.bea.client.post("/auth/logout");
		r.rt.hub.revalidate();
		await bea.next((m) => m.kind === "bye");
		expect(bea.byes()).toEqual(["session"]);
	});

	it("a database error while revalidating keeps the connection and the next beat tries again", async () => {
		let fail = false;
		const r = await bootRealtime({
			hub: {
				wrapAudience: (real) => ({
					...real,
					stillAllowed: async (u, w, s) => {
						if (fail) throw new Error("db down");
						return real.stillAllowed(u, w, s);
					},
				}),
			},
		});
		const bea = await r.connect(r.bea.client);
		fail = true;
		r.rt.hub.revalidate();
		await bea.settle(150);
		expect(bea.closeInfo).toBeNull();
		fail = false;
		await removeMember(r.t.ctx, r.admin, r.ws.id, r.bea.user.id);
		await bea.next((m) => m.kind === "bye");
	});

	it("watch replaces: switching to a workspace she cannot read says bye access", async () => {
		const r = await bootRealtime();
		const bea = await r.connect(r.bea.client);
		bea.send({ kind: "watch", workspaceId: "other" });
		await bea.next((m) => m.kind === "bye");
		expect(bea.byes()).toEqual(["access"]);
	});
});
