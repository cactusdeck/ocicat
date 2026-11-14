import { useEffect, useRef } from "react";
import { isMac } from "../../ui/shortcutKeys";
import {
	SHORTCUTS,
	type Shortcut,
	type ShortcutId,
	shortcutsEnabled,
} from "./shortcuts";

interface Entry {
	handler(): void;
	priority: number;
	order: number;
}

const registry = new Map<ShortcutId, Entry[]>();
let counter = 0;

function register(id: ShortcutId, entry: Entry) {
	registry.set(id, [...(registry.get(id) ?? []), entry]);
	return () => {
		const left = (registry.get(id) ?? []).filter((e) => e !== entry);
		if (left.length > 0) registry.set(id, left);
		else registry.delete(id);
	};
}

/** The handler that answers `id` now: the highest priority, and among equals the one registered last. */
function top(id: ShortcutId): Entry | undefined {
	return (registry.get(id) ?? []).reduce<Entry | undefined>(
		(best, e) =>
			!best ||
			e.priority > best.priority ||
			(e.priority === best.priority && e.order > best.order)
				? e
				: best,
		undefined,
	);
}

/**
 * Answers the shortcut `id` while the calling component is mounted (and `enabled`). A page that
 * knows more than the shell (the open project) registers with a higher `priority` and wins.
 */
export function useShortcut(
	id: ShortcutId,
	handler: () => void,
	enabled = true,
	priority = 0,
) {
	const latest = useRef(handler);
	latest.current = handler;
	useEffect(() => {
		if (!enabled) return;
		return register(id, {
			handler: () => latest.current(),
			priority,
			order: ++counter,
		});
	}, [id, enabled, priority]);
}

/** Whether anything answers `id` right now (the open page may or may not have the filter bar). */
export const hasShortcut = (id: ShortcutId): boolean => top(id) !== undefined;

/** Runs what is registered for `id`, as if its keys were pressed; false when nothing answers. */
export function runShortcut(id: ShortcutId): boolean {
	const entry = top(id);
	entry?.handler();
	return entry !== undefined;
}

// ---- the keyboard ----

/** What lets a key through to the page, and what takes it for itself. */
const OVERLAYS =
	'[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
const TYPING_ROLES =
	'[role="textbox"], [role="searchbox"], [role="combobox"], [role="spinbutton"]';
const NON_TEXT_INPUTS = new Set([
	"checkbox",
	"radio",
	"button",
	"submit",
	"reset",
	"range",
	"color",
	"file",
	"image",
]);
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);
/** Time to press the second key of a sequence ("g" then "p"). */
export const SEQUENCE_MS = 1000;

/** The button of a select (Radix: `<button role="combobox">`): it takes letters only to type ahead, never as text. */
function isSelectTrigger(target: EventTarget | null): boolean {
	return (
		target instanceof HTMLButtonElement &&
		target.getAttribute("role") === "combobox"
	);
}

/** Typing into something: a field, a select, a rich text area. */
function isTyping(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	if (isSelectTrigger(target)) return false;
	if (target.isContentEditable) return true;
	if (target instanceof HTMLTextAreaElement) return true;
	if (target instanceof HTMLSelectElement) return true;
	if (target instanceof HTMLInputElement)
		return !NON_TEXT_INPUTS.has(target.type);
	return target.closest(TYPING_ROLES) !== null;
}

/**
 * "none": the page is free; "task": only the side panel of a task is open; "blocked": a dialog,
 * a menu or a list of options is open, and keys belong to it.
 */
function overlayState(): "none" | "task" | "blocked" {
	let state: "none" | "task" = "none";
	for (const el of document.querySelectorAll(OVERLAYS)) {
		if (el.getAttribute("data-state") === "closed") continue;
		if (el.getAttribute("data-shortcut-scope") === "task") state = "task";
		else return "blocked";
	}
	return state;
}

const isLetter = (key: string) => /^[a-z]$/i.test(key);

function isPaletteKey(event: KeyboardEvent): boolean {
	if (event.key.toLowerCase() !== "k" || event.altKey || event.shiftKey)
		return false;
	return isMac()
		? event.metaKey && !event.ctrlKey
		: event.ctrlKey && !event.metaKey;
}

/** The key as the table writes it, or null when it cannot be part of a shortcut. */
function tokenOf(event: KeyboardEvent): string | null {
	if (event.shiftKey && isLetter(event.key)) return null;
	if (event.key === " ") return "space";
	return event.key.toLowerCase();
}

/**
 * The one keyboard listener of the app. Single keys are ignored while typing, in IME composition,
 * with Ctrl, Alt or Meta held, while a card is being dragged, with a dialog or menu open (except
 * the side panel of a task, where the task's shortcuts work) and when the person turned them off.
 * `mod+k` is the exception: it works everywhere but over a confirmation (`data-confirm`).
 */
export function useShortcutHost() {
	useEffect(() => {
		let pending: string | null = null;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const clear = () => {
			pending = null;
			clearTimeout(timer);
		};

		const dispatch = (
			shortcut: Shortcut,
			overlay: "none" | "task",
		): boolean => {
			if (shortcut.native) return false;
			if (
				overlay === "task" &&
				shortcut.scope !== "global" &&
				shortcut.scope !== "task"
			)
				return false;
			return runShortcut(shortcut.id as ShortcutId);
		};

		/** True when the key was a shortcut and something answered it. */
		const handle = (event: KeyboardEvent): boolean => {
			if (event.isComposing || event.keyCode === 229) return false;
			if (isPaletteKey(event)) {
				clear();
				if (document.querySelector("[data-confirm]")) return false;
				if (!runShortcut("palette")) return false;
				event.preventDefault();
				return true;
			}
			if (MODIFIER_KEYS.has(event.key)) return false;
			if (event.ctrlKey || event.altKey || event.metaKey) {
				clear();
				return false;
			}
			if (!shortcutsEnabled() || event.defaultPrevented) {
				clear();
				return false;
			}
			if (isTyping(event.target)) {
				clear();
				return false;
			}
			if (document.querySelector("[data-overlay]")) {
				clear();
				return false;
			}
			const overlay = overlayState();
			if (overlay === "blocked") {
				clear();
				return false;
			}
			const token = tokenOf(event);
			if (token === null) {
				clear();
				return false;
			}

			if (pending !== null) {
				const sequence = `${pending} ${token}`;
				clear();
				const hit = SHORTCUTS.find((s) => s.keys === sequence);
				if (hit && dispatch(hit, overlay)) {
					event.preventDefault();
					return true;
				}
			}
			const single = SHORTCUTS.find((s) => s.keys === token);
			if (single) {
				if (!dispatch(single, overlay)) return false;
				event.preventDefault();
				return true;
			}
			if (SHORTCUTS.some((s) => s.keys.startsWith(`${token} `))) {
				pending = token;
				timer = setTimeout(clear, SEQUENCE_MS);
			}
			return false;
		};

		// A closed select would use the letter to type ahead and change its value before the bubble
		// phase: its keys are answered here, first, and kept from the select when they are shortcuts.
		const onCapture = (event: KeyboardEvent) => {
			if (!isSelectTrigger(event.target)) return;
			if ((event.target as Element).getAttribute("aria-expanded") === "true")
				return;
			if (handle(event)) event.stopPropagation();
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (isSelectTrigger(event.target)) return;
			handle(event);
		};
		document.addEventListener("keydown", onCapture, true);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("keydown", onKeyDown);
			document.removeEventListener("keydown", onCapture, true);
			clear();
		};
	}, []);
}
