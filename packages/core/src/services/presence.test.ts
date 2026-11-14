import { PRESENCE_TTL_MS } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { createPresence } from "./presence";

const clock = () => {
	let t = 1_000;
	return {
		now: () => t,
		advance: (ms: number) => {
			t += ms;
		},
	};
};
const P1 = { projectId: "p1" };
const P2 = { projectId: "p2" };
const T1 = { taskId: "t1" };

describe("presence", () => {
	it("two tabs of one person are one entry; it leaves with the last tab", () => {
		const c = clock();
		const pr = createPresence(c.now);
		expect(pr.here("c1", "ana", [P1])).toEqual([
			{ scope: P1, changed: true, entered: true },
		]);
		c.advance(5);
		// second tab: the scope's people do not change, but the tab entered it
		expect(pr.here("c2", "ana", [P1])).toEqual([
			{ scope: P1, changed: false, entered: true },
		]);
		expect(pr.snapshot(P1)).toEqual([{ userId: "ana", since: 1_000 }]);
		expect(pr.leave("c1")).toEqual([]);
		expect(pr.snapshot(P1)).toEqual([{ userId: "ana", since: 1_000 }]);
		expect(pr.leave("c2")).toEqual([
			{ scope: P1, changed: true, entered: false },
		]);
		expect(pr.snapshot(P1)).toEqual([]);
	});

	it("a repeated identical here emits nothing but renews the expiry", () => {
		const c = clock();
		const pr = createPresence(c.now);
		pr.here("c1", "ana", [P1]);
		c.advance(PRESENCE_TTL_MS - 1);
		expect(pr.here("c1", "ana", [P1])).toEqual([]);
		c.advance(PRESENCE_TTL_MS - 1);
		expect(pr.sweep()).toEqual([]);
		expect(pr.snapshot(P1)).toHaveLength(1);
	});

	it("here replaces the scopes of that connection and reports both sides", () => {
		const pr = createPresence(clock().now);
		pr.here("c1", "ana", [P1]);
		const changes = pr.here("c1", "ana", [P2, T1]);
		expect(changes).toEqual(
			expect.arrayContaining([
				{ scope: P1, changed: true, entered: false },
				{ scope: P2, changed: true, entered: true },
				{ scope: T1, changed: true, entered: true },
			]),
		);
		expect(changes).toHaveLength(3);
		expect(pr.snapshot(P1)).toEqual([]);
		expect(pr.snapshot(T1)).toHaveLength(1);
	});

	it("deduplicates repeated scopes and keeps at most 4 distinct", () => {
		const pr = createPresence(clock().now);
		const changes = pr.here("c1", "ana", [P1, P1, { projectId: "p1" }]);
		expect(changes).toHaveLength(1);
		const many = pr.here("c2", "bob", [
			{ projectId: "a" },
			{ projectId: "b" },
			{ projectId: "c" },
			{ projectId: "d" },
			{ projectId: "e" },
		]);
		expect(many).toHaveLength(4);
		expect(pr.snapshot({ projectId: "e" })).toEqual([]);
	});

	it("expires entries after PRESENCE_TTL_MS without renewal and reports them", () => {
		const c = clock();
		const pr = createPresence(c.now);
		pr.here("c1", "ana", [P1]);
		c.advance(PRESENCE_TTL_MS - 1);
		pr.here("c2", "bob", [P1]);
		expect(pr.sweep()).toEqual([]);
		c.advance(2);
		expect(pr.sweep()).toEqual([{ scope: P1, changed: true, entered: false }]);
		expect(pr.snapshot(P1).map((p) => p.userId)).toEqual(["bob"]);
	});

	it("touch (pong) renews the expiry of a connection", () => {
		const c = clock();
		const pr = createPresence(c.now);
		pr.here("c1", "ana", [P1]);
		c.advance(PRESENCE_TTL_MS - 1);
		pr.touch("c1");
		c.advance(PRESENCE_TTL_MS - 1);
		expect(pr.sweep()).toEqual([]);
		c.advance(2);
		expect(pr.sweep()).toHaveLength(1);
	});

	it("revoke removes a person from some or all scopes, on every tab", () => {
		const pr = createPresence(clock().now);
		pr.here("c1", "ana", [P1, T1]);
		pr.here("c2", "ana", [P1]);
		pr.here("c3", "bob", [P1]);
		expect(pr.scopesOf("ana")).toEqual(expect.arrayContaining([P1, T1]));
		expect(pr.revoke("ana", [P1])).toEqual([
			{ scope: P1, changed: true, entered: false },
		]);
		expect(pr.snapshot(P1).map((p) => p.userId)).toEqual(["bob"]);
		expect(pr.snapshot(T1)).toHaveLength(1);
		expect(pr.revoke("ana")).toEqual([
			{ scope: T1, changed: true, entered: false },
		]);
		expect(pr.scopesOf("ana")).toEqual([]);
		// the connection stays alive: a later here works again
		expect(pr.here("c1", "ana", [P1])).toHaveLength(1);
	});

	it("after a revoke the same here again enters the scope again (the hub decides whether it may)", () => {
		const pr = createPresence(clock().now);
		pr.here("c1", "ana", [P1]);
		pr.revoke("ana", [P1]);
		expect(pr.snapshot(P1)).toEqual([]);
		expect(pr.here("c1", "ana", [P1])).toEqual([
			{ scope: P1, changed: true, entered: true },
		]);
		expect(pr.snapshot(P1)).toHaveLength(1);
		// and the repeat of that one is quiet again
		expect(pr.here("c1", "ana", [P1])).toEqual([]);
	});

	it("caps the snapshot at the 200 most recent people", () => {
		const c = clock();
		const pr = createPresence(c.now);
		for (let i = 0; i < 250; i++) {
			c.advance(1);
			pr.here(`c${i}`, `u${i}`, [P1]);
		}
		const snap = pr.snapshot(P1);
		expect(snap).toHaveLength(200);
		expect(snap.some((p) => p.userId === "u49")).toBe(false);
		expect(snap.some((p) => p.userId === "u50")).toBe(true);
		expect(snap.some((p) => p.userId === "u249")).toBe(true);
	});

	it("forgets everything of a connection that leaves (no growth)", () => {
		const pr = createPresence(clock().now);
		for (let i = 0; i < 50; i++) {
			pr.here(`c${i}`, `u${i}`, [{ projectId: `p${i}` }, { taskId: `t${i}` }]);
			pr.leave(`c${i}`);
		}
		expect(pr.size()).toEqual({ connections: 0, scopes: 0 });
	});

	it("leave of an unknown connection is a no-op", () => {
		expect(createPresence(clock().now).leave("nope")).toEqual([]);
	});
});
