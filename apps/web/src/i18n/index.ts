import type { Locale } from "@cactusdeck/pulso-shared";
import { useSyncExternalStore } from "react";
import type { MessageKey } from "./es";

export type { Locale, MessageKey };

const STORAGE_KEY = "pulso.locale";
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
const listeners = new Set<() => void>();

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
 */
export async function activateLocale(
	next: Locale,
	{ persist = true }: { persist?: boolean } = {},
): Promise<void> {
	const request = ++latestRequest;
	const loaded = (await loaders[next]()).default;
	if (request !== latestRequest) return;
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
	for (const l of listeners) l();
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

export function t(
	key: MessageKey,
	vars?: Record<string, string | number>,
): string {
	const template = dictionary?.[key] ?? key;
	if (!vars) return template;
	return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
		name in vars ? String(vars[name]) : whole,
	);
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
const getLocale = () => locale;

/** `setLocale` is an explicit choice (persisted). It rejects if the dictionary cannot load. */
export function useLocale(): {
	locale: Locale;
	setLocale(l: Locale): Promise<void>;
} {
	const current = useSyncExternalStore(subscribe, getLocale);
	return { locale: current, setLocale: (l) => activateLocale(l) };
}

/** Returns `t` and re-renders the component whenever the locale changes. */
export function useT(): typeof t {
	useSyncExternalStore(subscribe, getLocale);
	return t;
}
