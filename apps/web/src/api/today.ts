import { useSyncExternalStore } from "react";

/** Today as a `YYYY-MM-DD` calendar day in the viewer's time zone (task dates are calendar days, not instants). */
export function todayISO(now: Date = new Date()): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// One clock for every component that shows something that depends on the day: a single timer to
// the next midnight, however many cards are listening.
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
let shown = "";

function msToMidnight(): number {
	const now = new Date();
	const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
	// A little past midnight, so a timer that fires a hair early does not land on the old day.
	return next.getTime() - now.getTime() + 50;
}

/** Tells the listeners when the day is no longer the one they drew, then waits for the next one. */
function check() {
	const today = todayISO();
	if (today !== shown) {
		shown = today;
		for (const listener of listeners) listener();
	}
	clearTimeout(timer);
	timer = setTimeout(check, msToMidnight());
}

// A computer asleep at midnight may not fire the timer on time: look again when the page is back.
function onVisible() {
	if (document.visibilityState === "visible") check();
}

function subscribe(listener: () => void) {
	if (listeners.size === 0) {
		shown = todayISO();
		timer = setTimeout(check, msToMidnight());
		document.addEventListener("visibilitychange", onVisible);
	}
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
		if (listeners.size === 0) {
			clearTimeout(timer);
			timer = undefined;
			document.removeEventListener("visibilitychange", onVisible);
		}
	};
}

/**
 * Today (as `todayISO`), drawn again when the day changes: a component that shows something that
 * depends on the day, and is not otherwise drawn again (a memoized card), stays right overnight.
 */
export function useToday(): string {
	return useSyncExternalStore(subscribe, todayISO);
}
