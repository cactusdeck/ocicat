import { DEFAULT_APP_NAME, type Locale } from "@cactusdeck/pulso-shared";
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
 */
export async function activateLocale(
	next: Locale,
	{ persist = true }: { persist?: boolean } = {},
): Promise<void> {
	const request = ++latestRequest;
	const loaded = (await loaders[next]()).default;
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

export function t(
	key: MessageKey,
	vars?: Record<string, string | number>,
): string {
	const template = dictionary?.[key] ?? key;
	return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
		if (vars && name in vars) return String(vars[name]);
		return name === "app" ? appName : whole;
	});
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
const getLocale = () => locale;
const getRevision = () => revision;

/** `setLocale` is an explicit choice (persisted). It rejects if the dictionary cannot load. */
export function useLocale(): {
	locale: Locale;
	setLocale(l: Locale): Promise<void>;
} {
	const current = useSyncExternalStore(subscribe, getLocale);
	return { locale: current, setLocale: (l) => activateLocale(l) };
}

/** Returns `t` and re-renders the component whenever the locale or the app's name changes. */
export function useT(): typeof t {
	useSyncExternalStore(subscribe, getRevision);
	return t;
}
