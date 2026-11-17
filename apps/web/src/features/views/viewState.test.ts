import type { TaskFilter, ViewConfig } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { parseView, writeView } from "./viewState";

const DEFAULTS: ViewConfig = {
	layout: "list",
	filter: { conditions: [] },
	sort: { field: "rank", dir: "asc" },
	groupBy: "status",
};
const withFilter = (filter: TaskFilter, over: Partial<ViewConfig> = {}) => ({
	...DEFAULTS,
	...over,
	filter,
});
const params = (query: string) => new URLSearchParams(query);

describe("writeView", () => {
	it("writes nothing when the view is the default one", () => {
		expect(writeView(DEFAULTS, DEFAULTS).toString()).toBe("");
	});

	it("writes the documented format, readable", () => {
		const config = withFilter(
			{
				conditions: [
					{ field: "assignee", op: "is", values: ["me", "u2"] },
					{ field: "priority", op: "is_not", values: ["low"] },
					{ field: "due", op: "is", values: ["overdue"] },
				],
			},
			{ sort: { field: "dueDate", dir: "desc" }, groupBy: "assignee" },
		);
		const query = writeView(config, DEFAULTS);
		expect(query.get("f")).toBe("assignee:me,u2;priority!:low;due:overdue");
		expect(query.get("sort")).toBe("dueDate.desc");
		expect(query.get("group")).toBe("assignee");
		expect(query.has("q")).toBe(false);
	});

	it("keeps the parameters it does not own", () => {
		const keep = params("view=v1&peek=PUL-3&f=old&q=old&sort=x&group=x");
		const query = writeView(
			withFilter({
				conditions: [{ field: "priority", op: "is", values: ["high"] }],
			}),
			DEFAULTS,
			keep,
		);
		expect(query.get("view")).toBe("v1");
		expect(query.get("peek")).toBe("PUL-3");
		expect(query.get("f")).toBe("priority:high");
		expect(query.has("q")).toBe(false);
		expect(query.has("sort")).toBe(false);
		expect(query.has("group")).toBe(false);
	});

	it("writes an explicit empty filter when the default has conditions", () => {
		const defaults = withFilter({
			conditions: [{ field: "priority", op: "is", values: ["high"] }],
			q: "login",
		});
		const query = writeView(DEFAULTS, defaults);
		expect(query.has("f")).toBe(true);
		expect(query.get("f")).toBe("");
		expect(query.get("q")).toBe("");
		expect(writeView(defaults, defaults).toString()).toBe("");
	});
});

