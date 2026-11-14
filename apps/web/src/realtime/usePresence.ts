import type { LiveEvent, PresenceScope } from "@cactusdeck/pulso-shared";
import { useEffect, useState } from "react";
import { useRealtime, useRealtimeEvents } from "./RealtimeProvider";

/** The server accepts 20 messages per 10 s per connection: changes wait for a quiet moment. */
export const HERE_DEBOUNCE_MS = 300;
/** At least this long between two messages: a hard bound under the server's 20 per 10 s. */
export const HERE_MIN_INTERVAL_MS = 1000;
/** The most a tab can announce (the server keeps the first four). */
const MAX_SCOPES = 4;

type Here = (scopes: PresenceScope[]) => void;

/** Who announces what: every mounted screen adds its own claim; the tab sends the union. */
const claims = new Map<symbol, PresenceScope[]>();
let sender: Here | null = null;
let lastSent: string = "[]";
let timer: ReturnType<typeof setTimeout> | null = null;
let lastSentAt = Number.NEGATIVE_INFINITY;
let watching = false;
/** Latest list of people (ids, in order) of every scope somebody here is looking at. */
const snapshots = new Map<string, string[]>();

export const scopeKey = (scope: PresenceScope): string =>
	"projectId" in scope ? `p:${scope.projectId}` : `t:${scope.taskId}`;

const hidden = () => document.visibilityState === "hidden";

/** Projects first, then tasks, each by id, so the same places always make the same message. */
function wanted(): PresenceScope[] {
	if (hidden()) return [];
	const byKey = new Map<string, PresenceScope>();
	for (const list of claims.values())
		for (const s of list) byKey.set(scopeKey(s), s);
	return [...byKey.entries()]
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([, s]) => s)
		.slice(0, MAX_SCOPES);
}

function flush() {
	timer = null;
	if (!sender) return;
	const scopes = wanted();
	const text = JSON.stringify(scopes);
	if (text === lastSent) return;
	const wait = lastSentAt + HERE_MIN_INTERVAL_MS - Date.now();
	if (wait > 0) {
		timer = setTimeout(flush, wait);
		return;
	}
	lastSent = text;
	lastSentAt = Date.now();
	sender(scopes);
	// What is no longer announced is forgotten once the message that says so has gone out: a screen
	// that goes and comes back (panel -> page, StrictMode, hide -> show) keeps its snapshot, and the
	// server sends no second one for a place the tab never left.
	const alive = new Set(scopes.map(scopeKey));
	for (const key of snapshots.keys())
		if (!alive.has(key)) snapshots.delete(key);
}

function schedule(ms = HERE_DEBOUNCE_MS) {
	if (timer !== null) clearTimeout(timer);
	timer = setTimeout(flush, ms);
}

function onVisibility() {
	if (hidden()) {
		// Going away is said as soon as the interval allows; coming back waits like any other change.
		schedule(0);
	} else schedule();
}

function claim(id: symbol, scopes: PresenceScope[], here: Here) {
	if (sender !== here) {
		sender = here;
		lastSent = "[]";
	}
	claims.set(id, scopes);
	if (!watching) {
		watching = true;
		document.addEventListener("visibilitychange", onVisibility);
	}
	schedule();
}

function release(id: symbol) {
	claims.delete(id);
	if (claims.size === 0 && watching) {
		watching = false;
		document.removeEventListener("visibilitychange", onVisibility);
	}
	schedule();
}

/** Forgets everything this module remembers between screens: what every test starts from. */
export function resetPresenceForTests(): void {
	if (timer !== null) clearTimeout(timer);
	timer = null;
	claims.clear();
	snapshots.clear();
	sender = null;
	lastSent = "[]";
	lastSentAt = Number.NEGATIVE_INFINITY;
	if (watching) document.removeEventListener("visibilitychange", onVisibility);
	watching = false;
}

/**
 * Tells the server where this tab is while the calling screen is mounted (`[]` announces nothing).
 * Several screens can announce at once (a project and the task open over it); the tab sends them
 * together, at most four, after a quiet moment and never the same message twice.
 */
export function useAnnounceHere(scopes: PresenceScope[]): void {
	const { here } = useRealtime();
	const key = JSON.stringify(scopes);
	useEffect(() => {
		const list = JSON.parse(key) as PresenceScope[];
		if (list.length === 0) return;
		const id = Symbol("here");
		claim(id, list, here);
		return () => release(id);
	}, [key, here]);
}

/**
 * The people (ids, without `meId`, each once) looking at `scope` now, as the server last said.
 * Empty while the connection is not live: nobody can tell who is there.
 */
export function useOthersHere(
	scope: PresenceScope | null,
	meId: string,
): string[] {
	const { status } = useRealtime();
	const key = scope ? scopeKey(scope) : null;
	const [, bump] = useState(0);
	useRealtimeEvents((event: LiveEvent) => {
		if (event.type !== "presence") return;
		snapshots.set(
			scopeKey(event.scope),
			event.people.map((p) => p.userId),
		);
		if (key !== null && scopeKey(event.scope) === key) bump((n) => n + 1);
	});
	useEffect(() => {
		// What was said before a drop is no longer known: the next `here` brings a new snapshot.
		if (status !== "live") {
			snapshots.clear();
			bump((n) => n + 1);
		}
	}, [status]);
	if (status !== "live" || key === null) return [];
	return [...new Set(snapshots.get(key) ?? [])].filter((id) => id !== meId);
}
