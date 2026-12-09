import type { ThemePref } from "@cactusdeck/pulso-shared";
import { useSyncExternalStore } from "react";

export type { ThemePref };
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "ocicat.theme";
const QUERY = "(prefers-color-scheme: dark)";

const isPref = (v: unknown): v is ThemePref =>
	v === "system" || v === "light" || v === "dark";

function readPref(): ThemePref {
	try {
		const v = localStorage.getItem(STORAGE_KEY);
		return isPref(v) ? v : "system";
	} catch {
		return "system";
	}
}

const systemDark = () => window.matchMedia(QUERY).matches;

interface State {
	pref: ThemePref;
	resolved: ResolvedTheme;
}

function compute(pref: ThemePref): State {
	const resolved = pref === "system" ? (systemDark() ? "dark" : "light") : pref;
	return { pref, resolved };
}

let state: State | null = null;
const listeners = new Set<() => void>();

function apply(next: State) {
	state = next;
	document.documentElement.dataset.theme = next.resolved;
	for (const l of listeners) l();
}

const onSystemChange = () => {
	if (state?.pref === "system") apply(compute("system"));
};

function subscribe(listener: () => void) {
	if (listeners.size === 0) {
		state = compute(readPref());
		document.documentElement.dataset.theme = state.resolved;
		window.matchMedia(QUERY).addEventListener("change", onSystemChange);
	}
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
		if (listeners.size === 0) {
			window.matchMedia(QUERY).removeEventListener("change", onSystemChange);
			state = null;
		}
	};
}

function getSnapshot(): State {
	// Before the first subscription (first render) compute without caching.
	state ??= compute(readPref());
	return state;
}

function setPref(pref: ThemePref) {
	try {
		localStorage.setItem(STORAGE_KEY, pref);
	} catch {
		// storage can be unavailable; the choice just will not persist
	}
	apply(compute(pref));
}

export function useTheme(): {
	pref: ThemePref;
	resolved: ResolvedTheme;
	setPref(p: ThemePref): void;
} {
	const s = useSyncExternalStore(subscribe, getSnapshot);
	return { pref: s.pref, resolved: s.resolved, setPref };
}
