import type { LiveEvent, MeDTO, PresenceScope } from "@cactusdeck/pulso-shared";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { queryKeys } from "../api/queries";
import {
	createRealtimeClient,
	type RealtimeClient,
	type RealtimeStatus,
} from "./client";
import { createBatcher } from "./invalidate";
import { noteTaskChange } from "./lastChange";
import { pollWhileDown } from "./polling";
import { setConnectionState } from "./status";

/** A connection that stays down this long is worth telling the person about. */
export const OFFLINE_NOTICE_MS = 10_000;
/** After `bye access` the access is checked again (`me`) and, if still there, the connection tried once more. */
const RECHECK_ACCESS_MS = 30_000;

interface RealtimeValue {
	status: RealtimeStatus;
	/** True once the connection has been down for `OFFLINE_NOTICE_MS` (and until it is live again), or while this tab is refused. */
	showNotice: boolean;
	/** The server refused this tab because the person has too many open: it stays down until they close one (or `retry`). */
	limited: boolean;
	/** Tells the server what this tab looks at (at most 4); sent again after every reconnection. */
	here(scopes: PresenceScope[]): void;
	/** Tries to connect now. */
	retry(): void;
	/** Every live event of the workspace, own ones included, after the page has been told to refresh. */
	subscribe(listener: (event: LiveEvent) => void): () => void;
}

const none: RealtimeValue = {
	status: "offline",
	showNotice: false,
	limited: false,
	here() {},
	retry() {},
	subscribe: () => () => {},
};
const RealtimeContext = createContext<RealtimeValue>(none);

/** Knobs for tests (fake time, no chance in the waits); the app passes none. */
export interface RealtimeConfig {
	random?: () => number;
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (handle: unknown) => void;
	batchMs?: number;
	setInterval?: (fn: () => void, ms: number) => unknown;
	clearInterval?: (handle: unknown) => void;
}

/** After `bye access`: does `me` still list the workspace (or is this an installation admin, who may look at any)? */
function canStillRead(qc: QueryClient, workspaceId: string | undefined) {
	const me = qc.getQueryData<MeDTO>(queryKeys.me);
	if (!me) return false;
	return (
		me.user.isInstanceAdmin ||
		me.workspaces.some((w) => w.workspace.id === workspaceId)
	);
}

function wsUrl(): string {
	const { protocol, host } = window.location;
	return `${protocol === "https:" ? "wss" : "ws"}://${host}/api/v1/realtime`;
}

/**
 * The live connection of this tab, open while a workspace is: events turn into refreshes of what is
 * on screen (see `invalidateFor`), and when the connection is down the queries ask again every 30 s
 * (`pollWhileDown`). One per tab: mount it once, under the query client.
 */
