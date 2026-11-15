import {
	MutationCache,
	QueryCache,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { ApiError } from "../api/client";
import { queryKeys, shouldRetry } from "../api/queries";
import { ToastProvider } from "../ui";
import { ThemeLinkSync } from "./workspaceTheme";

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
			<ThemeLinkSync />
			<ToastProvider>{children}</ToastProvider>
		</QueryClientProvider>
	);
}
