import { useSyncExternalStore } from "react";
import type { MessageKey } from "../../i18n";
import { formatKeys } from "../../ui/shortcutKeys";

export type ShortcutScope = "global" | "list" | "board" | "task";

export interface Shortcut {
	id: string;
	/** "c", "g p" (one key after the other, within a second), "mod+k" (⌘ on a Mac, Ctrl elsewhere). */
	keys: string;
	scope: ShortcutScope;
	labelKey: MessageKey;
	/** Done by the browser or the component itself (links, dnd-kit): listed in the help, never registered. */
	native?: true;
}

/**
 * The only table of shortcuts: the dispatcher, the menus' hints, the help dialog and the palette
 * all read from here. The ids are what `useShortcut` registers a handler under.
 */
export const SHORTCUTS = [
	{
		id: "palette",
		keys: "mod+k",
		scope: "global",
		labelKey: "shortcut.palette",
	},
	{ id: "help", keys: "?", scope: "global", labelKey: "shortcut.help" },
	{ id: "new-task", keys: "c", scope: "global", labelKey: "shortcut.newTask" },
	{
		id: "focus-search",
		keys: "/",
		scope: "global",
		labelKey: "shortcut.focusSearch",
	},
	{
		id: "add-filter",
		keys: "f",
		scope: "global",
		labelKey: "shortcut.addFilter",
	},
	{
		id: "go-projects",
		keys: "g p",
		scope: "global",
		labelKey: "shortcut.goProjects",
	},
	{
		id: "go-inbox",
		keys: "g i",
		scope: "global",
		labelKey: "shortcut.goInbox",
	},
	{ id: "go-my", keys: "g m", scope: "global", labelKey: "shortcut.goMy" },
	{ id: "go-all", keys: "g t", scope: "global", labelKey: "shortcut.goAll" },
	{
		id: "go-board",
		keys: "g b",
		scope: "global",
		labelKey: "shortcut.goBoard",
	},
	{ id: "go-list", keys: "g l", scope: "global", labelKey: "shortcut.goList" },
	{ id: "next", keys: "j", scope: "list", labelKey: "shortcut.next" },
	{ id: "prev", keys: "k", scope: "list", labelKey: "shortcut.prev" },
	{
		id: "open",
		keys: "enter",
		scope: "list",
		labelKey: "shortcut.open",
		native: true,
	},
	{ id: "move", keys: "m", scope: "list", labelKey: "shortcut.move" },
	{
		id: "lift",
		keys: "space",
		scope: "board",
		labelKey: "shortcut.lift",
		native: true,
	},
	{ id: "status", keys: "s", scope: "task", labelKey: "shortcut.status" },
	{ id: "assign", keys: "a", scope: "task", labelKey: "shortcut.assign" },
	{ id: "priority", keys: "p", scope: "task", labelKey: "shortcut.priority" },
	{ id: "type", keys: "t", scope: "task", labelKey: "shortcut.type" },
	{ id: "labels", keys: "l", scope: "task", labelKey: "shortcut.labels" },
	{ id: "due", keys: "d", scope: "task", labelKey: "shortcut.due" },
] as const satisfies readonly Shortcut[];

export type ShortcutId = (typeof SHORTCUTS)[number]["id"];

export const shortcutById = (id: ShortcutId): Shortcut =>
	SHORTCUTS.find((s) => s.id === id) as Shortcut;

/** The keys of a shortcut in the table's notation (what `MenuItem.shortcut` takes). */
export const keysOf = (id: ShortcutId): string => shortcutById(id).keys;

/** The keys of a shortcut as they are drawn here ("C", "Ctrl K", "⌘K"). */
export const labelOf = (id: ShortcutId): string => formatKeys(keysOf(id));

// ---- the switch for single-key shortcuts (WCAG 2.1.4) ----

const STORAGE_KEY = "ocicat.shortcuts";
const listeners = new Set<() => void>();
/** Set only when the browser refused to store the choice: it then lasts for the session, from here. */
let unstored: boolean | null = null;

function read(): boolean {
	if (unstored !== null) return unstored;
	try {
		return localStorage.getItem(STORAGE_KEY) !== "off";
	} catch {
		return true;
	}
}

/** Whether single-key shortcuts are on. `mod+k` and Escape do not depend on it. */
export const shortcutsEnabled = (): boolean => read();

export function setShortcutsEnabled(on: boolean): void {
	try {
		localStorage.setItem(STORAGE_KEY, on ? "on" : "off");
		unstored = null;
	} catch {
		unstored = on;
	}
	for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

export function useShortcutsEnabled(): boolean {
	return useSyncExternalStore(subscribe, read, () => true);
}
