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

/** Loads the dictionary for `next`, makes it current, persists it and updates `<html lang>`. */
export async function activateLocale(next: Locale): Promise<void> {
	const loaded = (await loaders[next]()).default;
	dictionary = loaded;
	locale = next;
	document.documentElement.lang = next;
	try {
		localStorage.setItem(STORAGE_KEY, next);
	} catch {
		// storage can be unavailable; the choice just will not persist
	}
	for (const l of listeners) l();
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

export function useLocale(): { locale: Locale; setLocale(l: Locale): void } {
	const current = useSyncExternalStore(subscribe, getLocale);
	return { locale: current, setLocale: (l) => void activateLocale(l) };
}

/** Returns `t` and re-renders the component whenever the locale changes. */
export function useT(): typeof t {
	useSyncExternalStore(subscribe, getLocale);
	return t;
}
