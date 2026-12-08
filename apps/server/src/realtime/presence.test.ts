import { removeMember, setProjectAccess } from "@cactusdeck/pulso-core";
import { HEARTBEAT_MS, type LiveEvent } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { bootRealtime, type TestSocket, waitUntil } from "../testing/realtime";

const presenceOf = (s: TestSocket) =>
	s.events().filter((e) => e.type === "presence");
const lastPeople = (s: TestSocket) => {
	const all = presenceOf(s);
	const last = all[all.length - 1];
	return last?.type === "presence" ? last.people.map((p) => p.userId) : null;
};

describe("presence over the socket", () => {
	it("entering a scope sends the newcomer its snapshot and tells the others", async () => {
		const r = await bootRealtime();
		const ana = await r.connect(r.ana);
		const bea = await r.connect(r.bea.client);
		ana.send({ kind: "here", scopes: [{ projectId: r.open.id }] });
		await waitUntil(() => lastPeople(ana)?.length === 1);
		bea.send({ kind: "here", scopes: [{ projectId: r.open.id }] });
		await waitUntil(() => lastPeople(bea)?.length === 2);
		await waitUntil(() => lastPeople(ana)?.length === 2);
		expect(lastPeople(ana)?.sort()).toEqual(
			[r.bea.user.id, r.admin.userId].sort(),
		);
		const first = presenceOf(ana)[0];
		expect(first).toMatchObject({ scope: { projectId: r.open.id } });
	});

	it("closing the socket takes the person out and the others see it", async () => {
		const r = await bootRealtime();
		const ana = await r.connect(r.ana);
		const bea = await r.connect(r.bea.client);
		ana.send({ kind: "here", scopes: [{ projectId: r.open.id }] });
		bea.send({ kind: "here", scopes: [{ projectId: r.open.id }] });
		await waitUntil(() => lastPeople(ana)?.length === 2);
		bea.close();
		await waitUntil(() => lastPeople(ana)?.length === 1);
		expect(lastPeople(ana)).toEqual([r.admin.userId]);
	});

	it("a repeated identical here sends nothing; the same person on a second tab sees a snapshot", async () => {
		const r = await bootRealtime();
		const a1 = await r.connect(r.ana);
		const a2 = await r.connect(r.ana);
		const scopes = [{ projectId: r.open.id }];
		a1.send({ kind: "here", scopes });
		await waitUntil(() => presenceOf(a1).length === 1);
		a1.send({ kind: "here", scopes });
		a1.send({ kind: "here", scopes });
		await r.flush(a1);
		expect(presenceOf(a1)).toHaveLength(1);
		a2.send({ kind: "here", scopes });
		await waitUntil(() => presenceOf(a2).length === 1);
		expect(lastPeople(a2)).toEqual([r.admin.userId]);
	});

	it("scopes the person cannot read are dropped silently, readable ones go through", async () => {
		const r = await bootRealtime();
		const bea = await r.connect(r.bea.client);
		bea.send({
			kind: "here",
			scopes: [
				{ projectId: r.secret.id },
				{ taskId: r.secretTask.id },
				{ projectId: "ghost" },
				{ projectId: r.open.id },
			],
		});
		await waitUntil(() => presenceOf(bea).length === 1);
		await r.flush(bea);
		expect(presenceOf(bea)).toHaveLength(1);
		expect(presenceOf(bea)[0]).toMatchObject({
			scope: { projectId: r.open.id },
		});
		expect(JSON.stringify(bea.messages)).not.toContain(r.secret.id);
		expect(bea.closeInfo).toBeNull();
	});

	it("presence of a restricted project is shown only to people who can read it", async () => {
		const r = await bootRealtime();
		const ana = await r.connect(r.ana);
		const bea = await r.connect(r.bea.client);
		ana.send({ kind: "here", scopes: [{ projectId: r.secret.id }] });
		await waitUntil(() => presenceOf(ana).length === 1);
		await r.flush(bea);
		expect(bea.events()).toEqual([]);
	});

	it("a task scope works and reports the people looking at that task", async () => {
		const r = await bootRealtime();
		const ana = await r.connect(r.ana);
		ana.send({ kind: "here", scopes: [{ taskId: r.secretTask.id }] });
		await waitUntil(() => presenceOf(ana).length === 1);
		expect(presenceOf(ana)[0]).toMatchObject({
			scope: { taskId: r.secretTask.id },
		});
	});

	it("more than 4 scopes in one here is not accepted; 4 are", async () => {
		const r = await bootRealtime();
		const ana = await r.connect(r.ana);
		const many = [r.open.id, r.secret.id, "a", "b", "c"].map((projectId) => ({
			projectId,
		}));
		ana.send({ kind: "here", scopes: many });
		await r.flush(ana);
		expect(ana.events()).toEqual([]);
		ana.send({ kind: "here", scopes: many.slice(0, 2) });
		await waitUntil(() => presenceOf(ana).length === 2);
	});

	it("here before watch is ignored", async () => {
		const r = await bootRealtime();
		const ana = await r.connect(r.ana, { watch: false });
		ana.send({ kind: "here", scopes: [{ projectId: r.open.id }] });
		await r.flush(ana);
		expect(ana.events()).toEqual([]);
	});

	it("losing access to a project takes the person out of its presence without closing the socket", async () => {
		const r = await bootRealtime();
		await setProjectAccess(r.t.ctx, r.admin, r.secret.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [r.bea.user.id],
		});
		const ana = await r.connect(r.ana);
		const bea = await r.connect(r.bea.client);
		ana.send({ kind: "here", scopes: [{ projectId: r.secret.id }] });
		bea.send({ kind: "here", scopes: [{ projectId: r.secret.id }] });
		await waitUntil(() => lastPeople(ana)?.length === 2);
		await setProjectAccess(r.t.ctx, r.admin, r.secret.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [],
		});
		await waitUntil(() => lastPeople(ana)?.length === 1);
		expect(lastPeople(ana)).toEqual([r.admin.userId]);
		expect(bea.closeInfo).toBeNull();
	});

	it("a person removed from the workspace leaves the presence lists", async () => {
		const r = await bootRealtime();
		const ana = await r.connect(r.ana);
		const bea = await r.connect(r.bea.client);
		ana.send({ kind: "here", scopes: [{ projectId: r.open.id }] });
		bea.send({ kind: "here", scopes: [{ projectId: r.open.id }] });
		await waitUntil(() => lastPeople(ana)?.length === 2);
		await removeMember(r.t.ctx, r.admin, r.ws.id, r.bea.user.id);
		await waitUntil(() => lastPeople(ana)?.length === 1);
	});

	it("a connection that stops answering is expired and leaves the lists", async () => {
		const r = await bootRealtime();
		const ana = await r.connect(r.ana);
		const bea = await r.connect(r.bea.client, { autoPong: false });
		ana.send({ kind: "here", scopes: [{ projectId: r.open.id }] });
		bea.send({ kind: "here", scopes: [{ projectId: r.open.id }] });
		await waitUntil(() => lastPeople(ana)?.length === 2);
		r.t.ctx.advance(HEARTBEAT_MS);
		r.rt.hub.heartbeat();
		await r.flush(ana);
		r.t.ctx.advance(HEARTBEAT_MS);
		r.rt.hub.heartbeat();
		await waitUntil(() => lastPeople(ana)?.length === 1);
		expect(bea.closeInfo?.code ?? (await bea.closed()).code).toBe(4408);
	});

	it("watching another workspace takes the person out of the old one's presence", async () => {
		const { createWorkspace } = await import("@cactusdeck/pulso-core");
		const r = await bootRealtime();
		const other = await createWorkspace(r.t.ctx, r.admin, { name: "Other" });
		const ana = await r.connect(r.ana);
		const bea = await r.connect(r.bea.client);
		ana.send({ kind: "here", scopes: [{ projectId: r.open.id }] });
		bea.send({ kind: "here", scopes: [{ projectId: r.open.id }] });
		await waitUntil(() => lastPeople(bea)?.length === 2);
		ana.send({ kind: "watch", workspaceId: other.id });
		await waitUntil(() => lastPeople(bea)?.length === 1);
		expect(lastPeople(bea)).toEqual([r.bea.user.id]);
	});

	it("truncates a presence list to the 200 most recent people before sending", async () => {
		const many = Array.from({ length: 250 }, (_, i) => ({
			userId: `u${i}`,
			since: i,
		}));
		const r = await bootRealtime({
			hub: {
				wrapPresence: (real) => ({ ...real, snapshot: () => many }),
			},
		});
		const ana = await r.connect(r.ana);
		ana.send({ kind: "here", scopes: [{ projectId: r.open.id }] });
		await waitUntil(() => presenceOf(ana).length === 1);
		const event = presenceOf(ana)[0] as Extract<
			LiveEvent,
			{ type: "presence" }
		>;
		expect(event.people).toHaveLength(200);
		expect(event.people[0]?.userId).toBe("u50");
		expect(event.people[199]?.userId).toBe("u249");
	});
});
