import {
	keepPreviousData,
	skipToken,
	useInfiniteQuery,
	useIsFetching,
	useMutation,
	useQueries,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { createPortal, flushSync } from "react-dom";
import {
	createSearchParams,
	generatePath,
	Link,
	matchPath,
	Navigate,
	NavLink,
	Outlet,
	Route,
	Routes,
	useLocation,
	useMatch,
	useNavigate,
	useOutletContext,
	useParams,
	useSearchParams,
} from "react-router";
import { api } from "../api/client";
import { useInstance } from "../api/queries";
import {
	addExtensionWords,
	currentLocale,
	type ExtensionMessages,
	extensionT,
	type Locale,
	setExtensionMessages,
	setExtensionWordsLoader,
	useT,
} from "../i18n";
import * as ui from "../ui";
import {
	type ActiveExtension,
	settleExtension,
	type WebHost,
	type WebParts,
	type WebTab,
	type Words,
} from "./registry";
import { inViewFrame, views } from "./viewContext";

/**
 * Loads the active extension's chunk and checks what its `register` answers.
 * A chunk of its own, fetched only when `/instance` names one (`check:bundle`
 * fails if this marker reaches the initial JavaScript).
 */
export const CHUNK_MARKER = "ocicat-extensions-loader";

/**
 * A chunk and its `register` not done by then count as failed; so does each language of its words
 * (the active one, then the other once). Worst case (the chunk, then both languages, each taking
 * all of it), a module's pages show their loading screen for 3 × LOAD_MS (30 s) before they paint.
 */
const LOAD_MS = 10_000;

const defaultImporter = (url: string): Promise<unknown> =>
	import(/* @vite-ignore */ url);
let importChunk = defaultImporter;

/** Tests hand in a fake chunk (null puts the browser's `import` back). */
export function setChunkImporterForTests(
	importer: ((url: string) => Promise<unknown>) | null,
): void {
	importChunk = importer ?? defaultImporter;
}

const host: WebHost = {
	apiVersion: 1,
	lib: {
		React,
		jsxRuntime,
		router: {
			createSearchParams,
			generatePath,
			Link,
			matchPath,
			Navigate,
			NavLink,
			Outlet,
			Route,
			Routes,
			useLocation,
			useMatch,
			useNavigate,
			useOutletContext,
			useParams,
			useSearchParams,
		},
		reactDom: { createPortal, flushSync },
		query: {
			keepPreviousData,
			skipToken,
			useInfiniteQuery,
			useIsFetching,
			useMutation,
			useQueries,
			useQuery,
			useQueryClient,
		},
	},
	ui,
	api: {
		get: <T>(path: string) => api<T>("GET", path),
		send: <T>(method: string, path: string, body?: unknown) =>
			api<T>(method, path, body),
	},
	t: extensionT,
	useT() {
		useT();
		return extensionT;
	},
	useInstance,
	views,
};

/** Fetches the chunk, runs its `register` and hands the checked pieces to the registry. Never throws. */
export async function loadExtension(ext: {
	id: string;
	web: string;
}): Promise<void> {
	let checked: { parts: WebParts; messages: WordSources | null };
	try {
		// The chunk's download and `register` share the wait: neither can hold the module's pages.
		const answer = await within(
			LOAD_MS,
			(async () => {
				const chunk = (await importChunk(ext.web)) as {
					default?: unknown;
				} | null;
				const register = chunk?.default;
				if (typeof register !== "function")
					throw new Error("the chunk exports no default function");
				return (await register(host)) as unknown;
			})(),
		);
		checked = checkParts(ext.id, answer);
	} catch (e) {
		warn(`the extension "${ext.id}" was left out: ${readThrown(e)}`);
		settleExtension(null);
		return;
	}
	if (checked.messages) await loadWords(ext.id, checked.messages);
	const active: ActiveExtension = { id: ext.id, parts: checked.parts };
	settleExtension(active);
}

/**
 * The extension's words before its pieces paint: a language given as an object is there at once;
 * one given as a function is fetched when it is first shown (the active one now, another on a
 * switch, which `activateLocale` waits for), within LOAD_MS. The active one failing tries the
 * other once: a warning, and the module loads all the same.
 */
async function loadWords(id: string, sources: WordSources): Promise<void> {
	const given: ExtensionMessages = {};
	for (const lang of LOCALES) {
		const source = sources[lang];
		if (typeof source !== "function") given[lang] = source;
	}
	setExtensionMessages(given);
	if (LOCALES.every((lang) => typeof sources[lang] !== "function")) return;
	const loading = new Map<Locale, Promise<boolean>>();
	const load = (lang: Locale): Promise<boolean> => {
		const source = sources[lang];
		if (typeof source !== "function") return Promise.resolve(true);
		let work = loading.get(lang);
		if (!work) {
			work = within(
				LOAD_MS,
				(async () => {
					const { words, dropped } = ownWords(id, await source());
					if (!words) throw new Error("it answered no words");
					if (dropped > 0) warnDropped(id, dropped);
					addExtensionWords(lang, words);
					return true;
				})(),
			).catch((e: unknown) => {
				warn(`the words in "${lang}" did not load: ${readThrown(e)}`);
				// The next time that language is shown it is asked for again.
				loading.delete(lang);
				return false;
			});
			loading.set(lang, work);
		}
		return work;
	};
	setExtensionWordsLoader(async (lang) => {
		await load(lang);
	});
	const active = currentLocale();
	if (!(await load(active))) await load(active === "es" ? "en" : "es");
}

function within<T>(ms: number, work: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error(`loading took over ${ms} ms`)),
			ms,
		);
	});
	return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const warn = (message: string) => console.warn(`${CHUNK_MARKER}: ${message}`);

