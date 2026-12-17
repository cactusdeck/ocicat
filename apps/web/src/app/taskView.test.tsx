import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTaskView } from "./taskView";

describe("useTaskView", () => {
	beforeEach(() => {
		document.documentElement.removeAttribute("data-task-view");
	});
	afterEach(() => vi.restoreAllMocks());

	it("defaults to drawer, remembers the choice and sets data-task-view", () => {
		const { result } = renderHook(() => useTaskView());
		expect(result.current.taskView).toBe("drawer");
		expect(document.documentElement.dataset.taskView).toBe("drawer");
		act(() => result.current.setTaskView("modal"));
		expect(result.current.taskView).toBe("modal");
		expect(document.documentElement.dataset.taskView).toBe("modal");
		expect(localStorage.getItem("ocicat.taskView")).toBe("modal");
	});

	it("starts from what this browser remembers, and ignores nonsense", () => {
		localStorage.setItem("ocicat.taskView", "modal");
		const first = renderHook(() => useTaskView());
		expect(first.result.current.taskView).toBe("modal");
		first.unmount();
		localStorage.setItem("ocicat.taskView", "page");
		const second = renderHook(() => useTaskView());
		expect(second.result.current.taskView).toBe("drawer");
	});

	it("survives unavailable storage", () => {
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		const { result } = renderHook(() => useTaskView());
		expect(() => act(() => result.current.setTaskView("modal"))).not.toThrow();
		expect(document.documentElement.dataset.taskView).toBe("modal");
	});
});

describe("public/theme-init.js puts the task view before the first paint", () => {
	const script = readFileSync(
		resolve(import.meta.dirname, "../../public/theme-init.js"),
		"utf8",
	);
	const run = (stored: string | null) => {
		document.documentElement.removeAttribute("data-task-view");
		if (stored) localStorage.setItem("ocicat.taskView", stored);
		new Function(script)();
		return document.documentElement.dataset.taskView;
	};

	it("uses the stored choice", () => expect(run("modal")).toBe("modal"));
	it("falls back to drawer when absent or invalid", () => {
		expect(run(null)).toBe("drawer");
		expect(run("page")).toBe("drawer");
	});
});
