import type {
	MarkNotificationsInput,
	NotificationDTO,
	NotificationPageDTO,
} from "@cactusdeck/pulso-shared";
import {
	type InfiniteData,
	type QueryClient,
	useInfiniteQuery,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { inboxKeys } from "../realtime/invalidate";
import { api } from "./client";
import { checked, get } from "./queries";

export type InboxFilter = "unread" | "all";
type Pages = InfiniteData<NotificationPageDTO, string | null>;
interface Unread {
	unread: number;
}

/** Notices per request: "Ver más avisos" asks for the next ones. */
export const INBOX_PAGE_SIZE = 30;

/**
 * The lists live under `inboxKeys.all(ws)`, so the `notification` event refreshes the one on
 * screen. The unread number does NOT: it is asked once, and from then on it comes in the event
 * itself (and in the answer of every "mark as read"), so the badge never asks for a list.
 */
export const inboxQueryKeys = {
	unread: inboxKeys.unread,
	lists: (ws: string) => [...inboxKeys.all(ws), "list"] as const,
	list: (ws: string, filter: InboxFilter) =>
		[...inboxKeys.all(ws), "list", filter] as const,
};

const wsPath = (ws: string) => `/workspaces/${encodeURIComponent(ws)}`;
const postRead = (ws: string, input: MarkNotificationsInput) =>
	api<Unread>("POST", `${wsPath(ws)}/notifications/read`, input);

const unreadSchema = {
	parse(value: unknown) {
		if (typeof (value as Unread | null)?.unread !== "number")
			throw new Error("Unexpected unread response");
	},
};

/** How many notices wait for this person: asked once, then kept by the live event and by marking. */
export function useUnreadCount(ws: string | undefined) {
	return useQuery({
		queryKey: inboxQueryKeys.unread(ws ?? ""),
		enabled: Boolean(ws),
		queryFn: async ({ signal }) =>
			checked(
				await get<Unread>(`${wsPath(ws ?? "")}/notifications/unread`, signal),
				() => unreadSchema,
			),
		select: (data) => data.unread,
	});
}

/** The notices, newest first, a page at a time. */
export function useInbox(ws: string, filter: InboxFilter) {
	return useInfiniteQuery({
		queryKey: inboxQueryKeys.list(ws, filter),
		initialPageParam: null as string | null,
		queryFn: async ({ pageParam, signal }) => {
			const query = new URLSearchParams({ limit: String(INBOX_PAGE_SIZE) });
			if (filter === "unread") query.set("unread", "1");
			if (pageParam !== null) query.set("cursor", pageParam);
			return checked(
				await get<NotificationPageDTO>(
					`${wsPath(ws)}/notifications?${query.toString()}`,
					signal,
				),
				(s) => s.NotificationPageDTO,
			);
		},
		getNextPageParam: (last) => last.nextCursor ?? undefined,
	});
}

/**
 * Which number is the latest. Per client and workspace: `events` counts the live events applied,
 * `marks` numbers the "mark as read" requests. An answer is only a later fact than an event if no
 * event arrived since its request left, and only the newest request's answer counts.
 */
const ordering = new WeakMap<
	QueryClient,
	Map<string, { events: number; marks: number }>
>();
function orderOf(qc: QueryClient, ws: string) {
	const perWs = ordering.get(qc) ?? new Map();
	ordering.set(qc, perWs);
	const order = perWs.get(ws) ?? { events: 0, marks: 0 };
	perWs.set(ws, order);
	return order;
}

/** Puts a number as the unread count; a request for it still in flight is dropped, so it cannot land on top. */
function putUnread(qc: QueryClient, ws: string, unread: number) {
	void qc.cancelQueries(
		{ queryKey: inboxQueryKeys.unread(ws) },
		{ revert: false },
	);
	qc.setQueryData<Unread>(inboxQueryKeys.unread(ws), { unread });
}

/** The number a live `notification` event carries: the latest word, whatever is in flight. */
export function setUnread(qc: QueryClient, ws: string, unread: number) {
	orderOf(qc, ws).events++;
	putUnread(qc, ws, unread);
}

/** Starts a "mark as read" request: its answer is applied only if it is still the latest. */
function startMark(qc: QueryClient, ws: string) {
	const order = orderOf(qc, ws);
	const mine = ++order.marks;
	const eventsAtStart = order.events;
	return (unread: number) => {
		if (order.marks === mine && order.events === eventsAtStart)
			putUnread(qc, ws, unread);
	};
}

const mapItems = (
	qc: QueryClient,
	ws: string,
	change: (items: NotificationDTO[], filter: InboxFilter) => NotificationDTO[],
) => {
	for (const [key, data] of qc.getQueriesData<Pages>({
		queryKey: inboxQueryKeys.lists(ws),
	})) {
		if (!data) continue;
		const filter = key[4] as InboxFilter;
		qc.setQueryData<Pages>(key, {
			...data,
			pages: data.pages.map((page) => {
				const items = change(page.items, filter);
				return {
					...page,
					items,
					nextCursor: items.length === 0 ? null : page.nextCursor,
				};
			}),
		});
	}
};

export interface InboxMarking {
	/** Marks one notice read at once; true when a request was sent, false when it was already read or on its way. */
	markOne(item: NotificationDTO): Promise<boolean>;
	/** Marks everything read at once. */
	markAll(): Promise<boolean>;
}

/**
 * Marking is optimistic: the notice reads as read and the number goes down before the server
 * answers; a failure puts both back and asks the server again. Each notice is sent once, however
 * many times it is opened meanwhile.
 */
export function useInboxMarking(ws: string, onFail: () => void): InboxMarking {
	const qc = useQueryClient();
	const sent = useRef(new Set<string>());
	const reconcile = useCallback(() => {
		void qc.invalidateQueries({ queryKey: inboxKeys.all(ws) });
		void qc.invalidateQueries({ queryKey: inboxQueryKeys.unread(ws) });
	}, [qc, ws]);

	const markOne = useCallback(
		async (item: NotificationDTO) => {
			if (item.readAt !== null || sent.current.has(item.id)) return false;
			sent.current.add(item.id);
			// A notice of a task the person cannot see any more was never in the number.
			const counted = item.task !== null;
			const now = Date.now();
			mapItems(qc, ws, (items) =>
				items.map((n) => (n.id === item.id ? { ...n, readAt: now } : n)),
			);
			if (counted) {
				// A request for the number already on its way would land on top of the subtraction.
				void qc.cancelQueries(
					{ queryKey: inboxQueryKeys.unread(ws) },
					{ revert: false },
				);
				qc.setQueryData<Unread>(inboxQueryKeys.unread(ws), (old) =>
					old ? { unread: Math.max(0, old.unread - 1) } : old,
				);
			}
			const answer = startMark(qc, ws);
			try {
				answer((await postRead(ws, { ids: [item.id] })).unread);
			} catch {
				sent.current.delete(item.id);
				mapItems(qc, ws, (items) =>
					items.map((n) => (n.id === item.id ? { ...n, readAt: null } : n)),
				);
				if (counted)
					qc.setQueryData<Unread>(inboxQueryKeys.unread(ws), (old) =>
						old ? { unread: old.unread + 1 } : old,
					);
				reconcile();
				onFail();
			}
			return true;
		},
		[qc, ws, reconcile, onFail],
	);

	const markAll = useCallback(async () => {
		const lists = qc.getQueriesData<Pages>({
			queryKey: inboxQueryKeys.lists(ws),
		});
		const before = qc.getQueryData<Unread>(inboxQueryKeys.unread(ws));
		const now = Date.now();
		mapItems(qc, ws, (items, filter) =>
			filter === "unread"
				? []
				: items.map((n) => ({ ...n, readAt: n.readAt ?? now })),
		);
		putUnread(qc, ws, 0);
		const answer = startMark(qc, ws);
		try {
			answer((await postRead(ws, { all: true })).unread);
			return true;
		} catch {
			for (const [key, data] of lists) qc.setQueryData(key, data);
			if (before) qc.setQueryData(inboxQueryKeys.unread(ws), before);
			reconcile();
			onFail();
			return false;
		}
	}, [qc, ws, reconcile, onFail]);

	return { markOne, markAll };
}
