import type { Policy } from "@cactusdeck/pulso-core";
import { type LiveEvent, UNREADABLE } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { sampleExtension } from "../extensions/testing/sampleExtension";
import {
	bootRealtime,
	flipTask,
	openTask,
	waitUntil,
} from "../testing/realtime";

describe("event delivery and filtering", () => {
	it("Bea (member) receives Ana's move in < 200 ms and Gus (guest without access) nothing", async () => {
		const r = await bootRealtime();
		const task = await openTask(r);
		const bea = await r.connect(r.bea.client);
		const gus = await r.connect(r.gus.client);
		const t0 = Date.now();
		await flipTask(r, r.open.id, task.id);
		const got = await bea.next(
			(m) => m.kind === "event" && m.event.type === "task",
		);
		expect(Date.now() - t0).toBeLessThan(200);
		expect(got).toMatchObject({
			kind: "event",
			event: {
				type: "task",
				op: "moved",
				taskId: task.id,
				projectId: r.open.id,
				workspaceId: r.ws.id,
			},
		});
		await r.flush(gus);
		expect(gus.events()).toEqual([]);
	});

	it("an event of a restricted project reaches only people who can read it", async () => {
		const r = await bootRealtime();
		const ana = await r.connect(r.ana);
		const bea = await r.connect(r.bea.client);
		const gus = await r.connect(r.gus.client);
		await flipTask(r, r.secret.id, r.secretTask.id);
		await ana.next((m) => m.kind === "event");
		expect(ana.eventsOf("task")).toHaveLength(1);
		await r.flush(bea);
		expect(bea.events()).toEqual([]);
		await r.flush(gus);
		expect(gus.events()).toEqual([]);
	});

	it("every tab of a person receives the event, and the author too", async () => {
		const r = await bootRealtime();
		const task = await openTask(r);
		const a1 = await r.connect(r.ana);
		const a2 = await r.connect(r.ana);
		await flipTask(r, r.open.id, task.id);
		await a1.next((m) => m.kind === "event" && m.event.type === "task");
		await a2.next((m) => m.kind === "event" && m.event.type === "task");
	});

	it("delivers a burst in the order it was committed", async () => {
		const r = await bootRealtime();
		const task = await openTask(r);
		const bea = await r.connect(r.bea.client);
		for (let i = 0; i < 12; i++) await flipTask(r, r.open.id, task.id);
		await waitUntil(() => bea.eventsOf("task").length >= 12);
		const ats = bea.events().map((e) => ("at" in e ? e.at : 0));
		expect(bea.eventsOf("task")).toHaveLength(12);
		expect([...ats].sort((a, b) => a - b)).toEqual(ats);
	});

	it("never carries content: titles, descriptions and names do not appear in any frame", async () => {
		const r = await bootRealtime();
		const task = await (await import("@cactusdeck/pulso-core")).createTask(
			r.t.ctx,
			r.admin,
			{
				projectId: r.open.id,
				title: "Quokka secreto",
				description: "Quokka en la descripcion",
			},
		);
		const bea = await r.connect(r.bea.client);
		await flipTask(r, r.open.id, task.id);
		await bea.next((m) => m.kind === "event");
		const wire = JSON.stringify(bea.messages);
		expect(wire).not.toContain("Quokka");
		expect(wire).not.toContain("title");
		expect(wire).not.toContain("Abierto");
	});

	it("a targeted notification goes only to its recipient's connections", async () => {
		const r = await bootRealtime();
		const ana = await r.connect(r.ana);
		const bea1 = await r.connect(r.bea.client);
		const bea2 = await r.connect(r.bea.client);
		const event: LiveEvent = {
			type: "notification",
			workspaceId: r.ws.id,
			unread: 3,
		};
		r.t.ctx.bus.publish([{ event, to: r.bea.user.id }]);
		await bea1.next((m) => m.kind === "event");
		await bea2.next((m) => m.kind === "event");
		expect(bea1.events()).toEqual([event]);
		await r.flush(ana);
		expect(ana.events()).toEqual([]);
	});

	it("an untargeted notification or a forged presence event is dropped", async () => {
		const r = await bootRealtime();
		const bea = await r.connect(r.bea.client);
		r.t.ctx.bus.publish([
			{ event: { type: "notification", workspaceId: r.ws.id, unread: 9 } },
			{
				event: {
					type: "presence",
					scope: { projectId: r.open.id },
					people: [],
				},
			},
		]);
		await r.flush(bea);
		expect(bea.events()).toEqual([]);
	});

	it("does not deliver events of another workspace", async () => {
		const { createWorkspace } = await import("@cactusdeck/pulso-core");
		const r = await bootRealtime();
		const other = await createWorkspace(r.t.ctx, r.admin, { name: "Otro" });
		const bea = await r.connect(r.bea.client);
		r.t.ctx.bus.publish([
			{
				event: {
					type: "members",
					workspaceId: other.id,
					actorId: null,
					at: 1,
				},
			},
		]);
		await r.flush(bea);
		expect(bea.events()).toEqual([]);
	});

	it("a failing audience lookup loses that event but not the connection or the queue", async () => {
		let calls = 0;
		const r = await bootRealtime({
			hub: {
				wrapAudience: (real) => ({
					...real,
					canReceive: async (userId, event) => {
						if (++calls === 1) throw new Error("db down");
						return real.canReceive(userId, event);
					},
				}),
			},
		});
		const task = await openTask(r);
		const bea = await r.connect(r.bea.client);
		await flipTask(r, r.open.id, task.id);
		await flipTask(r, r.open.id, task.id);
		await bea.next((m) => m.kind === "event");
		expect(bea.eventsOf("task")).toHaveLength(1);
		expect(bea.closeInfo).toBeNull();
		expect(r.t.ctx.warnings.join("\n")).toContain("db down");
	});

	it("an audience lookup that throws what cannot be read loses that event, never the connection or the queue", async () => {
		let calls = 0;
		const r = await bootRealtime({
			hub: {
				wrapAudience: (real) => ({
					...real,
					canReceive: async (userId, event) => {
						if (++calls === 1) throw Object.create(null);
						return real.canReceive(userId, event);
					},
				}),
			},
		});
		const task = await openTask(r);
		const bea = await r.connect(r.bea.client);
		await flipTask(r, r.open.id, task.id);
		await flipTask(r, r.open.id, task.id);
		await bea.next((m) => m.kind === "event");
		expect(bea.eventsOf("task")).toHaveLength(1);
		expect(bea.closeInfo).toBeNull();
		expect(r.t.ctx.warnings.join("\n")).toContain(UNREADABLE);
	});

	const revoked = () => {
		const p = Proxy.revocable({}, {});
		p.revoke();
		return p.proxy;
	};
	it.each([
		["a null-prototype object", () => Object.create(null)],
		["a revoked proxy", revoked],
	])(
		"a module policy that throws %s loses that event; the next one arrives",
		async (_, value) => {
			const r = await bootRealtime();
			const task = await openTask(r);
			const bea = await r.connect(r.bea.client);
			let thrown = 0;
			// Only while asked about Bea receiving: the move itself is the admin's.
			const policy: Policy = async (q, next) => {
				if (
					q.actor.kind === "user" &&
					q.actor.userId === r.bea.user.id &&
					thrown++ === 0
				)
					throw value();
				return next();
			};
			await r.t.extensions.activate(sampleExtension({ parts: { policy } }));
			await flipTask(r, r.open.id, task.id);
			await flipTask(r, r.open.id, task.id);
			await bea.next((m) => m.kind === "event" && m.event.type === "task");
			expect(thrown).toBeGreaterThan(1);
			expect(bea.eventsOf("task")).toHaveLength(1);
			expect(bea.closeInfo).toBeNull();
			expect(r.t.ctx.warnings.join("\n")).toContain(UNREADABLE);
			await r.t.extensions.deactivate();
		},
	);

	it("after the socket closes nothing is queued for it", async () => {
		const r = await bootRealtime();
		const task = await openTask(r);
		const bea = await r.connect(r.bea.client);
		bea.close();
		await bea.closed();
		await flipTask(r, r.open.id, task.id);
		expect(r.rt.hub.size()).toBe(0);
	});

	it("observes every published item synchronously, before any delivery is queued", async () => {
		const calls: string[] = [];
		const r = await bootRealtime({
			hub: {
				wrapAudience: (real) => ({
					...real,
					observe: (event) => {
						calls.push(`observe:${event.type}`);
						real.observe(event);
					},
					canReceive: async (userId, event) => {
						calls.push(`can:${event.type}`);
						return real.canReceive(userId, event);
					},
				}),
			},
		});
		await r.connect(r.bea.client);
		calls.length = 0;
		const base = { workspaceId: r.ws.id, actorId: null, at: 1 };
		r.t.ctx.bus.publish([
			{ event: { type: "members", ...base } },
			{ event: { type: "labels", ...base } },
		]);
		expect(calls).toEqual(["observe:members", "observe:labels"]);
		await waitUntil(() => calls.includes("can:labels"));
	});
});
