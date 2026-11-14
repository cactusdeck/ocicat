import {
	MutationCache,
	QueryCache,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { API_BASE, ApiError } from "../api/client";
import { queryKeys, shouldRetry } from "../api/queries";
import { isPolling, subscribeConnection } from "../realtime/status";
import { ToastProvider } from "../ui";

/** How often queries on screen ask again while the live connection is down. */
export const POLL_MS = 30_000;

const serverAnswers = () =>
	fetch(`${API_BASE}/instance`, { cache: "no-store" }).then(
		(r) => r.ok,
		() => false,
	);

/**
 * With the live connection nothing is polled (events say what changed); without it every query on
 * screen asks again every 30 s, as well as when the focus returns. `me` and `instance` are left out:
 * the guards replace the whole app with an error when either fails, and a server that is down must
 * not blank a page that still shows its data. Returns the stop.
 */
export function pollWhileDown(
	qc: QueryClient,
	timers: {
		setInterval?: (fn: () => void, ms: number) => unknown;
		clearInterval?: (handle: unknown) => void;
	} = {},
): () => void {
	const set = timers.setInterval ?? ((fn, ms) => setInterval(fn, ms));
	const clear =
		timers.clearInterval ??
		((h) => clearInterval(h as ReturnType<typeof setInterval>));
	let handle: unknown = null;
	const sync = () => {
		if (isPolling() && handle === null) {
			handle = set(() => {
				// A server that does not answer would turn every screen on view into its error state:
				// ask something tiny first, and refetch only if it is there.
				void serverAnswers().then((up) => {
					if (!up) return;
					void qc.refetchQueries({
						type: "active",
						predicate: (q) =>
							q.queryKey[0] !== "me" && q.queryKey[0] !== "instance",
					});
				});
			}, POLL_MS);
		} else if (!isPolling() && handle !== null) {
			clear(handle);
			handle = null;
		}
	};
	sync();
	const off = subscribeConnection(sync);
	return () => {
		off();
		if (handle !== null) clear(handle);
		handle = null;
	};
}

/**
 * A 401 on anything that needs a session means it ended: refetching `me` makes the route guard
 * (which watches `me`) send the person to /login?next=…. Auth mutations opt out through `meta.public`.
 */
export function createQueryClient() {
	const sessionEnded = (
		error: unknown,
		meta: Record<string, unknown> | undefined,
	) => {
		if (!(error instanceof ApiError) || error.status !== 401) return;
		if (meta?.public) return;
		void client.invalidateQueries({ queryKey: queryKeys.me });
	};
	const client: QueryClient = new QueryClient({
		queryCache: new QueryCache({
			onError: (error, query) => {
				if (query.queryKey[0] !== "me") sessionEnded(error, query.meta);
			},
		}),
		mutationCache: new MutationCache({
			onError: (error, _v, _c, mutation) => sessionEnded(error, mutation.meta),
		}),
		defaultOptions: {
			queries: { retry: shouldRetry, staleTime: 30_000 },
		},
	});
	return client;
}

/** Locale needs no provider (see i18n/useT); the theme is applied by the inline script and useTheme. */
export function Providers({ children }: { children: ReactNode }) {
	const [client] = useState(createQueryClient);
	return (
		<QueryClientProvider client={client}>
			<ToastProvider>{children}</ToastProvider>
		</QueryClientProvider>
	);
}
