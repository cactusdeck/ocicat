import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "./en";
import es from "./es";
import { activateLocale, detectLocale, t } from "./index";

describe("t", () => {
	beforeEach(async () => {
		await activateLocale("es");
	});

	it("translates a key in Spanish and English", async () => {
		expect(t("auth.login.title")).toBe(es["auth.login.title"]);
		await activateLocale("en");
		expect(t("auth.login.title")).toBe(en["auth.login.title"]);
		expect(es["auth.login.title"]).not.toBe(en["auth.login.title"]);
	});

	it("interpolates {name} variables", async () => {
		await activateLocale("en");
		expect(t("home.greeting", { name: "Ana" })).toBe("Hello, Ana");
		await activateLocale("es");
		expect(t("home.greeting", { name: "Ana" })).toBe("Hola, Ana");
	});

	it("leaves unknown placeholders untouched", () => {
		expect(t("home.greeting")).toBe("Hola, {name}");
	});

	it("keeps <html lang> and localStorage in sync", async () => {
		await activateLocale("en");
		expect(document.documentElement.lang).toBe("en");
		expect(localStorage.getItem("ocicat.locale")).toBe("en");
	});
});

describe("dictionaries", () => {
	it("have exactly the same keys", () => {
		expect(Object.keys(en).sort()).toEqual(Object.keys(es).sort());
	});

	it("have no empty values and the same placeholders", () => {
		const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
		for (const key of Object.keys(es) as (keyof typeof es)[]) {
			expect(en[key], key).not.toBe("");
			expect(placeholders(en[key]), key).toEqual(placeholders(es[key]));
		}
	});

	it("fails to type-check when en.ts misses a key", () => {
		// Enforced by tsc: en.ts is typed Record<keyof typeof es, string>.
		// @ts-expect-error a dictionary without every key is not a valid English dictionary
		const incomplete: Record<keyof typeof es, string> = { "app.name": "x" };
		expect(incomplete).toBeDefined();
	});
});

describe("detectLocale", () => {
	const nav = (language: string) => ({ language });

	it("prefers the profile locale", () => {
		localStorage.setItem("ocicat.locale", "en");
		expect(detectLocale("es", nav("en-US"))).toBe("es");
	});

	it("then the stored one", () => {
		localStorage.setItem("ocicat.locale", "en");
		expect(detectLocale(undefined, nav("es-AR"))).toBe("en");
	});

	it("then the browser: es-* is Spanish, anything else English", () => {
		expect(detectLocale(undefined, nav("es-CO"))).toBe("es");
		expect(detectLocale(undefined, nav("fr-FR"))).toBe("en");
	});

	it("ignores a corrupt stored value", () => {
		localStorage.setItem("ocicat.locale", "xx");
		expect(detectLocale(undefined, nav("es"))).toBe("es");
	});
});

describe("activateLocale", () => {
	beforeEach(async () => {
		localStorage.clear();
		await activateLocale("es", { persist: false });
	});

	it("does not persist a merely detected locale", async () => {
		await activateLocale("en", { persist: false });
		expect(document.documentElement.lang).toBe("en");
		expect(localStorage.getItem("ocicat.locale")).toBeNull();
	});

	it("last call wins when activations overlap", async () => {
		const slow = activateLocale("en");
		const fast = activateLocale("es");
		await Promise.all([slow, fast]);
		expect(t("auth.login.title")).toBe(es["auth.login.title"]);
		expect(document.documentElement.lang).toBe("es");
		expect(localStorage.getItem("ocicat.locale")).toBe("es");
	});
});

describe("when a dictionary fails to load", () => {
	afterEach(() => {
		vi.doUnmock("./en");
		vi.resetModules();
	});

	it("keeps the current locale and rejects", async () => {
		vi.resetModules();
		vi.doMock("./en", () => {
			throw new Error("chunk failed");
		});
		const mod = await import("./index");
		await mod.activateLocale("es");
		await expect(mod.activateLocale("en")).rejects.toThrow();
		expect(document.documentElement.lang).toBe("es");
		expect(mod.t("auth.login.title")).toBe(es["auth.login.title"]);
	});

	it("activateInitialLocale falls back to the other dictionary", async () => {
		vi.resetModules();
		vi.doMock("./en", () => {
			throw new Error("chunk failed");
		});
		const mod = await import("./index");
		Object.defineProperty(navigator, "language", {
			value: "en-US",
			configurable: true,
		});
		await expect(mod.activateInitialLocale()).resolves.toBe(true);
		expect(document.documentElement.lang).toBe("es");
		Reflect.deleteProperty(navigator, "language");
	});
});

describe("accessible names of buttons that name their target", () => {
	// A button whose visible text is "Move up" and whose aria-label is "Move To do up" fails WCAG 2.5.3
	// (label in name): the visible text must appear, in order, in the label.
	const pairs = [
		["statuses.up", "statuses.upOf"],
		["statuses.down", "statuses.downOf"],
		["fields.up", "fields.upOf"],
		["fields.down", "fields.downOf"],
	] as const;

	it.each(["es", "en"] as const)(
		"starts with the visible text in %s",
		(lang) => {
			const dictionary = { es, en }[lang];
			for (const [visible, label] of pairs) {
				expect(dictionary[label].startsWith(dictionary[visible])).toBe(true);
			}
		},
	);
});
