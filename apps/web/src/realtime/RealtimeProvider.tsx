import type { LiveEvent, PresenceScope } from "@cactusdeck/pulso-shared";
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
import { setConnectionState } from "./status";

/** A connection that stays down this long is worth telling the person about. */
export const OFFLINE_NOTICE_MS = 10_000;
/** After `bye access` the access is checked again (`me`) and, if still there, the connection tried once more. */
const RECHECK_ACCESS_MS = 30_000;

interface RealtimeValue {
	status: RealtimeStatus;
	/** True once the connection has been down for `OFFLINE_NOTICE_MS` (and until it is live again). */
	showNotice: boolean;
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
}

/** Observers read `refetchInterval` when they render or fetch: after a change of connection they must read it again. */
function reevaluateIntervals(qc: QueryClient) {
	for (const query of qc.getQueryCache().findAll({ type: "active" }))
		for (const observer of query.observers)
			observer.setOptions(observer.options);
}

function wsUrl(): string {
	const { protocol, host } = window.location;
	return `${protocol === "https:" ? "wss" : "ws"}://${host}/api/v1/realtime`;
}

/**
 * The live connection of this tab, open while a workspace is: events turn into refreshes of what is
 * on screen (see `invalidateFor`), and when the connection is down the queries ask again every 30 s
 * (`createQueryClient`). One per tab: mount it once, under the query client.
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
		const next = createRealtimeClient({
			url: wsUrl(),
			...(c.random ? { random: c.random } : {}),
			...timers,
			onStatus(s) {
				setStatus(s);
				setConnectionState(s);
				reevaluateIntervals(qc);
			},
			onEvent(event) {
				if ("workspaceId" in event && event.workspaceId !== workspace.current)
					return;
				batcher.push(event);
				for (const l of [...listeners.current]) l(event);
			},
			onResync() {
				void qc.invalidateQueries();
			},
			onBye() {
				// The session or the access is gone: ask who this is now, and come back once if it is still allowed.
				void qc.invalidateQueries({ queryKey: queryKeys.me }).then(() => {
					recheck = setTimer(() => next.retry(), RECHECK_ACCESS_MS);
				});
			},
		});
		client.current = next;
		next.here(pendingScopes.current);
		setConnectionState("connecting");
		next.start(workspace.current ?? "");
		return () => {
			if (recheck !== null) clearTimer(recheck);
			batcher.cancel();
			next.stop();
			client.current = null;
			setConnectionState("idle");
			reevaluateIntervals(qc);
		};
	}, [has, qc]);

	useEffect(() => {
		if (workspaceId) client.current?.watch(workspaceId);
	}, [workspaceId]);

	// Down for 10 s in a row: say so. Live again: the notice goes.
	useEffect(() => {
		if (status === "live") {
			setShowNotice(false);
			return;
		}
		const c = cfg.current ?? {};
		const setTimer = c.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
		const clearTimer =
			c.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
		const handle = setTimer(() => setShowNotice(true), OFFLINE_NOTICE_MS);
		return () => clearTimer(handle);
	}, [status]);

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
			showNotice,
			here,
			retry,
			subscribe,
		}),
		[has, status, showNotice, here, retry, subscribe],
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
