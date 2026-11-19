import type {
	CreatedWebhookDTO,
	CreateWebhookInput,
	UpdateWebhookInput,
	WebhookDeliveryDTO,
	WebhookDTO,
} from "@cactusdeck/pulso-shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";
import { checked, get } from "./queries";

/** Workspace webhooks (Integraciones → Webhooks): admins of the workspace, with a session only. */
export const webhookKeys = {
	list: (ws: string) => ["workspaces", ws, "webhooks"] as const,
	deliveries: (id: string) => ["webhooks", id, "deliveries"] as const,
};

/** `secret` comes only when the webhook was just created or its secret rotated. */
export interface UpdatedWebhook {
	webhook: WebhookDTO;
	secret?: string;
}

const hookPath = (id: string) => `/webhooks/${encodeURIComponent(id)}`;

export function useWebhooks(ws: string | undefined) {
	return useQuery({
		queryKey: webhookKeys.list(ws ?? ""),
		enabled: Boolean(ws),
		queryFn: async ({ signal }) =>
			checked(
				await get<WebhookDTO[]>(
					`/workspaces/${encodeURIComponent(ws ?? "")}/webhooks`,
					signal,
				),
				(s) => s.WebhookDTO.array(),
			),
	});
}

/** The last deliveries of one webhook, newest first (its history asks only while open). */
export function useWebhookDeliveries(id: string) {
	return useQuery({
		queryKey: webhookKeys.deliveries(id),
		queryFn: async ({ signal }) =>
			checked(
				await get<WebhookDeliveryDTO[]>(`${hookPath(id)}/deliveries`, signal),
				(s) => s.WebhookDeliveryDTO.array(),
			),
	});
}

export function useCreateWebhook(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		// The answer carries the secret: never kept in the cache.
		gcTime: 0,
		mutationFn: async (input: CreateWebhookInput) =>
			checked(
				await api<CreatedWebhookDTO>(
					"POST",
					`/workspaces/${encodeURIComponent(ws)}/webhooks`,
					input,
				),
				(s) => s.CreatedWebhookDTO,
			),
		onSuccess: () => qc.invalidateQueries({ queryKey: webhookKeys.list(ws) }),
	});
}

export function useUpdateWebhook(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		// A rotation's answer carries the secret: never kept in the cache.
		gcTime: 0,
		mutationFn: async ({
			id,
			...patch
		}: UpdateWebhookInput & { id: string }) => {
			const result = await api<UpdatedWebhook>("PATCH", hookPath(id), patch);
			await checked(result.webhook, (s) => s.WebhookDTO);
			return result;
		},
		onSuccess: () => qc.invalidateQueries({ queryKey: webhookKeys.list(ws) }),
	});
}

export function useDeleteWebhook(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => api<void>("DELETE", hookPath(id)),
		onSuccess: () => qc.invalidateQueries({ queryKey: webhookKeys.list(ws) }),
	});
}

/**
 * "Probar" (a `ping`) and "Reenviar": the server sends at once and answers with the
 * delivery's result, which also changes the webhook's last status and its history.
 */
export function useSendWebhookNow(ws: string, webhookId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (
			what: { ping: true } | { redeliver: string },
		): Promise<WebhookDeliveryDTO> =>
			checked(
				await api<WebhookDeliveryDTO>(
					"POST",
					"ping" in what
						? `${hookPath(webhookId)}/ping`
						: `/webhook-deliveries/${encodeURIComponent(what.redeliver)}/redeliver`,
				),
				(s) => s.WebhookDeliveryDTO,
			),
		onSettled: () =>
			Promise.all([
				qc.invalidateQueries({ queryKey: webhookKeys.list(ws) }),
				qc.invalidateQueries({ queryKey: webhookKeys.deliveries(webhookId) }),
			]),
	});
}
