import type { LiveEvent } from "@cactusdeck/pulso-shared";
import type {
	InvalidateOptions,
	InvalidateQueryFilters,
	Query,
	QueryClient,
} from "@tanstack/react-query";
import { agentKeys } from "../api/agents";
import { fieldKeys } from "../api/customFields";
import { cycleKeys } from "../api/cycles";
import { dependencyKeys, staleAllDependencies } from "../api/dependencies";
import { importKeys } from "../api/imports";
import { labelKeys } from "../api/labels";
import { milestoneKeys } from "../api/milestones";
import { projectKeys } from "../api/projects";
import { queryKeys } from "../api/queries";
import { roadmapKeys } from "../api/roadmap";
import { invalidateTaskSearch } from "../api/search";
import { invalidateTaskDetails, taskKeys } from "../api/tasks";
import { templateKeys } from "../api/templates";
import { tokenKeys } from "../api/tokens";
import { agentSessionKeys } from "../api/undo";
import { viewKeys } from "../api/views";
import { setThemeLinkVersion } from "../app/workspaceTheme";
import { activeExtension } from "../extensions/registry";

/**
 * What the inbox caches: the lists live under `all`; the unread number is outside it on purpose (the
 * `notification` event carries it, so the badge never asks for a list) and is asked again only when
 * what it counts can change without a `notification`: a task deleted or back, access gained or lost.
 */
export const inboxKeys = {
	all: (ws: string) => ["workspaces", ws, "inbox"] as const,
	unread: (ws: string) => ["workspaces", ws, "inbox-unread"] as const,
};

/**
 * An event never carries content: it says what changed and the page asks the API again, which
 * checks permissions. Only queries on screen refetch; the rest are marked stale.
 *
 * | event                         | stale after it                                                          |
 * | ----------------------------- | ----------------------------------------------------------------------- |
 * | task (any op)                 | searches and counts of its project and of the workspace, the task by id |
 * |                               | (with its activity) and by reference, the status totals of the projects,|
 * |                               | the agent sessions list, the progress of the project's cycles and of    |
 * |                               | the workspace's milestones, the project's timeline dependencies (a      |
 * |                               | relation announces both of its tasks)                                   |
 * | task updated / deleted /      | the inbox lists (titles, a task that is gone); deleted / restored also  |
 * | restored                      | the unread number and every task detail (an epic's tasks lose or regain |
 * |                               | it)                                                                     |
 * | comments                      | the task by id (with its activity) and by reference                     |
 * | project created               | project lists (sidebar)                                                 |
 * | project updated / statuses    | project lists and details, searches, every task detail                  |
 * | project cycles                | the project's cycles and their progress, every search and count,        |
 * |                               | every task detail (a hand-over or a deleted cycle moves tasks)          |
 * | project fields                | the above, plus the project's field list (a task's open text is local   |
 * |                               | state: a refresh never overwrites what is being typed)                  |
 * | project templates             | the project's template list and nothing else                            |
 * | (also) fields / access, labels, members | the template lists (of the project / of every project): they drop dead references |
 * | project archived / unarchived | project lists and details, searches of the project                      |
 * | project access                | the above, plus who can see it (access, people), the inbox and its      |
 * |                               | number, and every project's dependencies (counts across projects)       |
 * | labels                        | labels, every search and count, every task detail (a big delete is one  |
 * |                               | workspace-level event)                                                  |
 * | views                         | saved views of the workspace                                            |
 * | (also) task, project (not cycles/templates), milestones, members | the roadmap                  |
 * | milestones                    | the milestones (list and progress), every search and count, every task  |
 * |                               | detail (a deleted milestone clears tasks of any project)                |
 * | members                       | members, teams, invitations, `me`, people of every project, projects,   |
 * |                               | the inbox and its number, every project's dependencies                  |
 * | notification                  | the inbox lists of the workspace (the number rides in the event)        |
 * | me                            | `me` (the person's own account)                                         |
 * | subscription                  | that task's detail (by id and by reference), or the project details     |
 * | mcp                           | the person's recent MCP sessions ("Probar conexión")                    |
 * | theme                         | `pulso.json`, `instance`, the workspace's theme; the `/theme.css` link  |
 * |                               | moves to `?v=<version>` so the stylesheet is fetched again              |
 * | import                        | the workspace's imports and that import (its state and progress)        |
 * | ext                           | what the loaded extension's `invalidate` says (another id: nothing)     |
 * | presence                      | nothing (listeners of `useRealtimeEvents` handle it)                    |
 */
