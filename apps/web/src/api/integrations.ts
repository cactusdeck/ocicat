import type {
	CreatedGithubIntegrationDTO,
	CreateGithubIntegrationInput,
	GithubIntegrationDTO,
	UpdateGithubIntegrationInput,
} from "@cactusdeck/pulso-shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";
import { checked, get } from "./queries";

/** GitHub integrations (Integraciones → GitHub): admins of the workspace, with a session only. */
export const integrationKeys = {
	github: (ws: string) => ["workspaces", ws, "integrations", "github"] as const,
};

const integrationPath = (id: string) =>
	`/integrations/${encodeURIComponent(id)}`;
const githubPath = (ws: string) =>
	`/workspaces/${encodeURIComponent(ws)}/integrations/github`;

export function useGithubIntegrations(ws: string | undefined) {
	return useQuery({
		queryKey: integrationKeys.github(ws ?? ""),
		enabled: Boolean(ws),
		queryFn: async ({ signal }) =>
			checked(
				await get<GithubIntegrationDTO[]>(githubPath(ws ?? ""), signal),
				(s) => s.GithubIntegrationDTO.array(),
			),
	});
}

/** Connects a repository. The answer carries the secret: never kept in the cache. */
export function useConnectGithub(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		gcTime: 0,
		mutationFn: async (input: CreateGithubIntegrationInput) =>
			checked(
				await api<CreatedGithubIntegrationDTO>("POST", githubPath(ws), input),
				(s) => s.CreatedGithubIntegrationDTO,
			),
		onSuccess: () =>
			qc.invalidateQueries({ queryKey: integrationKeys.github(ws) }),
	});
}

/** Turns a move on or off (or renames it); the list takes the answer at once. */
export function useUpdateGithubIntegration(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({
			id,
			...patch
		}: UpdateGithubIntegrationInput & { id: string }) =>
			checked(
				await api<GithubIntegrationDTO>("PATCH", integrationPath(id), patch),
				(s) => s.GithubIntegrationDTO,
			),
		onSuccess: (saved) => {
			qc.setQueryData<GithubIntegrationDTO[]>(
				integrationKeys.github(ws),
				(list) => list?.map((x) => (x.id === saved.id ? saved : x)),
			);
			return qc.invalidateQueries({ queryKey: integrationKeys.github(ws) });
		},
	});
}

/** A new secret; the old one stops at once. The answer carries it: never kept in the cache. */
export function useRotateGithubSecret(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		gcTime: 0,
		mutationFn: async (id: string) =>
			checked(
				await api<CreatedGithubIntegrationDTO>(
					"POST",
					`${integrationPath(id)}/rotate-secret`,
				),
				(s) => s.CreatedGithubIntegrationDTO,
			),
		onSuccess: () =>
			qc.invalidateQueries({ queryKey: integrationKeys.github(ws) }),
	});
}

/** Disconnects the repository; the links it made stay with their tasks. */
export function useDisconnectGithub(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => api<void>("DELETE", integrationPath(id)),
		onSuccess: () =>
			qc.invalidateQueries({ queryKey: integrationKeys.github(ws) }),
	});
}
