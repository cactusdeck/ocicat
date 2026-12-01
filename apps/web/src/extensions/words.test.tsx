import type { InstanceDTO } from "@cactusdeck/pulso-shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activateLocale } from "../i18n";
import { makeInstance } from "../testing/fixtures";
import { renderApp } from "../testing/render";
import { loadExtension, setChunkImporterForTests } from "./loader";
import { extensionState, type WebHost, type WebParts } from "./registry";

const CHUNK = "/ext/sample/0123456789ab/main.js";
const instance = (): InstanceDTO =>
	makeInstance({ extension: { id: "sample", version: "1.0.0", web: CHUNK } });

type Words = Record<string, string>;
const ES: Words = {
	"ext.sample.notes": "Notas",
	"ext.sample.onlySpanish": "Solo en español",
};
const EN: Words = { "ext.sample.notes": "Notes" };

/** A promise the test settles by hand. */
function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

/**
 * A neutral module whose words come one language at a time (each a function), with a project tab
 * whose label records, on every paint, the page's language and the text it showed.
 */
function lazyWordsModule(
	es: () => Promise<Words>,
	en: () => Promise<Words>,
	/** Runs inside `register`, before it answers (a language switch that starts meanwhile). */
	onRegister?: () => void,
) {
	const painted: Array<[string, string]> = [];
	let host: WebHost | null = null;
	const register = vi.fn(async (h: WebHost): Promise<WebParts> => {
		host = h;
		onRegister?.();
		return {
			projectTabs: [
				{
					path: "notes",
					label: () => {
						const text = h.t("ext.sample.notes");
						painted.push([document.documentElement.lang, text]);
						return text;
					},
					element: <p>Notas del módulo</p>,
				},
			],
			messages: { es, en },
		};
	});
	setChunkImporterForTests(async () => ({ default: register }));
	return { painted, host: () => host };
}

const projectNav = () =>
	screen.findByRole("navigation", {
		name: /Secciones del proyecto|Project sections/,
	});

