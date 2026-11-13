import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { shouldRetry } from "../api/queries";
import { ToastProvider } from "../ui";

function createQueryClient() {
	return new QueryClient({
		defaultOptions: {
			queries: { retry: shouldRetry, staleTime: 30_000 },
		},
	});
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