/** What was thrown, read without trusting it (a getter can throw too). */
function readThrown(e: unknown): string {
	try {
		return e instanceof Error ? String(e.message) : typeof e;
	} catch {
		return "unreadable";
	}
}

const SEGMENT = "[A-Za-z0-9_-]+";
/** A tab's page: plain segments. */
const TAB_PATH = new RegExp(`^${SEGMENT}(?:/${SEGMENT})*$`);
/** A route: plain segments, `:param`s, and a last `*`. */
const ROUTE_PATH = new RegExp(
	`^(?:(?:${SEGMENT}|:[A-Za-z][A-Za-z0-9_]*)/)*(?:${SEGMENT}|:[A-Za-z][A-Za-z0-9_]*|\\*)$`,
);
const LAYOUT_NAME = /^[a-z][a-z0-9-]{1,30}$/;
const SECTION_ID = /^[a-z][a-z0-9-]{0,63}$/;

const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null;
const isComponent = (v: unknown) =>
	typeof v === "function" || (typeof v === "object" && v !== null);
const withoutSlash = (path: unknown) =>
	typeof path === "string" ? path.replace(/^\//, "") : null;
/** A label is painted by Ocicat's own frames: one that throws shows `fallback` instead. */
const safeLabel =
	(label: () => unknown, fallback: string): (() => string) =>
	() => {
		try {
			return String(label());
		} catch {
			return fallback;
		}
	};

/**
 * Keeps what is well formed and drops the rest, each with a warning: a piece
 * with a bad path or name, a label that is not a function, a second piece of
 * the same path or name, a word outside `ext.<id>.`. An answer that is not an
 * object fails the whole module.
 */
function checkParts(
	id: string,
	answer: unknown,
): { parts: WebParts; messages: WordSources | null } {
	if (!isObject(answer)) throw new Error("register answered no object");
	const list = (slot: string): unknown[] => {
		const value = answer[slot];
		if (value === undefined) return [];
		if (Array.isArray(value)) return value;
		warn(`${slot} is not a list; left out`);
		return [];
	};
	const unique = <T>(
		slot: string,
		items: unknown[],
		read: (item: unknown) => { key: string; value: T } | null,
	): T[] => {
		const seen = new Set<string>();
		const kept: T[] = [];
		items.forEach((item, index) => {
			const read_ = read(item);
			if (!read_ || seen.has(read_.key)) {
				warn(`${slot}[${index}] is not valid or repeats another; left out`);
				return;
			}
			seen.add(read_.key);
			kept.push(read_.value);
		});
		return kept;
	};
	const tabs = (slot: string): WebTab[] =>
		unique(slot, list(slot), (item) => {
			if (!isObject(item)) return null;
			const path = withoutSlash(item.path);
			if (path === null || !TAB_PATH.test(path)) return null;
			if (typeof item.label !== "function" || !("element" in item)) return null;
			return {
				key: path,
				value: {
					path,
					label: safeLabel(item.label as () => unknown, path),
					element: item.element as React.ReactNode,
				},
			};
		});

	const parts: WebParts = {
		routes: unique("routes", list("routes"), (item) => {
			if (!isObject(item) || !("element" in item)) return null;
			const path = withoutSlash(item.path);
			if (path === null || !ROUTE_PATH.test(path)) return null;
			return {
				key: path,
				value: { path, element: item.element as React.ReactNode },
			};
		}),
		adminTabs: tabs("adminTabs"),
		settingsTabs: tabs("settingsTabs"),
		projectTabs: tabs("projectTabs"),
		layouts: unique("layouts", list("layouts"), (item) => {
			if (!isObject(item) || typeof item.name !== "string") return null;
			if (!LAYOUT_NAME.test(item.name)) return null;
			if (typeof item.label !== "function" || !isComponent(item.element))
				return null;
			return {
				key: item.name,
				value: {
					name: item.name,
					label: safeLabel(item.label as () => unknown, item.name),
					// In Ocicat's frame of a project's view: `host.views` work inside it.
					element: inViewFrame(
						item.element as React.ComponentType<{ projectKey: string }>,
					),
				},
			};
		}),
		taskSections: unique("taskSections", list("taskSections"), (item) => {
			if (!isObject(item) || typeof item.id !== "string") return null;
			if (!SECTION_ID.test(item.id) || !isComponent(item.element)) return null;
			return {
				key: item.id,
				value: {
					id: item.id,
					element: item.element as React.ComponentType<{
						taskId: string;
						projectId: string;
					}>,
				},
			};
		}),
	};
	if (typeof answer.invalidate === "function")
		parts.invalidate = answer.invalidate as NonNullable<WebParts["invalidate"]>;
	else if (answer.invalidate !== undefined)
		warn("invalidate is not a function; left out");
	return { parts, messages: checkMessages(id, answer.messages) };
}

const LOCALES: readonly Locale[] = ["es", "en"];

/** Each language of the extension's words: checked already, or the function that brings it. */
type WordSources = Record<Locale, Words | (() => unknown)>;

/**
 * Only `ext.<id>.` keys with text, copied: Ocicat's own words and another module's stay out. A
 * language given as a function is checked the same way when it arrives.
 */
function checkMessages(id: string, value: unknown): WordSources | null {
	if (value === undefined) return null;
	if (!isObject(value)) {
		warn("messages is not an object; left out");
		return null;
	}
	let dropped = 0;
	const source = (given: unknown): Words | (() => unknown) => {
		if (typeof given === "function") return given as () => unknown;
		const own = ownWords(id, given);
		dropped += own.dropped;
		return own.words ?? {};
	};
	const sources = { es: source(value.es), en: source(value.en) };
	if (dropped > 0) warnDropped(id, dropped);
	return sources;
}

/** The `ext.<id>.` words with text of `dictionary` (null when it is no object), and how many were not. */
function ownWords(
	id: string,
	dictionary: unknown,
): { words: Words | null; dropped: number } {
	if (!isObject(dictionary)) return { words: null, dropped: 0 };
	const prefix = `ext.${id}.`;
	const words: Words = {};
	let dropped = 0;
	for (const [key, text] of Object.entries(dictionary)) {
		if (key.startsWith(prefix) && typeof text === "string") words[key] = text;
		else dropped++;
	}
	return { words, dropped };
}

const warnDropped = (id: string, dropped: number) =>
	warn(`${dropped} words outside "ext.${id}." or without text; left out`);
