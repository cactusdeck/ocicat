import type { ViewConfig } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { sameConfig } from "./viewConfig";

const base: ViewConfig = {
	layout: "list",
	filter: { conditions: [] },
	sort: { field: "rank", dir: "asc" },
	groupBy: "status",
};
const cond = (field: "priority" | "label", values: string[], op = "is") =>
	({ field, op, values }) as ViewConfig["filter"]["conditions"][number];

describe("sameConfig", () => {
	it("is true for equal configs", () => {
		expect(sameConfig(base, structuredClone(base))).toBe(true);
	});

	it("ignores the order of conditions and of the values inside one", () => {
		const a: ViewConfig = {
			...base,
			filter: {
				conditions: [cond("priority", ["high", "low"]), cond("label", ["a"])],
			},
		};
		const b: ViewConfig = {
			...base,
			filter: {
				conditions: [cond("label", ["a"]), cond("priority", ["low", "high"])],
			},
		};
		expect(sameConfig(a, b)).toBe(true);
	});

	it("tells 'is' from 'is not', and other values", () => {
		const a: ViewConfig = {
			...base,
			filter: { conditions: [cond("priority", ["high"])] },
		};
		expect(
			sameConfig(a, {
				...base,
				filter: { conditions: [cond("priority", ["high"], "is_not")] },
			}),
		).toBe(false);
		expect(
			sameConfig(a, {
				...base,
				filter: { conditions: [cond("priority", ["low"])] },
			}),
		).toBe(false);
	});

	it("treats a missing text and an empty one alike, and trims it", () => {
		const withQ = (q?: string): ViewConfig => ({
			...base,
			filter: { conditions: [], ...(q === undefined ? {} : { q }) },
		});
		expect(sameConfig(withQ(), withQ(""))).toBe(true);
		expect(sameConfig(withQ("abc"), withQ(" abc "))).toBe(true);
		expect(sameConfig(withQ("abc"), withQ("abd"))).toBe(false);
	});

	it("compares sort and grouping", () => {
		expect(
			sameConfig(base, { ...base, sort: { field: "priority", dir: "asc" } }),
		).toBe(false);
		expect(
			sameConfig(base, { ...base, sort: { field: "rank", dir: "desc" } }),
		).toBe(false);
		expect(sameConfig(base, { ...base, groupBy: "assignee" })).toBe(false);
	});

	it("compares the layout unless told to ignore it", () => {
		const board: ViewConfig = { ...base, layout: "board" };
		expect(sameConfig(base, board)).toBe(false);
		expect(sameConfig(base, board, { ignoreLayout: true })).toBe(true);
	});
});

describe("sameConfig and lanes", () => {
	const board: ViewConfig = { ...base, layout: "board" };

	it("a view saved before lanes reads as 'none'", () => {
		expect(sameConfig(board, { ...board, lanes: "none" })).toBe(true);
	});

	it("tells lanes apart", () => {
		expect(sameConfig(board, { ...board, lanes: "assignee" })).toBe(false);
		expect(
			sameConfig({ ...board, lanes: "epic" }, { ...board, lanes: "assignee" }),
		).toBe(false);
	});
});