describe("parseView", () => {
	it("returns the defaults for an empty query", () => {
		expect(parseView(params(""), DEFAULTS)).toEqual(DEFAULTS);
	});

	it("round-trips ids with - and _, text with spaces and semicolons, and every field", () => {
		const config = withFilter(
			{
				conditions: [
					{ field: "assignee", op: "is", values: ["me", "none", "usr_01-ab"] },
					{ field: "label", op: "is_not", values: ["lbl-9_x"] },
					{ field: "status", op: "is", values: ["p1-s1", "p1-s2"] },
					{ field: "statusCategory", op: "is", values: ["started", "done"] },
					{ field: "priority", op: "is_not", values: ["low", "none"] },
					{ field: "project", op: "is", values: ["p_1"] },
					{ field: "due", op: "is", values: ["this_week", "none"] },
				],
				q: "arreglar; el login: ya, 100% listo",
			},
			{ sort: { field: "updatedAt", dir: "desc" }, groupBy: "priority" },
		);
		const text = writeView(config, DEFAULTS).toString();
		expect(parseView(new URLSearchParams(text), DEFAULTS)).toEqual(config);
	});

	it("round-trips values that hold the separators themselves", () => {
		const config = withFilter({
			conditions: [
				{
					field: "assignee",
					op: "is",
					values: ["a,b", "c;d", "e:f", "g!h", "100%"],
				},
			],
		});
		const text = writeView(config, DEFAULTS).toString();
		expect(parseView(new URLSearchParams(text), DEFAULTS)).toEqual(config);
	});

	it("ignores garbage and never throws", () => {
		const bad = [
			"f=zzz",
			"f=;;;",
			"f=:::",
			"f=nofield:x",
			"f=priority:",
			"f=priority:urgent2",
			"f=due:someday",
			"f=statusCategory:paused",
			"f=%E0%A4%A",
			"sort=nope",
			"sort=title.sideways",
			"sort=.asc",
			"group=nope",
			"q=",
		];
		for (const query of bad) {
			expect(() => parseView(params(query), DEFAULTS)).not.toThrow();
			expect(parseView(params(query), DEFAULTS)).toEqual(DEFAULTS);
		}
	});

	it("keeps the valid conditions and drops the rest", () => {
		const config = parseView(
			params("f=zzz;priority:high;priority!:low;due:never;assignee:me,"),
			DEFAULTS,
		);
		// Each field only once: the first one wins.
		expect(config.filter.conditions).toEqual([
			{ field: "priority", op: "is", values: ["high"] },
			{ field: "assignee", op: "is", values: ["me"] },
		]);
	});

	it("drops repeated values and caps conditions and values at the server's limits", () => {
		expect(
			parseView(params("f=assignee:u1,u1,u2"), DEFAULTS).filter.conditions[0]
				?.values,
		).toEqual(["u1", "u2"]);
		const many = Array.from({ length: 80 }, (_, i) => `u${i}`).join(",");
		expect(
			parseView(params(`f=assignee:${many}`), DEFAULTS).filter.conditions[0]
				?.values,
		).toHaveLength(50);
		const q = "x".repeat(300);
		expect(parseView(params(`q=${q}`), DEFAULTS).filter.q).toHaveLength(200);
	});

	it("reads an explicit empty f as 'no filters' even when the default has some", () => {
		const defaults = withFilter({
			conditions: [{ field: "priority", op: "is", values: ["high"] }],
			q: "login",
		});
		expect(parseView(params(""), defaults)).toEqual(defaults);
		const cleared = parseView(params("f=&q="), defaults);
		expect(cleared.filter).toEqual({ conditions: [] });
	});

	it("never changes the layout (it lives in the route)", () => {
		expect(parseView(params("layout=board"), DEFAULTS).layout).toBe("list");
	});

	it("ignores an invalid f when the default has filters: only a present and empty f clears them", () => {
		const defaults = withFilter({
			conditions: [{ field: "priority", op: "is", values: ["high"] }],
		});
		expect(parseView(params("f=zzz"), defaults)).toEqual(defaults);
		expect(parseView(params("f=;;;"), defaults)).toEqual(defaults);
		expect(parseView(params("f="), defaults).filter.conditions).toEqual([]);
	});
});

describe("lanes in the address", () => {
	const BOARD: ViewConfig = { ...DEFAULTS, layout: "board" };

	it("reads lanes=assignee and lanes=epic on a board, and nothing for 'none' or garbage", () => {
		expect(parseView(params("lanes=assignee"), BOARD).lanes).toBe("assignee");
		expect(parseView(params("lanes=epic"), BOARD).lanes).toBe("epic");
		// No lanes is the default and is left out, as views saved before lanes are.
		expect(parseView(params("lanes=none"), BOARD)).toEqual(BOARD);
		expect(parseView(params("lanes=people"), BOARD)).toEqual(BOARD);
		expect("lanes" in parseView(params(""), BOARD)).toBe(false);
	});

	it("a list has no lanes: the parameter is ignored there", () => {
		expect(parseView(params("lanes=assignee"), DEFAULTS)).toEqual(DEFAULTS);
	});

	it("writes lanes only when they differ from the default, and drops a stale one", () => {
		expect(writeView({ ...BOARD, lanes: "epic" }, BOARD).get("lanes")).toBe(
			"epic",
		);
		expect(writeView({ ...BOARD, lanes: "none" }, BOARD).has("lanes")).toBe(
			false,
		);
		expect(
			writeView(BOARD, BOARD, params("lanes=assignee&view=v1")).toString(),
		).toBe("view=v1");
	});

	it("round-trips", () => {
		const config: ViewConfig = { ...BOARD, lanes: "assignee" };
		expect(parseView(writeView(config, BOARD), BOARD)).toEqual(config);
	});
});
