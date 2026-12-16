import type {
	AgentDTO,
	AgentWebhookDTO,
	CreateAgentInput,
	CreatedTokenDTO,
	CreateTokenInput,
	SetAgentWebhookInput,
	TokenDTO,
	UnattributedAgentTokenDTO,
	UpdateAgentInput,
} from "@ocicat/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";
import { checked, get } from "./queries";
import type { AgentMcpSessionDTO } from "./tokens";

export const agentKeys = {
	list: (ws: string) => ["workspaces", ws, "agents"] as const,
	tokens: (ws: string, agentId: string) =>
		["workspaces", ws, "agents", agentId, "tokens"] as const,
	/** Under `list`: whatever refreshes the agents refreshes it too. */
	unattributed: (ws: string) =>
		["workspaces", ws, "agents", "unattributed-tokens"] as const,
};

const wsPath = (ws: string) => `/workspaces/${encodeURIComponent(ws)}`;
const agentPath = (id: string) => `/agents/${encodeURIComponent(id)}`;

/** Agent members of the workspace (admins only: anyone else gets 404). */
export function useAgents(ws: string | undefined, enabled = true) {
	return useQuery({
		queryKey: agentKeys.list(ws ?? ""),
		enabled: Boolean(ws) && enabled,
		queryFn: async ({ signal }) =>
			checked(
				await get<AgentDTO[]>(`${wsPath(ws ?? "")}/agents`, signal),
				(s) => s.AgentDTO.array(),
			),
	});
}

/** Everything an agent change can touch: its row, and the people lists that show it. */
function useRefresh(ws: string) {
	const qc = useQueryClient();
	return () =>
		Promise.all([
			qc.invalidateQueries({ queryKey: agentKeys.list(ws) }),
			qc.invalidateQueries({ queryKey: ["workspaces", ws, "members"] }),
		]);
}

export function useCreateAgent(ws: string) {
	const refresh = useRefresh(ws);
	return useMutation({
		mutationFn: async (input: Omit<CreateAgentInput, "workspaceId">) =>
			checked(
				await api<AgentDTO>("POST", `${wsPath(ws)}/agents`, input),
				(s) => s.AgentDTO,
			),
		onSuccess: refresh,
	});
}

export function useUpdateAgent(ws: string) {
	const refresh = useRefresh(ws);
	return useMutation({
		mutationFn: async ({ id, ...patch }: UpdateAgentInput & { id: string }) =>
			checked(
				await api<AgentDTO>("PATCH", agentPath(id), patch),
				(s) => s.AgentDTO,
			),
		onSuccess: refresh,
	});
}

export function useSetAgentDisabled(ws: string) {
	const refresh = useRefresh(ws);
	return useMutation({
		mutationFn: async ({ id, disabled }: { id: string; disabled: boolean }) =>
			checked(
				await api<AgentDTO>(
					"POST",
					`${agentPath(id)}/${disabled ? "disable" : "enable"}`,
				),
				(s) => s.AgentDTO,
			),
		onSuccess: refresh,
	});
}

export function useAgentTokens(ws: string, agentId: string, enabled = true) {
	return useQuery({
		queryKey: agentKeys.tokens(ws, agentId),
		enabled,
		queryFn: async ({ signal }) =>
			checked(
				await get<TokenDTO[]>(`${agentPath(agentId)}/tokens`, signal),
				(s) => s.TokenDTO.array(),
			),
	});
}

/** The live agent tokens made before Ocicat recorded who made them (admins only). */
export function useUnattributedAgentTokens(ws: string | undefined) {
	return useQuery({
		queryKey: agentKeys.unattributed(ws ?? ""),
		enabled: Boolean(ws),
		queryFn: async ({ signal }) =>
			checked(
				await get<UnattributedAgentTokenDTO[]>(
					`${wsPath(ws ?? "")}/agent-tokens/unattributed`,
					signal,
				),
				(s) => s.UnattributedAgentTokenDTO.array(),
			),
	});
}

/** Revokes one of them through its agent's token route; the lists refresh once settled. */
export function useRevokeUnattributedToken(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (token: { id: string; agentId: string }) =>
			api<void>(
				"DELETE",
				`${agentPath(token.agentId)}/tokens/${encodeURIComponent(token.id)}`,
			),
		onSettled: () => qc.invalidateQueries({ queryKey: agentKeys.list(ws) }),
	});
}

/** An admin's "Probar conexión" for one agent (the agent has no browser session of its own). */
export function useAgentConnections(agentId: string | undefined) {
	return useQuery({
		queryKey: ["agents", agentId ?? "", "mcp-connections"] as const,
		enabled: Boolean(agentId),
		queryFn: async ({ signal }) =>
			(
				await get<{ sessions: AgentMcpSessionDTO[] }>(
					`${agentPath(agentId ?? "")}/mcp-connections`,
					signal,
				)
			).sessions,
	});
}

/** The answer carries the secret once: the caller keeps it in state, never in the cache. */
export function useCreateAgentToken(ws: string, agentId: string) {
	const qc = useQueryClient();
	return useMutation({
		gcTime: 0,
		mutationFn: async (input: CreateTokenInput) =>
			checked(
				await api<CreatedTokenDTO>(
					"POST",
					`${agentPath(agentId)}/tokens`,
					input,
				),
				(s) => s.CreatedTokenDTO,
			),
		onSuccess: () =>
			Promise.all([
				qc.invalidateQueries({ queryKey: agentKeys.tokens(ws, agentId) }),
				qc.invalidateQueries({ queryKey: agentKeys.list(ws) }),
			]),
	});
}

export function useRevokeAgentToken(ws: string, agentId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (tokenId: string) =>
			api<void>(
				"DELETE",
				`${agentPath(agentId)}/tokens/${encodeURIComponent(tokenId)}`,
			),
		onSettled: () =>
			Promise.all([
				qc.invalidateQueries({ queryKey: agentKeys.tokens(ws, agentId) }),
				qc.invalidateQueries({ queryKey: agentKeys.list(ws) }),
			]),
	});
}

/** `secret` is set only when the webhook was just created or its secret rotated. */
export interface WebhookResult {
	webhook: AgentWebhookDTO | null;
	secret: string | null;
}

export function useSetAgentWebhook(ws: string, agentId: string) {
	const qc = useQueryClient();
	return useMutation({
		// The answer may carry the webhook secret.
		gcTime: 0,
		mutationFn: (input: SetAgentWebhookInput) =>
			api<WebhookResult>("PUT", `${agentPath(agentId)}/webhook`, input),
		onSuccess: () => qc.invalidateQueries({ queryKey: agentKeys.list(ws) }),
	});
}

/** Project instructions for agents (Markdown, up to 20,000 characters). */
export function useSetAgentInstructions(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ id, text }: { id: string; text: string }) =>
			api<void>(
				"PATCH",
				`/projects/${encodeURIComponent(id)}/agent-instructions`,
				{
					agentInstructions: text,
				},
			),
		onSuccess: () =>
			qc.invalidateQueries({ queryKey: ["workspaces", ws, "projects"] }),
	});
}
