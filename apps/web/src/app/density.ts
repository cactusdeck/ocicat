import type { Density } from "@cactusdeck/pulso-shared";
import { useSyncExternalStore } from "react";

export type { Density };

const STORAGE_KEY = "ocicat.density";

/**
 * The sizes each density draws with, in px. `tokens.css` says the same (`--row-h`, `--card-min-h`,
 * `--card-gap`; a test keeps them equal): the stylesheet paints, and code that must count rows
 * without measuring them (the timeline's row window, the board's test layout) reads these.
 */
export const DENSITY_METRICS: Record<
	Density,
	{ rowH: number; cardMinH: number; cardGap: number }
> = {
	comfortable: { rowH: 40, cardMinH: 92, cardGap: 8 },
	compact: { rowH: 32, cardMinH: 68, cardGap: 4 },
};

const isDensity = (v: unknown): v is Density =>
	v === "comfortable" || v === "compact";

function readStored(): Density {
	try {
		const v = localStorage.getItem(STORAGE_KEY);
		return isDensity(v) ? v : "comfortable";
	} catch {
		return "comfortable";
	}
}

let state: Density | null = null;
const listeners = new Set<() => void>();

function apply(next: Density) {
	state = next;
	document.documentElement.dataset.density = next;
	for (const l of listeners) l();
}

function subscribe(listener: () => void) {
	if (listeners.size === 0) {
		state = readStored();
		document.documentElement.dataset.density = state;
	}
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
		if (listeners.size === 0) state = null;
	};
}

function getSnapshot(): Density {
	// Before the first subscription (first render) read without caching.
	state ??= readStored();
	return state;
}

/** Applies a density at once (on `<html>`) and remembers it in this browser. */
export function setDensity(next: Density) {
	try {
		localStorage.setItem(STORAGE_KEY, next);
	} catch {
		// storage can be unavailable; the choice just will not persist here
	}
	apply(next);
}

/** How tight lists and cards are drawn: the profile's choice, kept in this browser for the first paint. */
export function useDensity(): {
	density: Density;
	setDensity(d: Density): void;
} {
	const density = useSyncExternalStore(subscribe, getSnapshot);
	return { density, setDensity };
}
