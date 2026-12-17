import type { ThemeDTO } from "@ocicat/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { queryKeys } from "../api/queries";
import { makeTheme } from "./fixtures";
import { makeDb } from "./handlers";
import { publishedInstance } from "./themeHandlers";

/**
 * A query cache that already holds the installation's public document and, for each space given,
 * its theme, kept fresh: a component that reads the theme (the brand and loading marks) renders
 * with it and asks the network for nothing.
 */
export function themedQueries(
	options: {
		instance?: Partial<ThemeDTO>;
		spaces?: Record<string, Partial<ThemeDTO>>;
	} = {},
) {
	const client = new QueryClient({
		defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } },
	});
	const db = makeDb({ theme: makeTheme(options.instance) });
	client.setQueryData(queryKeys.ocicatJson, publishedInstance(db));
	for (const [id, theme] of Object.entries(options.spaces ?? {}))
		client.setQueryData(
			queryKeys.workspaceTheme(id),
			makeTheme({ ...options.instance, ...theme, workspaceId: id }),
		);
	function wrapper({ children }: { children: ReactNode }) {
		return (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		);
	}
	return { client, wrapper };
}
