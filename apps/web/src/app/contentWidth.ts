import type { ContentWidth } from "@ocicat/shared";
import { useSyncExternalStore } from "react";

export type { ContentWidth };

const STORAGE_KEY = "ocicat.contentWidth";

const isContentWidth = (v: unknown): v is ContentWidth =>
	v === "contained" || v === "full";

function readStored(): ContentWidth {
	try {
		const v = localStorage.getItem(STORAGE_KEY);
		return isContentWidth(v) ? v : "contained";
	} catch {
		return "contained";
	}
}

let state: ContentWidth | null = null;
const listeners = new Set<() => void>();

function apply(next: ContentWidth) {
	state = next;
	document.documentElement.dataset.contentWidth = next;
	for (const l of listeners) l();
}

function subscribe(listener: () => void) {
	if (listeners.size === 0) {
		state = readStored();
		document.documentElement.dataset.contentWidth = state;
	}
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
		if (listeners.size === 0) state = null;
	};
}

function getSnapshot(): ContentWidth {
	// Before the first subscription (first render) read without caching.
	state ??= readStored();
	return state;
}

/** Applies a content width at once (on `<html>`) and remembers it in this browser. */
export function setContentWidth(next: ContentWidth) {
	try {
		localStorage.setItem(STORAGE_KEY, next);
	} catch {
		// storage can be unavailable; the choice just will not persist here
	}
	apply(next);
}

/** How wide pages are drawn: the profile's choice, kept in this browser for the first paint. */
export function useContentWidth(): {
	contentWidth: ContentWidth;
	setContentWidth(w: ContentWidth): void;
} {
	const contentWidth = useSyncExternalStore(subscribe, getSnapshot);
	return { contentWidth, setContentWidth };
}