export function invalidateFor(qc: QueryClient, event: LiveEvent): void {
	const stale = (queryKey: readonly unknown[]) =>
		void qc.invalidateQueries({ queryKey });
	switch (event.type) {
		case "task": {
			const ws = event.workspaceId;
			// Lists of the workspace always go; those of other projects stay.
			void invalidateTaskSearch(qc, event.projectId);
			stale(taskKeys.detail(event.taskId));
			stale(taskKeys.byRef(ws, event.ref));
			stale([...projectKeys.all(ws), "detail"]);
			// The progress of a cycle counts the tasks in it.
			stale(cycleKeys.details(event.projectId));
			// ...and so does the progress of a milestone (they span projects).
			stale(milestoneKeys.all(ws));
			// ...and the bars of the roadmap (an epic's dates, title and progress).
			stale(roadmapKeys.all(ws));
			// A relation added or removed announces both tasks; a task deleted or back hides or shows its arrows.
			stale(dependencyKeys.project(event.projectId));
			// A change by an agent starts or grows a session of "Sesiones de agentes".
			stale(agentSessionKeys.list(ws));
			if (
				event.op === "updated" ||
				event.op === "deleted" ||
				event.op === "restored"
			)
				stale(inboxKeys.all(ws));
			if (event.op === "deleted" || event.op === "restored") {
				stale(inboxKeys.unread(ws));
				// An epic in the trash is no epic to its tasks (and is one again when restored); the event
				// does not say what kind of task it was, so every cached task is asked for again.
				void invalidateTaskDetails(qc);
			}
			return;
		}
		case "comments":
			stale(taskKeys.detail(event.taskId));
			stale(taskKeys.byRef(event.workspaceId, event.ref));
			return;
		case "project": {
			const ws = event.workspaceId;
			// A template touches nothing a project list, a task or a search shows.
			if (event.op === "templates") {
				stale(templateKeys.project(event.projectId));
				return;
			}
			// A cycle changed (or handed its tasks over): its list, its progress and every task it touches.
			if (event.op === "cycles") {
				stale(cycleKeys.project(event.projectId));
				void invalidateTaskSearch(qc, event.projectId);
				void invalidateTaskDetails(qc);
				return;
			}
			stale(projectKeys.all(ws));
			if (event.op === "created") return;
			// Which projects (and epics) the roadmap lists follows the project's name, archive and access.
			stale(roadmapKeys.all(ws));
			void invalidateTaskSearch(qc, event.projectId);
			if (event.op === "archived" || event.op === "unarchived") return;
			void invalidateTaskDetails(qc);
			if (event.op === "fields") {
				stale(fieldKeys.project(event.projectId));
				// A deleted field or option is a reference the template list must drop (and say so).
				stale(templateKeys.project(event.projectId));
			}
			if (event.op === "access") {
				stale(templateKeys.project(event.projectId));
				stale(projectKeys.access(event.projectId));
				stale(projectKeys.people(event.projectId));
				// Which other projects the person reads decides what the timeline counts.
				void staleAllDependencies(qc);
				// What the person can read changed: so did what the inbox shows and counts.
				stale(inboxKeys.all(ws));
				stale(inboxKeys.unread(ws));
			}
			return;
		}
		case "labels":
			stale(labelKeys.all(event.workspaceId));
			staleTemplates(qc);
			void invalidateTaskSearch(qc);
			void invalidateTaskDetails(qc);
			return;
		case "views":
			stale(viewKeys.all(event.workspaceId));
			return;
		// A deleted milestone leaves tasks of any project without it.
		case "milestones":
			stale(milestoneKeys.all(event.workspaceId));
			stale(roadmapKeys.all(event.workspaceId));
			void invalidateTaskSearch(qc);
			void invalidateTaskDetails(qc);
			return;
		case "members": {
			const ws = event.workspaceId;
			stale(queryKeys.members(ws));
			stale(agentKeys.list(ws));
			stale(queryKeys.teams(ws));
			stale(queryKeys.invitations(ws));
			stale(queryKeys.me);
			stale(projectKeys.all(ws));
			stale(roadmapKeys.all(ws));
			stale(inboxKeys.all(ws));
			stale(inboxKeys.unread(ws));
			void staleAllDependencies(qc);
			// A person who lost access is a reference every template list must drop.
			staleTemplates(qc);
			void qc.invalidateQueries({
				queryKey: ["projects"],
				predicate: (q) => q.queryKey[2] === "people",
			});
			return;
		}
		case "notification":
			stale(inboxKeys.all(event.workspaceId));
			return;
		case "me":
			// The person's own account changed elsewhere (their email was verified).
			stale(queryKeys.me);
			return;
		case "subscription": {
			// The person followed or unfollowed in another tab: "Siguiendo" of that task or project.
			const { taskId } = event;
			if (taskId === null) {
				stale([...projectKeys.all(event.workspaceId), "detail"]);
				return;
			}
			stale(taskKeys.detail(taskId));
			void qc.invalidateQueries({
				predicate: (q) =>
					q.queryKey[0] === "workspaces" &&
					q.queryKey[1] === event.workspaceId &&
					q.queryKey[2] === "tasks" &&
					q.queryKey.length === 4 &&
					(q.state.data as { id?: unknown } | undefined)?.id === taskId,
			});
			return;
		}
		case "mcp":
			// "Probar conexión": the person's recent MCP sessions changed.
			stale(tokenKeys.connections(event.workspaceId));
			return;
		case "theme":
			// The installation's colors are a stylesheet: a new `?v=` makes the browser fetch it again.
			setThemeLinkVersion(event.version);
			stale(queryKeys.pulsoJson);
			// The installation's name also comes with `GET /instance` (consent, sign-in).
			stale(queryKeys.instance);
			stale(queryKeys.workspaceTheme(event.workspaceId));
			return;
		case "import":
			// Only the admin who started it hears of it: its state or its progress changed.
			stale(importKeys.list(event.workspaceId));
			stale(importKeys.detail(event.importId));
			return;
		case "ext": {
			const ext = activeExtension();
			if (ext?.id !== event.ext || !ext.parts.invalidate) return;
			// The module's own refresh failing, now or later, is not Pulso's screens' to break.
			const failed = () =>
				console.warn("[extension] invalidate failed for a live event");
			try {
				const answer: unknown = ext.parts.invalidate(qc, {
					name: event.name,
					ids: [...event.ids],
				});
				if (answer instanceof Promise) answer.catch(failed);
			} catch {
				failed();
			}
			return;
		}
		case "presence":
			return;
		default: {
			// A new kind of event must say here what it refreshes: this stops compiling until it does.
			const unhandled: never = event;
			void unhandled;
		}
	}
}

