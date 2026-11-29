import { useMutation, useQueryClient } from "@tanstack/react-query";
import { adminKeys } from "./admin";
import { api } from "./client";
import { queryKeys } from "./queries";

/**
 * Settings → Agents & MCP, "Resume": lifts the workspace's token write pause.
 * `me` (and the workspace an installation admin looks at from outside) are
 * read again: the notice goes once they no longer say `tokenWritesPaused`.
 * Only the agents page (a lazy chunk) uses it.
 */
export function useResumeTokenWrites(workspaceId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: () =>
			api<void>(
				"DELETE",
				`/workspaces/${encodeURIComponent(workspaceId)}/token-write-guard`,
			),
		onSuccess: () =>
			Promise.all([
				qc.invalidateQueries({ queryKey: queryKeys.me }),
				// `adminKeys.workspace(…)`, whatever the address it was asked by.
				qc.invalidateQueries({
					queryKey: adminKeys.workspace("").slice(0, 2),
				}),
			]),
	});
}
