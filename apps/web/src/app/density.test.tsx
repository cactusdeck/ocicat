import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DENSITY_METRICS, useDensity } from "./density";

describe("useDensity", () => {
	beforeEach(() => {
		document.documentElement.removeAttribute("data-density");
	});
	afterEach(() => vi.restoreAllMocks());

	it("is comfortable by default and says so on <html>", () => {
		const { result } = renderHook(() => useDensity());
		expect(result.current.density).toBe("comfortable");
		expect(document.documentElement.dataset.density).toBe("comfortable");
	});

	it("applies at once, on <html> and in storage", () => {
		const { result } = renderHook(() => useDensity());
		act(() => result.current.setDensity("compact"));
		expect(result.current.density).toBe("compact");
		expect(document.documentElement.dataset.density).toBe("compact");
		expect(localStorage.getItem("ocicat.density")).toBe("compact");
	});

	it("starts from what this browser remembers, and ignores nonsense", () => {
		localStorage.setItem("ocicat.density", "compact");
		const first = renderHook(() => useDensity());
		expect(first.result.current.density).toBe("compact");
		first.unmount();
		localStorage.setItem("ocicat.density", "tiny");
		const second = renderHook(() => useDensity());
		expect(second.result.current.density).toBe("comfortable");
	});

	it("survives unavailable storage", () => {
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		const { result } = renderHook(() => useDensity());
		expect(() => act(() => result.current.setDensity("compact"))).not.toThrow();
		expect(document.documentElement.dataset.density).toBe("compact");
	});
});

describe("public/theme-init.js puts the density before the first paint", () => {
	const script = readFileSync(
		resolve(import.meta.dirname, "../../public/theme-init.js"),
		"utf8",
	);
	const run = (stored: string | null) => {
		document.documentElement.removeAttribute("data-density");
		if (stored) localStorage.setItem("ocicat.density", stored);
		new Function(script)();
		return document.documentElement.dataset.density;
	};

	it("uses the stored density", () => expect(run("compact")).toBe("compact"));
	it("falls back to comfortable when absent or invalid", () => {
		expect(run(null)).toBe("comfortable");
		expect(run("tiny")).toBe("comfortable");
	});
	it("does not throw when storage is blocked", () => {
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		expect(run(null)).toBe("comfortable");
		vi.restoreAllMocks();
	});
});

/*
 * The heights the browser draws (tokens.css) and the ones the code counts with (the timeline's row
 * window, the board's test layout) are one set of numbers: they must not drift apart.
 */
describe("tokens.css density tokens", () => {
	const css = readFileSync(
		resolve(import.meta.dirname, "../styles/tokens.css"),
		"utf8",
	);
	const block = (selector: string) => {
		const start = css.indexOf(`${selector} {`);
		expect(start, `${selector} is missing`).toBeGreaterThanOrEqual(0);
		const body = css.slice(start, css.indexOf("}", start));
		return Object.fromEntries(
			[...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [
				m[1] as string,
				(m[2] as string).trim(),
			]),
		);
	};
	const px = (value: string | undefined) => {
		const m = /^(\d+)px$/.exec(value ?? "");
		return m ? Number(m[1]) : Number.NaN;
	};

	it.each([
		["comfortable", ":root"],
		["compact", ':root[data-density="compact"]'],
	] as const)("%s matches DENSITY_METRICS", (density, selector) => {
		const tokens = block(selector);
		const metrics = DENSITY_METRICS[density];
		expect(px(tokens["row-h"])).toBe(metrics.rowH);
		expect(px(tokens["card-min-h"])).toBe(metrics.cardMinH);
		expect(px(tokens["card-gap"])).toBe(metrics.cardGap);
		expect(tokens["card-pad"]).toBeDefined();
	});

	it("rows are 40 px comfortable and 32 px compact", () => {
		expect(DENSITY_METRICS.comfortable.rowH).toBe(40);
		expect(DENSITY_METRICS.compact.rowH).toBe(32);
	});

	/*
	 * A list row of an editor holds the small "Mover" button (`--control-h-sm`); the row's own
	 * padding and its 1 px line above must leave it inside `--row-h`, or the row grows past the
	 * token (36 px in compact before this check) and `contain-intrinsic-size` guesses short.
	 */
	it.each([
		["comfortable", ":root"],
		["compact", ':root[data-density="compact"]'],
	] as const)(
		"%s: the row's padding leaves room for the small button",
		(density, selector) => {
			const tokens = { ...block(":root"), ...block(selector) };
			const button = px(tokens["control-h-sm"]);
			const pad = px(tokens["row-pad-y"]);
			expect(button).toBe(28);
			expect(button + 2 * pad + 1).toBeLessThanOrEqual(
				DENSITY_METRICS[density].rowH,
			);
		},
	);

	it("does not redefine the spacing scale", () => {
		expect(block(':root[data-density="compact"]')).not.toHaveProperty(
			"space-1",
		);
		expect(css).not.toMatch(/data-density[^{]*\{[^}]*--space-/);
	});
});