/** Every cached template list: a group event does not say which projects it touches. */
function staleTemplates(qc: QueryClient) {
	void qc.invalidateQueries({
		queryKey: ["projects"],
		predicate: (q) => q.queryKey[2] === "templates",
	});
}

/**
 * Events of the same thing in one wait are one event (see `createBatcher`), the latest: the key holds
 * everything `invalidateFor` reads from an event, so two events of one key refresh the same, apart
 * from what they carry (a theme's version), where the latest is the one that counts.
 */
export function eventKey(event: LiveEvent): string | null {
	switch (event.type) {
		// The project too: a task that moved between projects must refresh both.
		case "task":
			// ...and what happened: a delete refreshes more than an update of the same task.
			return `task:${event.op}:${event.taskId}:${event.projectId}`;
		case "comments":
			return `comments:${event.taskId}:${event.projectId}`;
		case "project":
			return `project:${event.projectId}:${event.op}`;
		case "labels":
		case "views":
		case "members":
		case "milestones":
			return `${event.type}:${event.projectId ?? ""}`;
		case "notification":
			return "notification";
		case "me":
			return "me";
		case "subscription":
			return `subscription:${event.projectId}:${event.taskId ?? ""}`;
		case "mcp":
			return "mcp";
		case "theme":
			return `theme:${event.workspaceId}`;
		case "import":
			return `import:${event.importId}`;
		// The same ids of the same thing are one call; other ids are their own.
		case "ext":
			// JSON: an id may hold a comma.
			return `ext:${event.ext}:${event.name}:${event.projectId ?? ""}:${JSON.stringify(event.ids)}`;
		case "presence":
			return null;
	}
}

export const BATCH_MS = 150;

/** The longest a hold lasts, however it ends up forgotten. */
export const MAX_HOLD_MS = 30_000;

/**
 * Projects the person is working in right now (a card is being dragged, a move waits for its
 * answer): what the other people do to their tasks must not reorder the screen under the hands, so
 * the task events of a held project wait, and the last release applies them once. Module state on
 * purpose: the screen that holds (the board) and the connection that receives (the provider) are
 * far apart.
 */
