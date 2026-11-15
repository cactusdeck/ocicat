import type { AgentSessionDTO } from "@cactusdeck/pulso-shared";
import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { api } from "./client";
import { checked, get } from "./queries";
import { invalidateTaskSearch } from "./search";
import { invalidateTaskDetails } from "./tasks";

/** Why an undo did not apply (`UndoReason` of core). */
export type UndoReason = "changed_since" | "not_undoable" | "forbidden";

export interface UndoEventResult {
	undone: boolean;
	reason?: UndoReason;
}

export interface UndoSessionResult {
	undone: number;
	skipped: { eventId: string; reason: UndoReason }[];
}

export const agentSessionKeys = {
	list: (ws: string) => ["workspaces", ws, "agent-sessions"] as const,
};

const wsPath = (ws: string) => `/workspaces/${encodeURIComponent(ws)}`;

/** An undo changes tasks, their history and the sessions list: everything that shows them asks again. */
function refreshAfterUndo(qc: QueryClient, ws?: string) {
	void invalidateTaskDetails(qc);
	void invalidateTaskSearch(qc);
	void qc.invalidateQueries({
		queryKey: ["workspaces"],
		predicate: (q) =>
			(q.queryKey[2] === "projects" && q.queryKey[3] === "detail") ||
			(ws !== undefined &&
				q.queryKey[1] === ws &&
				q.queryKey[2] === "agent-sessions"),
	});
}

/** Recent agent sessions of the workspace: the person's own, or everybody's for an admin. */
export function useAgentSessions(ws: string | undefined) {
	return useQuery({
		queryKey: agentSessionKeys.list(ws ?? ""),
		enabled: Boolean(ws),
		queryFn: async ({ signal }) =>
			checked(
				await get<AgentSessionDTO[]>(
					`${wsPath(ws ?? "")}/agent-sessions`,
					signal,
				),
				(s) => s.AgentSessionDTO.array(),
			),
	});
}

/** Undoes one history event. A refusal is an answer (`undone: false`), not an error. */
export function useUndoEvent(workspaceId: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (eventId: string) =>
			api<UndoEventResult>(
				"POST",
				`/events/${encodeURIComponent(eventId)}/undo`,
			),
		onSuccess: () => refreshAfterUndo(qc, workspaceId),
	});
}

/** Undoes a whole session; what could not be undone comes back in `skipped`. */
export function useUndoSession(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (sessionId: string) =>
			api<UndoSessionResult>(
				"POST",
				`${wsPath(ws)}/agent-sessions/${encodeURIComponent(sessionId)}/undo`,
			),
		onSuccess: () => refreshAfterUndo(qc, ws),
	});
}
