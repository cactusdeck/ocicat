import type { TaskView } from "@ocicat/shared";
import { useSyncExternalStore } from "react";

export type { TaskView };

const STORAGE_KEY = "ocicat.taskView";

const isTaskView = (v: unknown): v is TaskView =>
	v === "drawer" || v === "modal";

function readStored(): TaskView {
	try {
		const v = localStorage.getItem(STORAGE_KEY);
		return isTaskView(v) ? v : "drawer";
	} catch {
		return "drawer";
	}
}

let state: TaskView | null = null;
const listeners = new Set<() => void>();

function apply(next: TaskView) {
	state = next;
	document.documentElement.dataset.taskView = next;
	for (const l of listeners) l();
}

function subscribe(listener: () => void) {
	if (listeners.size === 0) {
		state = readStored();
		document.documentElement.dataset.taskView = state;
	}
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
		if (listeners.size === 0) state = null;
	};
}

function getSnapshot(): TaskView {
	// Before the first subscription (first render) read without caching.
	state ??= readStored();
	return state;
}

/** Applies how tasks open at once (on `<html>`) and remembers it in this browser. */
export function setTaskView(next: TaskView) {
	try {
		localStorage.setItem(STORAGE_KEY, next);
	} catch {
		// storage can be unavailable; the choice just will not persist here
	}
	apply(next);
}

/** How a task opens from a list or a board (side panel or centered window): the profile's choice, kept in this browser. */
export function useTaskView(): {
	taskView: TaskView;
	setTaskView(w: TaskView): void;
} {
	const taskView = useSyncExternalStore(subscribe, getSnapshot);
	return { taskView, setTaskView };
}
