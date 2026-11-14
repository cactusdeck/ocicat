import type { ViewConfig } from "@cactusdeck/pulso-shared";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import {
	MemoryRouter,
	useLocation,
	useNavigate,
	useNavigationType,
} from "react-router";
import { describe, expect, it } from "vitest";
import { useViewState } from "./viewState";

const DEFAULTS: ViewConfig = {
	layout: "list",
	filter: { conditions: [] },
	sort: { field: "rank", dir: "asc" },
	groupBy: "status",
};

function setup(initial = "/w/acme/p/PUL", options = {}) {
	const wrapper = ({ children }: { children: ReactNode }) => (
		<MemoryRouter initialEntries={[initial]}>{children}</MemoryRouter>
	);
	return renderHook(
		() => ({
			view: useViewState(DEFAULTS, options),
			location: useLocation(),
			type: useNavigationType(),
			navigate: useNavigate(),
		}),
		{ wrapper },
	);
}

const high = {
	conditions: [
		{ field: "priority" as const, op: "is" as const, values: ["high"] },
	],
};

describe("useViewState", () => {
	it("starts as the default view", () => {
		const { result } = setup();
		expect(result.current.view.isDefault).toBe(true);
		expect(result.current.view.config).toEqual(DEFAULTS);
	});

	it("a filter change adds a history entry, so Back undoes it", () => {
		const { result } = setup();
		act(() => result.current.view.setFilter(high));
		expect(result.current.type).toBe("PUSH");
		expect(result.current.location.search).toBe("?f=priority%3Ahigh");
		expect(result.current.view.isDefault).toBe(false);
		act(() => result.current.navigate(-1));
		expect(result.current.location.search).toBe("");
		expect(result.current.view.config.filter.conditions).toEqual([]);
	});

	it("the text replaces the entry instead of adding one per keystroke", () => {
		const { result } = setup();
		act(() => result.current.view.setFilter(high));
		act(() => result.current.view.setFilter({ ...high, q: "log" }));
		expect(result.current.type).toBe("REPLACE");
		act(() => result.current.view.setFilter({ ...high, q: "login" }));
		expect(result.current.location.search).toContain("q=login");
		// Only the filter added an entry: one Back leaves it all.
		act(() => result.current.navigate(-1));
		expect(result.current.location.search).toBe("");
	});

	it("keeps view and peek while the filter changes, and clears only the filter", () => {
		const { result } = setup(
			"/w/acme/p/PUL?view=v9&peek=PUL-3&sort=title.desc",
		);
		act(() => result.current.view.setFilter(high));
		const params = new URLSearchParams(result.current.location.search);
		expect(params.get("view")).toBe("v9");
		expect(params.get("peek")).toBe("PUL-3");
		act(() => result.current.view.clear());
		const after = new URLSearchParams(result.current.location.search);
		expect(after.has("f")).toBe(false);
		expect(after.get("sort")).toBe("title.desc");
		expect(after.get("view")).toBe("v9");
	});

	it("sort and group go to the address and back", () => {
		const { result } = setup();
		act(() => result.current.view.setSort({ field: "dueDate", dir: "desc" }));
		act(() => result.current.view.setGroupBy("assignee"));
		expect(result.current.view.config).toMatchObject({
			sort: { field: "dueDate", dir: "desc" },
			groupBy: "assignee",
		});
		act(() => result.current.view.setSort({ field: "rank", dir: "asc" }));
		expect(
			new URLSearchParams(result.current.location.search).has("sort"),
		).toBe(false);
	});

	it("setLayout goes to the other layout's route with the query along", () => {
		const { result } = setup("/w/acme/p/PUL?f=priority:high", {
			layoutPath: (layout: string) => `/w/acme/p/PUL/${layout}`,
		});
		act(() => result.current.view.setLayout("board"));
		expect(result.current.location.pathname).toBe("/w/acme/p/PUL/board");
		expect(result.current.location.search).toBe("?f=priority%3Ahigh");
	});

	it("keeps a stable config object while the address does not change", () => {
		const { result, rerender } = setup();
		const first = result.current.view.config;
		rerender();
		expect(result.current.view.config).toBe(first);
	});

	it("setFilter takes an updater, and two in the same tick both apply", () => {
		const { result } = setup();
		act(() => {
			result.current.view.setFilter((f) => ({
				...f,
				conditions: [...f.conditions, ...high.conditions],
			}));
			result.current.view.setFilter((f) => ({
				...f,
				conditions: [
					...f.conditions,
					{ field: "label" as const, op: "is" as const, values: ["none"] },
				],
			}));
		});
		expect(new URLSearchParams(result.current.location.search).get("f")).toBe(
			"priority:high;label:none",
		);
	});

	describe("saved views", () => {
		const board: ViewConfig = { ...DEFAULTS, layout: "board", filter: high };

		it("reads the view the address names", () => {
			expect(
				setup("/w/acme/p/PUL/list?view=v1").result.current.view.viewId,
			).toBe("v1");
			expect(setup().result.current.view.viewId).toBeNull();
		});

		it("open goes to the config, names the view, and drops what was there (the panel too)", () => {
			const { result } = setup(
				"/w/acme/p/PUL/list?q=old&peek=PUL-1&sort=title.asc",
			);
			act(() => result.current.view.open({ ...DEFAULTS, filter: high }, "v1"));
			const search = new URLSearchParams(result.current.location.search);
			expect(search.get("view")).toBe("v1");
			expect(search.get("f")).toBe("priority:high");
			expect(search.has("q")).toBe(false);
			expect(search.has("sort")).toBe(false);
			expect(search.has("peek")).toBe(false);
			expect(result.current.type).toBe("PUSH");
		});

		it("open moves to the other layout's route when it differs, and replace replaces", () => {
			const { result } = setup("/w/acme/p/PUL/list", {
				layoutPath: (layout: string) => `/w/acme/p/PUL/${layout}`,
			});
			act(() => result.current.view.open(board, "v2", { replace: true }));
			expect(result.current.location.pathname).toBe("/w/acme/p/PUL/board");
			expect(result.current.location.search).toBe("?view=v2&f=priority%3Ahigh");
			expect(result.current.type).toBe("REPLACE");
		});

		it("stays where it is when there is no route for the layout", () => {
			const { result } = setup("/w/acme/tasks");
			act(() => result.current.view.open(board, "v2"));
			expect(result.current.location.pathname).toBe("/w/acme/tasks");
		});

		it("setViewId replaces the entry and keeps the rest of the address", () => {
			const { result } = setup("/w/acme/p/PUL/list?f=priority:high&view=v1");
			act(() => result.current.view.setViewId(null));
			expect(result.current.location.search).toBe("?f=priority%3Ahigh");
			expect(result.current.type).toBe("REPLACE");
			act(() => result.current.view.setViewId("v3"));
			expect(
				new URLSearchParams(result.current.location.search).get("view"),
			).toBe("v3");
		});
	});
});