afterEach(() => {
	setChunkImporterForTests(null);
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("an extension's words, one language at a time", () => {
	it("asks only for the active language, and its tabs paint its words as they settle (never the key)", async () => {
		const es = deferred<Words>();
		const esFn = vi.fn(() => es.promise);
		const enFn = vi.fn(async () => EN);
		const { painted } = lazyWordsModule(esFn, enFn);
		await renderApp("/w/acme/p/PUL/board", { db: { instance: instance() } });
		const nav = await projectNav();
		await waitFor(() => expect(esFn).toHaveBeenCalledTimes(1));
		// The module waits for its words: nothing of it is painted yet.
		expect(extensionState().settled).toBe(false);
		es.resolve(ES);
		expect(
			await within(nav).findByRole("link", { name: "Notas" }),
		).toBeInTheDocument();
		expect(enFn).not.toHaveBeenCalled();
		expect(
			painted.some(([, text]) => text.startsWith("ext.sample.")),
			"no paint shows a key",
		).toBe(false);
	});

	it("switching to English asks for its words once, and no paint shows a key or the Spanish text", async () => {
		const esFn = vi.fn(async () => ES);
		const en = deferred<Words>();
		const enFn = vi.fn(() => en.promise);
		const { painted, host } = lazyWordsModule(esFn, enFn);
		await renderApp("/w/acme/p/PUL/board", { db: { instance: instance() } });
		const nav = await projectNav();
		await within(nav).findByRole("link", { name: "Notas" });
		let switched = false;
		const switching = activateLocale("en").then(() => {
			switched = true;
		});
		await waitFor(() => expect(enFn).toHaveBeenCalledTimes(1));
		// Pulso waits for the module's words of the new language before it changes.
		await new Promise((r) => setTimeout(r, 50));
		expect(switched).toBe(false);
		expect(document.documentElement.lang).toBe("es");
		en.resolve(EN);
		await act(() => switching);
		expect(
			await within(await projectNav()).findByRole("link", { name: "Notes" }),
		).toBeInTheDocument();
		expect(
			painted.some(
				([lang, text]) =>
					text.startsWith("ext.sample.") || (lang === "en" && text === "Notas"),
			),
			"no paint in English shows a key or the Spanish word",
		).toBe(false);
		// A word English lacks falls back to the Spanish already here.
		expect(host()?.t("ext.sample.onlySpanish")).toBe("Solo en español");
		// Back to Spanish: its words are here already, nothing is asked again.
		await act(() => activateLocale("es"));
		expect(esFn).toHaveBeenCalledTimes(1);
		expect(enFn).toHaveBeenCalledTimes(1);
		expect(
			await within(await projectNav()).findByRole("link", { name: "Notas" }),
		).toBeInTheDocument();
	});

	it("a language that fails (rejects or throws) is a warning: the module loads with the other one", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		for (const failing of [
			async (): Promise<Words> => {
				throw new Error("sin red");
			},
			(): Promise<Words> => {
				throw new Error("roto");
			},
		]) {
			const { resetExtensionsForTests } = await import("./registry");
			resetExtensionsForTests();
			warn.mockClear();
			const enFn = vi.fn(async () => EN);
			const { host } = lazyWordsModule(failing, enFn);
			await activateLocale("es");
			await loadExtension({ id: "sample", web: CHUNK });
			expect(extensionState().active?.id).toBe("sample");
			expect(enFn).toHaveBeenCalledTimes(1);
			expect(host()?.t("ext.sample.notes")).toBe("Notes");
			expect(warn).toHaveBeenCalled();
		}
	});

	it("a language that does not answer in 10 s fails alone, not the whole module", async () => {
		vi.useFakeTimers();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await activateLocale("es");
		const enFn = vi.fn(async () => EN);
		const { host } = lazyWordsModule(() => new Promise<Words>(() => {}), enFn);
		const done = loadExtension({ id: "sample", web: CHUNK });
		await vi.advanceTimersByTimeAsync(9_999);
		expect(extensionState().settled).toBe(false);
		expect(enFn).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await done;
		expect(extensionState().active?.id).toBe("sample");
		expect(enFn).toHaveBeenCalledTimes(1);
		expect(host()?.t("ext.sample.notes")).toBe("Notes");
		expect(warn).toHaveBeenCalled();
	});

	it("the module's words failing on a switch never stop Pulso's own", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await activateLocale("es");
		const { host } = lazyWordsModule(
			async () => ES,
			async () => {
				throw new Error("sin red");
			},
		);
		await loadExtension({ id: "sample", web: CHUNK });
		await activateLocale("en");
		expect(document.documentElement.lang).toBe("en");
		// Its words stay those of the language it has.
		expect(host()?.t("ext.sample.notes")).toBe("Notas");
		expect(warn).toHaveBeenCalled();
	});

	it("a word outside `ext.<id>.` that a language brings is left out, with a warning", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await activateLocale("es");
		const { host } = lazyWordsModule(
			async () => ({
				...ES,
				"views.save": "Pisado",
				"ext.other.x": "Otro",
				"ext.sample.number": 3 as unknown as string,
			}),
			async () => EN,
		);
		await loadExtension({ id: "sample", web: CHUNK });
		expect(host()?.t("ext.sample.notes")).toBe("Notas");
		expect(host()?.t("ext.other.x")).toBe("ext.other.x");
		expect(host()?.t("ext.sample.number")).toBe("ext.sample.number");
		expect(warn).toHaveBeenCalled();
	});
	it("a switch that starts while the module registers ends with the module in the new language too", async () => {
		await activateLocale("es");
		const esFn = vi.fn(async () => ES);
		const enFn = vi.fn(async () => EN);
		let switching: Promise<void> = Promise.resolve();
		const { host } = lazyWordsModule(esFn, enFn, () => {
			// The profile's language arriving while the module's chunk answers (Shell.tsx starts both).
			switching = activateLocale("en");
		});
		await loadExtension({ id: "sample", web: CHUNK });
		await switching;
		expect(document.documentElement.lang).toBe("en");
		expect(enFn).toHaveBeenCalledTimes(1);
		expect(host()?.t("ext.sample.notes")).toBe("Notes");
	});

	it("a switch that starts while the active language's words load also ends in the new one", async () => {
		await activateLocale("es");
		const es = deferred<Words>();
		const esFn = vi.fn(() => es.promise);
		const enFn = vi.fn(async () => EN);
		const { host } = lazyWordsModule(esFn, enFn);
		const loading = loadExtension({ id: "sample", web: CHUNK });
		await waitFor(() => expect(esFn).toHaveBeenCalledTimes(1));
		const switching = activateLocale("en");
		es.resolve(ES);
		await loading;
		await switching;
		expect(document.documentElement.lang).toBe("en");
		expect(enFn).toHaveBeenCalledTimes(1);
		expect(host()?.t("ext.sample.notes")).toBe("Notes");
	});

	it("a switch that ends before the module registers: the module starts in the new language", async () => {
		await activateLocale("en");
		const esFn = vi.fn(async () => ES);
		const enFn = vi.fn(async () => EN);
		const { host } = lazyWordsModule(esFn, enFn);
		await loadExtension({ id: "sample", web: CHUNK });
		expect(esFn).not.toHaveBeenCalled();
		expect(host()?.t("ext.sample.notes")).toBe("Notes");
	});

	it("the language picker shows the asked language, and says it is loading, while the module's words come", async () => {
		const en = deferred<Words>();
		lazyWordsModule(
			async () => ES,
			() => en.promise,
		);
		const { user } = await renderApp("/settings/profile", {
			db: { instance: instance() },
		});
		await waitFor(() => expect(extensionState().settled).toBe(true));
		const picker = await screen.findByRole("combobox", { name: /Idioma/ });
		await user.click(picker);
		await user.click(await screen.findByRole("option", { name: "English" }));
		await waitFor(() => expect(picker).toHaveTextContent("English"));
		expect(await screen.findByText("Cambiando el idioma…")).toBeInTheDocument();
		expect(document.documentElement.lang).toBe("es");
		en.resolve(EN);
		await waitFor(() => expect(document.documentElement.lang).toBe("en"));
		await waitFor(() =>
			expect(
				screen.queryByText(/Cambiando el idioma|Changing the language/),
			).toBeNull(),
		);
	});
});
