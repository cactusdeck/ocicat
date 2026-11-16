import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRecentSessions, MAX_RECENT_TOOLS } from "./recent";

let clock = 1_000_000;
const now = () => clock;
beforeEach(() => {
	vi.useFakeTimers();
	clock = 1_000_000;
});
afterEach(() => {
	vi.useRealTimers();
});

const make = (over: { maxPeople?: number } = {}) => {
	const changes: { userId: string; workspaceId: string; at: number }[] = [];
	const recent = createRecentSessions({
		onChange: (userId, workspaceId, at) =>
			changes.push({ userId, workspaceId, at }),
		now,
		...over,
	});
	return { recent, changes };
};

describe("recent MCP sessions", () => {
	it("remembers client, start, last call and the distinct tools used, newest session first", () => {
		const { recent } = make();
		recent.started("u1", "w1", "s1", "Claude Code");
		clock += 1_000;
		recent.called("u1", "w1", "s1", "list_projects");
		clock += 1_000;
		recent.called("u1", "w1", "s1", "get_issue");
		recent.called("u1", "w1", "s1", "list_projects");
		clock += 1_000;
		recent.started("u1", "w1", "s2", null);
		expect(recent.list("u1", "w1")).toEqual([
			{
				id: "s2",
				clientName: null,
				startedAt: 1_003_000,
				lastCallAt: null,
				tools: [],
			},
			{
				id: "s1",
				clientName: "Claude Code",
				startedAt: 1_000_000,
				lastCallAt: 1_002_000,
				tools: ["list_projects", "get_issue"],
			},
		]);
	});

	it("is per person and per workspace", () => {
		const { recent } = make();
		recent.started("u1", "w1", "s1", "A");
		recent.started("u1", "w2", "s2", "B");
		recent.started("u2", "w1", "s3", "C");
		expect(recent.list("u1", "w1").map((s) => s.id)).toEqual(["s1"]);
		expect(recent.list("u1", "w2").map((s) => s.id)).toEqual(["s2"]);
		expect(recent.list("u2", "w1").map((s) => s.id)).toEqual(["s3"]);
		expect(recent.list("u3", "w1")).toEqual([]);
	});

	it("a later call can fill in the client name; a call for a session never seen starts it", () => {
		const { recent } = make();
		recent.started("u1", "w1", "s1", null);
		recent.started("u1", "w1", "s1", "Cursor");
		clock += 10;
		recent.called("u1", "w1", "ghost", "get_issue");
		expect(recent.list("u1", "w1").map((s) => [s.id, s.clientName])).toEqual([
			["ghost", null],
			["s1", "Cursor"],
		]);
	});

	it("is bounded: 10 sessions per person (the least recently active goes), 30 tools per session, 500 people", () => {
		const { recent } = make();
		for (let i = 0; i < 12; i++) {
			clock += 10;
			recent.started("u1", "w1", `s${i}`, null);
		}
		const ids = recent.list("u1", "w1").map((s) => s.id);
		expect(ids).toHaveLength(10);
		expect(ids).not.toContain("s0");
		expect(ids).not.toContain("s1");
		for (let i = 0; i < MAX_RECENT_TOOLS + 5; i++)
			recent.called("u1", "w1", "s11", `tool_${i}`);
		expect(recent.list("u1", "w1")[0]?.tools).toHaveLength(MAX_RECENT_TOOLS);
		const small = make({ maxPeople: 3 }).recent;
		for (const u of ["a", "b", "c", "d"]) {
			clock += 10;
			small.started(u, "w", "s", null);
		}
		expect(small.list("a", "w")).toEqual([]);
		expect(small.list("d", "w")).toHaveLength(1);
	});

	it("forgets sessions with no activity for a day", () => {
		const { recent } = make();
		recent.started("u1", "w1", "old", null);
		clock += 24 * 3_600_000 + 1;
		recent.started("u1", "w1", "fresh", null);
		expect(recent.list("u1", "w1").map((s) => s.id)).toEqual(["fresh"]);
	});

	it("announces changes to that person only, at most once a second, and always settles on the last one", () => {
		const { recent, changes } = make();
		recent.started("u1", "w1", "s1", "A");
		expect(changes).toEqual([
			{ userId: "u1", workspaceId: "w1", at: 1_000_000 },
		]);
		clock += 100;
		recent.called("u1", "w1", "s1", "get_issue");
		recent.called("u1", "w1", "s1", "list_projects");
		expect(changes).toHaveLength(1);
		clock += 900;
		vi.advanceTimersByTime(900);
		expect(changes).toHaveLength(2);
		expect(changes[1]).toMatchObject({ userId: "u1", at: 1_001_000 });
		// Another person is not held back by the first.
		recent.started("u2", "w1", "s9", null);
		expect(changes.at(-1)?.userId).toBe("u2");
		vi.advanceTimersByTime(5_000);
		expect(changes).toHaveLength(3);
	});

	it("carries nothing but ids and times in the announcement", () => {
		const { recent, changes } = make();
		recent.started("u1", "w1", "s1", "Secret client name");
		expect(JSON.stringify(changes)).not.toContain("Secret");
	});

	it("forgets who it announced once that no longer limits anything", () => {
		const { recent } = make();
		recent.started("u1", "w1", "s1", "A");
		recent.started("u2", "w1", "s2", "B");
		recent.started("u3", "w1", "s3", "C");
		expect(recent.bookkeeping()).toBe(3);
		clock += 5_000;
		recent.started("u4", "w1", "s4", "D");
		expect(recent.bookkeeping()).toBe(1);
	});
});