export function RealtimeProvider({
	workspaceId,
	config,
	children,
}: {
	workspaceId: string | undefined;
	config?: RealtimeConfig;
	children: ReactNode;
}) {
	const qc = useQueryClient();
	const [status, setStatus] = useState<RealtimeStatus>("connecting");
	const [showNotice, setShowNotice] = useState(false);
	const [limited, setLimited] = useState(false);
	const isLimited = useRef(false);
	isLimited.current = limited;
	const listeners = useRef(new Set<(event: LiveEvent) => void>());
	const client = useRef<RealtimeClient | null>(null);
	const workspace = useRef(workspaceId);
	workspace.current = workspaceId;
	const cfg = useRef(config);
	cfg.current = config;
	const pendingScopes = useRef<PresenceScope[]>([]);

	const has = workspaceId !== undefined;
	// One connection per tab; a change of workspace goes through `watch` below.
	useEffect(() => {
		if (!has) return;
		const c = cfg.current ?? {};
		const timers = {
			...(c.setTimer ? { setTimer: c.setTimer } : {}),
			...(c.clearTimer ? { clearTimer: c.clearTimer } : {}),
		};
		const batcher = createBatcher(qc, {
			...timers,
			...(c.batchMs !== undefined ? { ms: c.batchMs } : {}),
		});
		const setTimer = c.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
		const clearTimer =
			c.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
		let recheck: unknown = null;
		let disposed = false;
		const next = createRealtimeClient({
			url: wsUrl(),
			...(c.random ? { random: c.random } : {}),
			...timers,
			onStatus(s) {
				if (s !== "offline") setLimited(false);
				setStatus(s);
				setConnectionState(s);
			},
			onEvent(event) {
				if ("workspaceId" in event && event.workspaceId !== workspace.current)
					return;
				noteTaskChange(event);
				batcher.push(event);
				for (const l of [...listeners.current]) l(event);
			},
			onResync() {
				void qc.invalidateQueries();
			},
			onWatching(sentAt) {
				// What was loaded before the server watched may have missed a change: ask again once.
				// `me` and `instance` stay (the guards); what is loading now is already fresh enough.
				void qc.invalidateQueries(
					{
						predicate: (q) =>
							q.queryKey[0] !== "me" &&
							q.queryKey[0] !== "instance" &&
							q.state.dataUpdatedAt > 0 &&
							q.state.dataUpdatedAt <= sentAt,
					},
					{ cancelRefetch: false },
				);
			},
			onLimit() {
				setLimited(true);
			},
			onBye() {
				// The session or the access is gone: ask who this is now. Only if the workspace is still
				// there is the connection tried once more; otherwise it stays down (notice, "Reintentar").
				void qc.invalidateQueries({ queryKey: queryKeys.me }).then(() => {
					if (disposed || !canStillRead(qc, workspace.current)) return;
					recheck = setTimer(() => next.retry(), RECHECK_ACCESS_MS);
				});
			},
		});
		client.current = next;
		const stopPolling = pollWhileDown(qc, {
			...(c.setInterval ? { setInterval: c.setInterval } : {}),
			...(c.clearInterval ? { clearInterval: c.clearInterval } : {}),
		});
		next.here(pendingScopes.current);
		setConnectionState("connecting");
		next.start(workspace.current ?? "");
		// A refused tab does not keep knocking: it tries again when the person comes back to it
		// (maybe they closed another tab meanwhile).
		const seen = () => {
			if (document.visibilityState === "visible" && isLimited.current)
				next.retry();
		};
		document.addEventListener("visibilitychange", seen);
		window.addEventListener("focus", seen);
		return () => {
			document.removeEventListener("visibilitychange", seen);
			window.removeEventListener("focus", seen);
			disposed = true;
			if (recheck !== null) clearTimer(recheck);
			batcher.cancel();
			stopPolling();
			next.stop();
			client.current = null;
			setConnectionState("idle");
		};
	}, [has, qc]);

	useEffect(() => {
		if (workspaceId) client.current?.watch(workspaceId);
	}, [workspaceId]);

	// Down for 10 s: say so. The wait starts when the connection stops being live and runs through
	// every retry (offline <-> connecting); only being live again ends it and takes the notice away.
	const live = status === "live";
	useEffect(() => {
		// Without a workspace there is no connection to lose: the status is not news.
		if (live || !has) {
			setShowNotice(false);
			return;
		}
		const c = cfg.current ?? {};
		const setTimer = c.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
		const clearTimer =
			c.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
		const handle = setTimer(() => setShowNotice(true), OFFLINE_NOTICE_MS);
		return () => clearTimer(handle);
	}, [live, has]);

	const here = useCallback((scopes: PresenceScope[]) => {
		pendingScopes.current = scopes;
		client.current?.here(scopes);
	}, []);
	const retry = useCallback(() => client.current?.retry(), []);
	const subscribe = useCallback((listener: (event: LiveEvent) => void) => {
		listeners.current.add(listener);
		return () => {
			listeners.current.delete(listener);
		};
	}, []);

	const value = useMemo<RealtimeValue>(
		() => ({
			status: has ? status : "offline",
			showNotice: has && (showNotice || limited),
			limited: has && limited,
			here,
			retry,
			subscribe,
		}),
		[has, status, showNotice, limited, here, retry, subscribe],
	);
	return (
		<RealtimeContext.Provider value={value}>
			{children}
		</RealtimeContext.Provider>
	);
}

/** `live` (events arrive), `connecting` (opening) or `offline` (down; the queries poll meanwhile). */
export function useRealtimeStatus(): RealtimeStatus {
	return useContext(RealtimeContext).status;
}

/** `here`, `retry`, `subscribe` and the notice flag, for the screens that need more than the status. */
export function useRealtime(): RealtimeValue {
	return useContext(RealtimeContext);
}

/** Calls `listener` with every live event (presence and notification ones too); the latest closure is used. */
export function useRealtimeEvents(listener: (event: LiveEvent) => void): void {
	const { subscribe } = useContext(RealtimeContext);
	const latest = useRef(listener);
	latest.current = listener;
	useEffect(() => subscribe((e) => latest.current(e)), [subscribe]);
}
