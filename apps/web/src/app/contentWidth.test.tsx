import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useContentWidth } from "./contentWidth";

describe("useContentWidth", () => {
	beforeEach(() => {
		document.documentElement.removeAttribute("data-content-width");
	});
	afterEach(() => vi.restoreAllMocks());

	it("is contained by default and says so on <html>", () => {
		const { result } = renderHook(() => useContentWidth());
		expect(result.current.contentWidth).toBe("contained");
		expect(document.documentElement.dataset.contentWidth).toBe("contained");
	});

	it("applies at once, on <html> and in storage", () => {
		const { result } = renderHook(() => useContentWidth());
		act(() => result.current.setContentWidth("full"));
		expect(result.current.contentWidth).toBe("full");
		expect(document.documentElement.dataset.contentWidth).toBe("full");
		expect(localStorage.getItem("ocicat.contentWidth")).toBe("full");
	});

	it("starts from what this browser remembers, and ignores nonsense", () => {
		localStorage.setItem("ocicat.contentWidth", "full");
		const first = renderHook(() => useContentWidth());
		expect(first.result.current.contentWidth).toBe("full");
		first.unmount();
		localStorage.setItem("ocicat.contentWidth", "huge");
		const second = renderHook(() => useContentWidth());
		expect(second.result.current.contentWidth).toBe("contained");
	});

	it("survives unavailable storage", () => {
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		const { result } = renderHook(() => useContentWidth());
		expect(() =>
			act(() => result.current.setContentWidth("full")),
		).not.toThrow();
		expect(document.documentElement.dataset.contentWidth).toBe("full");
	});
});

describe("public/theme-init.js puts the content width before the first paint", () => {
	const script = readFileSync(
		resolve(import.meta.dirname, "../../public/theme-init.js"),
		"utf8",
	);
	const run = (stored: string | null) => {
		document.documentElement.removeAttribute("data-content-width");
		if (stored) localStorage.setItem("ocicat.contentWidth", stored);
		new Function(script)();
		return document.documentElement.dataset.contentWidth;
	};

	it("uses the stored width", () => expect(run("full")).toBe("full"));
	it("falls back to contained when absent or invalid", () => {
		expect(run(null)).toBe("contained");
		expect(run("huge")).toBe("contained");
	});
	it("does not throw when storage is blocked", () => {
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		expect(run(null)).toBe("contained");
		vi.restoreAllMocks();
	});
});

describe("tokens.css content width tokens", () => {
	const css = readFileSync(
		resolve(import.meta.dirname, "../styles/tokens.css"),
		"utf8",
	);
	it("full width lifts both column limits; contained keeps 960px and 1120px", () => {
		expect(css).toMatch(/--page-max:\s*960px/);
		expect(css).toMatch(/--page-max-wide:\s*1120px/);
		const full = css.slice(css.indexOf(':root[data-content-width="full"]'));
		expect(full).toMatch(/--page-max:\s*none/);
		expect(full).toMatch(/--page-max-wide:\s*none/);
	});
});
