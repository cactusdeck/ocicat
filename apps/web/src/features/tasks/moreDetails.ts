import { useState } from "react";
import type { TaskProperty } from "./propertyRequest";

const STORAGE_KEY = "ocicat.taskMoreDetails";

/** The shortcut targets that live under «Más detalles»: reaching one opens it first. */
export const HIDDEN_PROPERTIES: ReadonlySet<TaskProperty> = new Set([
	"type",
	"labels",
]);

function readStored(): boolean {
	try {
		return localStorage.getItem(STORAGE_KEY) === "open";
	} catch {
		return false;
	}
}

/**
 * Whether «Más detalles» of a task is open: closed at first, then as the person last left it, on
 * this device (the next task opens the same way).
 */
export function useMoreDetailsOpen(): [boolean, (open: boolean) => void] {
	const [open, setOpen] = useState(readStored);
	function change(next: boolean) {
		setOpen(next);
		try {
			localStorage.setItem(STORAGE_KEY, next ? "open" : "closed");
		} catch {
			// Storage blocked: it stays as chosen until the sheet closes.
		}
	}
	return [open, change];
}
