import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTheme } from "./theme";

type Listener = (e: { matches: boolean }) => void;
function mockSystem(dark: boolean) {
	const listeners = new Set<Listener>();
	const mql = {
		matches: dark,
		media: "(prefers-color-scheme: dark)",
		addEventListener: (_: string, l: Listener) => listeners.add(l),
		removeEventListener: (_: string, l: Listener) => listeners.delete(l),
	};
	vi.stubGlobal("matchMedia", () => mql);
	return (next: boolean) => {
		mql.matches = next;
		for (const l of listeners) l({ matches: next });
	};
}

describe("useTheme", () => {
	beforeEach(() => {
		document.documentElement.removeAttribute("data-theme");
	});
	afterEach(() => vi.unstubAllGlobals());

	it("defaults to 'system' and resolves from the OS", () => {
		mockSystem(true);
		const { result } = renderHook(() => useTheme());
		expect(result.current.pref).toBe("system");
		expect(result.current.resolved).toBe("dark");
		expect(document.documentElement.dataset.theme).toBe("dark");
	});

	it("setPref persists and applies the theme", () => {
		mockSystem(false);
		const { result } = renderHook(() => useTheme());
		act(() => result.current.setPref("dark"));
		expect(result.current.pref).toBe("dark");
		expect(result.current.resolved).toBe("dark");
		expect(document.documentElement.dataset.theme).toBe("dark");
		expect(localStorage.getItem("ocicat.theme")).toBe("dark");
	});

	it("follows the OS only while the preference is 'system'", () => {
		const flip = mockSystem(false);
		const { result } = renderHook(() => useTheme());
		expect(result.current.resolved).toBe("light");
		act(() => flip(true));
		expect(result.current.resolved).toBe("dark");
		act(() => result.current.setPref("light"));
		act(() => flip(false));
		act(() => flip(true));
		expect(result.current.resolved).toBe("light");
		expect(document.documentElement.dataset.theme).toBe("light");
	});

	it("survives unavailable storage", () => {
		mockSystem(false);
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		const { result } = renderHook(() => useTheme());
		expect(() => act(() => result.current.setPref("dark"))).not.toThrow();
		expect(result.current.resolved).toBe("dark");
		vi.restoreAllMocks();
	});
});

describe("public/theme-init.js", () => {
	const root = resolve(import.meta.dirname, "../..");
	const html = readFileSync(resolve(root, "index.html"), "utf8");
	const script = readFileSync(resolve(root, "public/theme-init.js"), "utf8");

	it("is a blocking classic script in <head> (no async, defer or module)", () => {
		const head = /<head>([\s\S]*?)<\/head>/.exec(html)?.[1] ?? "";
		expect(head).toMatch(/<script src="\/theme-init\.js"><\/script>/);
	});

	function run(stored: string | null, systemDark: boolean) {
		document.documentElement.removeAttribute("data-theme");
		if (stored) localStorage.setItem("ocicat.theme", stored);
		mockSystem(systemDark);
		new Function(script)();
		return document.documentElement.dataset.theme;
	}
	afterEach(() => vi.unstubAllGlobals());

	it("exists", () => expect(script).not.toBe(""));
	it("uses the stored preference", () => {
		expect(run("dark", false)).toBe("dark");
	});
	it("falls back to the system when absent or invalid", () => {
		expect(run(null, true)).toBe("dark");
		expect(run("nonsense", false)).toBe("light");
	});
	it("does not throw when storage is blocked", () => {
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		expect(run(null, true)).toBe("dark");
		vi.restoreAllMocks();
	});
});
