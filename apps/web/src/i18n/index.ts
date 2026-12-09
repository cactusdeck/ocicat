import { DEFAULT_APP_NAME, type Locale } from "@cactusdeck/pulso-shared";
import { useSyncExternalStore } from "react";
import type { MessageKey } from "./es";

export type { Locale, MessageKey };

const STORAGE_KEY = "ocicat.locale";
const FALLBACK: Locale = "en";

// Both dictionaries are loaded on demand; only the active one is ever fetched.
const loaders: Record<
	Locale,
	() => Promise<{ default: Record<MessageKey, string> }>
> = {
	es: () => import("./es"),
	en: () => import("./en"),
};

let locale: Locale = FALLBACK;
let dictionary: Record<MessageKey, string> | null = null;
let appName = DEFAULT_APP_NAME;
/** Moves with whatever `t` reads: the dictionary and the app's name. */
let revision = 0;
const listeners = new Set<() => void>();

function textsChanged() {
	revision++;
	for (const l of listeners) l();
}

/**
 * What `{app}` says in every text: `/instance`'s `branding.appName`, set as it
 * is read. The installation's own name never gets here by itself.
 */
export function setAppName(next: string): void {
	if (next === appName) return;
	appName = next;
	textsChanged();
}

function isLocale(value: unknown): value is Locale {
	return value === "es" || value === "en";
}

function readStored(): Locale | null {
	try {
		const v = localStorage.getItem(STORAGE_KEY);
		return isLocale(v) ? v : null;
	} catch {
		return null;
	}
}

/** Profile locale, else the stored one, else the browser's (es-* is Spanish), else English. */
export function detectLocale(
	profile?: Locale | null,
	nav: { language: string } = navigator,
): Locale {
	if (profile) return profile;
	return (
		readStored() ?? (nav.language.toLowerCase().startsWith("es") ? "es" : "en")
	);
}

let latestRequest = 0;

/**
 * Loads the dictionary for `next` and makes it current (also sets `<html lang>`).
 * - Last call wins: if another activation starts while this one loads, this one is dropped.
 * - If the dictionary fails to load the current locale is kept and the promise rejects,
 *   so the caller decides what to show.
 * - Only an explicit choice is persisted: pass `persist: false` for a merely detected locale.
 * - An extension that brings its words one language at a time is waited for too (never failed for),
 *   also one whose loader arrives while this waits: Pulso and the extension end in `next` together.
 * - Meanwhile `useLocale().pending` says which language is on its way.
 */
export async function activateLocale(
	next: Locale,
	{ persist = true }: { persist?: boolean } = {},
): Promise<void> {
	const request = ++latestRequest;
	setPending(next);
	try {
		await switchTo(next, request, persist);
	} finally {
		if (request === latestRequest) setPending(null);
	}
}

async function switchTo(next: Locale, request: number, persist: boolean) {
	// The extension's words of `next` come with Pulso's (no paint with its keys); their failing is
	// the extension's alone: Pulso changes language all the same.
	const extensionWords = (load: (l: Locale) => Promise<void>) =>
		Promise.resolve()
			.then(() => load(next))
			.catch(() => console.warn("[extension] its words did not load"));
	let waited = extensionWordsLoader;
	const [{ default: loaded }] = await Promise.all([
		loaders[next](),
		waited && extensionWords(waited),
	]);
	// An extension that started meanwhile read the old language: it brings `next` too.
	while (extensionWordsLoader && extensionWordsLoader !== waited) {
		waited = extensionWordsLoader;
		await extensionWords(waited);
	}
	if (request !== latestRequest) return;
	// The profile activates its locale on arrival, mostly the one already shown.
	const changed = dictionary !== loaded || locale !== next;
	dictionary = loaded;
	locale = next;
	document.documentElement.lang = next;
	if (persist) {
		try {
			localStorage.setItem(STORAGE_KEY, next);
		} catch {
			// storage can be unavailable; the choice just will not persist
		}
	}
	if (changed) textsChanged();
}

/**
 * First paint: the detected locale, else the other one. Resolves false when neither
 * dictionary could be loaded (the caller then shows a static error line).
 */
export async function activateInitialLocale(): Promise<boolean> {
	const first = detectLocale();
	const second: Locale = first === "es" ? "en" : "es";
	for (const candidate of [first, second]) {
		try {
			await activateLocale(candidate, { persist: false });
			return true;
		} catch {
			// try the other dictionary
		}
	}
	return false;
}

/** `{name}` filled from `vars`; `{app}` is the app's name unless `vars` says otherwise. */
function fill(template: string, vars?: Record<string, string | number>) {
	return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
		if (vars && name in vars) return String(vars[name]);
		return name === "app" ? appName : whole;
	});
}

export function t(
	key: MessageKey,
	vars?: Record<string, string | number>,
): string {
	return fill(dictionary?.[key] ?? key, vars);
}

/**
 * The active extension's words, by language: only its `ext.<id>.` keys (its loader checks). A
 * language it brings one at a time is absent until it has loaded.
 */
export type ExtensionMessages = Partial<Record<Locale, Record<string, string>>>;
let extensionMessages: ExtensionMessages | null = null;

/** Sets (or, with null, forgets) the extension's words; screens that use `useT` paint again. */
export function setExtensionMessages(next: ExtensionMessages | null): void {
	extensionMessages = next;
	textsChanged();
}

/** Adds the extension's words of one language, loaded on their own; screens paint again. */
export function addExtensionWords(
	lang: Locale,
	words: Record<string, string>,
): void {
	setExtensionMessages({ ...extensionMessages, [lang]: words });
}

let extensionWordsLoader: ((l: Locale) => Promise<void>) | null = null;
/** The language an activation is bringing, until it is shown (or fails). */
let pending: Locale | null = null;

function setPending(next: Locale | null) {
	if (pending === next) return;
	pending = next;
	for (const l of listeners) l();
}

/** How the extension brings its words of a language (null: it has no more to bring). */
export function setExtensionWordsLoader(
	load: ((l: Locale) => Promise<void>) | null,
): void {
	extensionWordsLoader = load;
}

/** The language shown now. */
export const currentLocale = (): Locale => locale;

/**
 * `t` for the extension's own keys: its word in the active language, else in
 * the other one, else the key itself. Pulso's keys are not reachable from here.
 */
export function extensionT(
	key: string,
	vars?: Record<string, string | number>,
): string {
	const own = extensionMessages?.[locale];
	const other = extensionMessages?.[locale === "es" ? "en" : "es"];
	const template =
		own && Object.hasOwn(own, key)
			? own[key]
			: other && Object.hasOwn(other, key)
				? other[key]
				: undefined;
	return fill(template ?? key, vars);
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
const getLocale = () => locale;
const getPending = () => pending;
const getRevision = () => revision;

/**
 * `setLocale` is an explicit choice (persisted). It rejects if the dictionary cannot load.
 * `pending` is the language on its way (an extension's words can take a while), else null.
 */
export function useLocale(): {
	locale: Locale;
	pending: Locale | null;
	setLocale(l: Locale): Promise<void>;
} {
	const current = useSyncExternalStore(subscribe, getLocale);
	const coming = useSyncExternalStore(subscribe, getPending);
	return {
		locale: current,
		pending: coming === current ? null : coming,
		setLocale: (l) => activateLocale(l),
	};
}

/** Returns `t` and re-renders the component whenever the locale or the app's name changes. */
export function useT(): typeof t {
	useSyncExternalStore(subscribe, getRevision);
	return t;
}