const holds = new Map<string, number>();
const waiting = new Map<
	string,
	Map<string, { qc: QueryClient; event: LiveEvent }>
>();

/** Held projects that were skipped by `invalidateAll`: their lists are asked for once, on release. */
const skipped = new Map<string, QueryClient>();

/** Who follows the tasks of a project (an extension's view of it), told after each refresh. */
interface Follower {
	workspaceId: string;
	projectId: string;
	onChange(ids: readonly string[] | "project"): void;
}
/** Each follower and when it started following. */
const followers = new Map<Follower, number>();

/**
 * Calls `onChange` after Pulso's own refresh of the project's tasks: with the ids of its task
 * events, or "project" when many may have changed (its project event, a label, milestone or member
 * change in the workspace, the live channel reconnecting, or its first `watching` when the follower
 * started before that `watch` left). A held project's waits for the release, as its lists do.
 */
export function followProjectTasks(follower: Follower): () => void {
	followers.set(follower, Date.now());
	return () => {
		followers.delete(follower);
	};
}

/** Tells the followers what `events` changed; `refreshed` says which projects had every list asked for. */
function tellFollowers(
	events: readonly LiveEvent[],
	refreshed: (projectId: string, since: number) => boolean = () => false,
) {
	for (const [f, since] of followers) {
		const ids = new Set<string>();
		let many = refreshed(f.projectId, since);
		for (const e of events) {
			if (e.type === "presence" || e.workspaceId !== f.workspaceId) continue;
			if (e.type === "task" && e.projectId === f.projectId) ids.add(e.taskId);
			else if (e.type === "project") many ||= e.projectId === f.projectId;
			else if (
				e.type === "labels" ||
				e.type === "milestones" ||
				e.type === "members"
			)
				many ||= (e.projectId ?? f.projectId) === f.projectId;
		}
		// A follower that throws is the extension's problem: the refresh and the others go on.
		try {
			if (many) f.onChange("project");
			else if (ids.size > 0) f.onChange([...ids]);
		} catch {
			console.warn("[extension] a task change listener failed");
		}
	}
}

/**
 * Marks everything stale (a reconnection, the catch-up after `watching`) except the task lists of
 * the projects held right now, which would reorder under the person's hands; those are asked for
 * once when the hold ends. `only` leaves out what it says no to (`me`, `instance`). `loadedBy`:
 * only what was loaded by then can be stale (the first `watching`), so a project follower that
 * started later is not told.
 */
export function invalidateAll(
	qc: QueryClient,
	only?: (query: Query) => boolean,
	options?: InvalidateOptions,
	loadedBy?: number,
): void {
	const heldNow = new Set(holds.keys());
	const inHeld = (q: Query) =>
		q.queryKey[0] === "projects" &&
		q.queryKey[2] === "tasks" &&
		heldNow.has(String(q.queryKey[1]));
	void qc.invalidateQueries(
		{ predicate: (q) => (only?.(q) ?? true) && !inHeld(q) },
		options,
	);
	for (const id of heldNow) skipped.set(id, qc);
	tellFollowers(
		[],
		(id, since) =>
			!heldNow.has(id) && (loadedBy === undefined || since <= loadedBy),
	);
}

/** Holds task events of `projectId` until the returned function is called (once; more calls do nothing). */
export function holdProject(projectId: string): () => void {
	holds.set(projectId, (holds.get(projectId) ?? 0) + 1);
	let released = false;
	// A release that never comes must not freeze the project: after this long the hold lets go by itself.
	const timer = setTimeout(() => release(), MAX_HOLD_MS);
	function release() {
		if (released) return;
		released = true;
		clearTimeout(timer);
		const left = (holds.get(projectId) ?? 1) - 1;
		if (left > 0) {
			holds.set(projectId, left);
			return;
		}
		holds.delete(projectId);
		const behind = skipped.get(projectId);
		skipped.delete(projectId);
		if (behind) void invalidateTaskSearch(behind, projectId);
		const events = [...(waiting.get(projectId)?.values() ?? [])];
		waiting.delete(projectId);
		for (const { qc, event } of events) invalidateFor(qc, event);
		tellFollowers(
			events.map((w) => w.event),
			(id) => behind !== undefined && id === projectId,
		);
	}
	return release;
}

