import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setContentWidth } from "../app/contentWidth";
import { setDensity } from "../app/density";
import { setTaskView } from "../app/taskView";
import { useTheme } from "../app/theme";
import { activateLocale } from "../i18n";
import { readLastWorkspace, writeLastWorkspace } from "./lastWorkspace";

// The browser keeps these across versions: their names are part of the product.
describe("browser storage keys", () => {
	beforeEach(() => {
		localStorage.clear();
		vi.stubGlobal("matchMedia", () => ({
			matches: false,
			media: "(prefers-color-scheme: dark)",
			addEventListener: () => {},
			removeEventListener: () => {},
		}));
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		localStorage.clear();
	});

	it("keeps the theme, locale, density, content width, task view and workspace under ocicat.theme, ocicat.locale, ocicat.density, ocicat.contentWidth, ocicat.taskView and ocicat.workspace", async () => {
		const { result } = renderHook(() => useTheme());
		act(() => result.current.setPref("dark"));
		act(() => setDensity("compact"));
		act(() => setContentWidth("full"));
		act(() => setTaskView("modal"));
		await activateLocale("es");
		writeLastWorkspace("acme");
		expect(
			Object.fromEntries(
				Object.keys(localStorage)
					.sort()
					.map((k) => [k, localStorage.getItem(k)]),
			),
		).toEqual({
			"ocicat.contentWidth": "full",
			"ocicat.density": "compact",
			"ocicat.locale": "es",
			"ocicat.taskView": "modal",
			"ocicat.theme": "dark",
			"ocicat.workspace": "acme",
		});
		expect(readLastWorkspace()).toBe("acme");
	});

	it("theme-init.js reads the theme, density, content width and task view under the same keys before the first paint", () => {
		const init = readFileSync(
			resolve(import.meta.dirname, "../../public/theme-init.js"),
			"utf8",
		);
		const read = [...init.matchAll(/localStorage\.getItem\("([^"]+)"\)/g)].map(
			(m) => m[1],
		);
		expect(read.sort()).toEqual([
			"ocicat.contentWidth",
			"ocicat.density",
			"ocicat.taskView",
			"ocicat.theme",
		]);
	});
});
