import {
	MutationCache,
	QueryCache,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { ApiError } from "../api/client";
import { queryKeys, shouldRetry } from "../api/queries";
import { isPolling } from "../realtime/status";
import { ToastProvider } from "../ui";

/** How often queries on screen ask again while the live connection is down. */
export const POLL_MS = 30_000;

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
			queries: {
				retry: shouldRetry,
				staleTime: 30_000,
				// With the live connection nothing is polled (events say what changed); without it
				// every query on screen asks again every 30 s, as well as when the focus returns.
				refetchInterval: () => (isPolling() ? POLL_MS : false),
			},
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