/** True when `event` has to wait: a task event of a project the person holds. */
function held(qc: QueryClient, event: LiveEvent, key: string): boolean {
	if (event.type !== "task" || !holds.has(event.projectId)) return false;
	const events = waiting.get(event.projectId) ?? new Map();
	waiting.set(event.projectId, events);
	events.set(key, { qc, event });
	return true;
}

/**
 * The events of one wait as one refresh: every query they mark stale is asked for again once, after
 * all of them, not once per event. Each refetch cancels the one in flight, so a burst of events
 * about many projects (an admin changing the access of 100 of them) was a request per event for
 * every list on screen: as many connections the browser opens and drops, and searches the server
 * answers for nobody, until it stops taking new connections. A module's invalidator gets the same
 * client. An invalidation that asks for something else (options of its own, or a `refetchType`
 * other than the active queries) goes through as it is. Returns the refresh while some of it is in
 * flight (`null` when nothing is).
 */
export function invalidateMany(
	qc: QueryClient,
	events: LiveEvent[],
): Promise<void> | null {
	const touched = new Set<Query>();
	const marking = new Proxy(qc, {
		get(target, prop) {
			if (prop === "invalidateQueries")
				return (
					filters: InvalidateQueryFilters = {},
					options?: InvalidateOptions,
				) => {
					const type = filters.refetchType ?? "active";
					if (options !== undefined || (type !== "active" && type !== "none"))
						return target.invalidateQueries(filters, options);
					if (type === "active")
						for (const q of target.getQueryCache().findAll(filters))
							touched.add(q);
					return target.invalidateQueries({ ...filters, refetchType: "none" });
				};
			const value: unknown = Reflect.get(target, prop, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	for (const event of events) invalidateFor(marking, event);
	if (touched.size === 0) return null;
	const refresh = qc.refetchQueries({
		type: "active",
		predicate: (q) => touched.has(q),
	});
	return [...touched].some((q) => q.state.fetchStatus === "fetching")
		? refresh
		: null;
}

/** The longest a refresh in flight holds the next one back, however long it takes. */
export const MAX_REFRESH_WAIT_MS = 5000;

/**
 * Live events wait `ms` from the first one, and then everything that came meanwhile is one refresh
 * (`invalidateMany`); the same thing twice in a wait counts once (`eventKey`). While that refresh
 * is in flight the next one waits for it (up to `MAX_REFRESH_WAIT_MS`) instead of cancelling it: a
 * server slower than the wait gets one request per list at a time, not a cancelled one per wait.
 * The wait is for every event, also one that touches nothing in flight: under a slow server a
 * change shows after that refresh plus the wait (5.15 s at most), not after 150 ms.
 */
export function createBatcher(
	qc: QueryClient,
	opts: {
		ms?: number;
		setTimer?: (fn: () => void, ms: number) => unknown;
		clearTimer?: (handle: unknown) => void;
	} = {},
) {
	const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
	const clearTimer =
		opts.clearTimer ??
		((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
	const pending = new Map<string, LiveEvent>();
	/** The wait running now, if any (a timer handle may be any value, even `undefined`). */
	let wait: { handle: unknown } | null = null;
	/** The refresh in flight, if any; `free` lets the next one go. */
	let busy: { cap: unknown; free: () => void } | null = null;
	const ms = opts.ms ?? BATCH_MS;
	const start = () => {
		if (!wait && !busy && pending.size > 0)
			wait = { handle: setTimer(flush, ms) };
	};
	const flush = () => {
		wait = null;
		const due = [...pending].filter(([key, event]) => !held(qc, event, key));
		pending.clear();
		const events = due.map(([, event]) => event);
		const refresh = invalidateMany(qc, events);
		tellFollowers(events);
		if (!refresh) return;
		const free = () => {
			if (busy !== current) return;
			clearTimer(current.cap);
			busy = null;
			// What came meanwhile waits its turn as usual, and rides together.
			start();
		};
		const current = { cap: setTimer(free, MAX_REFRESH_WAIT_MS), free };
		busy = current;
		void refresh.then(free);
	};
	return {
		push(event: LiveEvent) {
			const key = eventKey(event);
			if (key === null) return;
			// The latest of a key is the one that counts (a theme's version).
			pending.delete(key);
			pending.set(key, event);
			start();
		},
		cancel() {
			if (wait) clearTimer(wait.handle);
			if (busy) clearTimer(busy.cap);
			wait = null;
			busy = null;
			pending.clear();
		},
	};
}
