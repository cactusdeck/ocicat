import type {
	CreatedTokenDTO,
	CreateTokenInput,
	TokenDTO,
} from "@cactusdeck/pulso-shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";
import { checked, get } from "./queries";

/** One recent MCP session of the signed-in person, as `GET …/mcp-connections` answers. */
export interface McpSessionDTO {
	id: string;
	clientName: string | null;
	startedAt: number;
	/** Null: connected, but no tool used yet (the first call is the "it works" signal). */
	lastCallAt: number | null;
	tools: string[];
}

/** An agent's session as an admin sees it: no id (it starts with the token's prefix). */
export type AgentMcpSessionDTO = Omit<McpSessionDTO, "id">;

export const tokenKeys = {
	list: (ws: string) => ["workspaces", ws, "tokens"] as const,
	connections: (ws: string) => ["workspaces", ws, "mcp-connections"] as const,
};

const wsPath = (ws: string) => `/workspaces/${encodeURIComponent(ws)}`;

/** The signed-in person's own tokens in this workspace (revoked ones included). */
export function useTokens(ws: string | undefined) {
	return useQuery({
		queryKey: tokenKeys.list(ws ?? ""),
		enabled: Boolean(ws),
		queryFn: async ({ signal }) =>
			checked(
				await get<TokenDTO[]>(`${wsPath(ws ?? "")}/tokens`, signal),
				(s) => s.TokenDTO.array(),
			),
	});
}

/** The answer carries the secret once: the caller keeps it in state, never in the cache. */
export function useCreateToken(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		// Its answer carries the secret: keep it in the cache for no longer than the call itself.
		gcTime: 0,
		mutationFn: async (input: CreateTokenInput) =>
			checked(
				await api<CreatedTokenDTO>("POST", `${wsPath(ws)}/tokens`, input),
				(s) => s.CreatedTokenDTO,
			),
		onSuccess: () => qc.invalidateQueries({ queryKey: tokenKeys.list(ws) }),
	});
}

export function useRevokeToken(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) =>
			api<void>("DELETE", `/tokens/${encodeURIComponent(id)}`),
		// Also after a failure: "already gone" means the list on screen is the stale one.
		onSettled: () => qc.invalidateQueries({ queryKey: tokenKeys.list(ws) }),
	});
}

/** "Probar conexión": refreshed by the targeted `mcp` live event (see realtime/invalidate.ts). */
export function useMcpConnections(ws: string | undefined) {
	return useQuery({
		queryKey: tokenKeys.connections(ws ?? ""),
		enabled: Boolean(ws),
		queryFn: async ({ signal }) =>
			(
				await get<{ sessions: McpSessionDTO[] }>(
					`${wsPath(ws ?? "")}/mcp-connections`,
					signal,
				)
			).sessions,
	});
}
