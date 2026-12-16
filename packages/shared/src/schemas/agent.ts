import { z } from "zod";
import { ColorName } from "../palette";
import { trimmed } from "./common";
import { isValidWebhookUrl } from "./oauth";
import { TokenDTO } from "./token";

export const AGENT_PROJECTS_MAX = 50;

export const CreateAgentInput = z.object({
	workspaceId: z.string(),
	name: trimmed(1, 60),
	avatarColor: ColorName.optional(),
	projectIds: z.array(z.string()).max(AGENT_PROJECTS_MAX).optional(),
});
export type CreateAgentInput = z.infer<typeof CreateAgentInput>;

export const UpdateAgentInput = z
	.object({
		name: trimmed(1, 60).optional(),
		avatarColor: ColorName.optional(),
	})
	.refine((v) => Object.values(v).some((x) => x !== undefined), {
		message: "Nothing to update",
	});
export type UpdateAgentInput = z.infer<typeof UpdateAgentInput>;

export const WebhookPause = z.enum(["failures", "secret"]);
export type WebhookPause = z.infer<typeof WebhookPause>;

export const AgentWebhookDTO = z.object({
	url: z.string(),
	/** Last HTTP status; `0` when nothing answered (refused address, timeout, network). */
	lastStatus: z.number().nullable(),
	lastAt: z.number().nullable(),
	/** The admin marked this address as a local-network one (private addresses allowed). */
	allowPrivate: z.boolean(),
	/** Why deliveries stopped: 10 failures in a row, or the secret can no longer be read (rotate it). */
	paused: WebhookPause.nullable(),
});
export type AgentWebhookDTO = z.infer<typeof AgentWebhookDTO>;

export const AgentDTO = z.object({
	id: z.string(),
	name: z.string(),
	avatarUrl: z.string().nullable(),
	avatarColor: ColorName,
	createdAt: z.number(),
	disabled: z.boolean(),
	webhook: AgentWebhookDTO.nullable(),
	/** Live (not revoked, not expired) tokens. */
	tokens: z.number(),
});
export type AgentDTO = z.infer<typeof AgentDTO>;

/**
 * A live token of an agent whose creator was never recorded (made with 1.0.0):
 * disabling its creator cannot revoke it, so admins review these by hand.
 */
export const UnattributedAgentTokenDTO = TokenDTO.extend({
	agentId: z.string(),
	agentName: z.string(),
});
export type UnattributedAgentTokenDTO = z.infer<
	typeof UnattributedAgentTokenDTO
>;

/** `url: null` removes the webhook. http or https; private-network policy is checked in the server. */
export const SetAgentWebhookInput = z.object({
	url: z
		.string()
		.max(2000)
		.refine(isValidWebhookUrl, {
			message: "Use an http or https address without credentials or fragment",
		})
		.nullable(),
	rotateSecret: z.boolean().optional(),
	/** "Local network": allow private addresses (10/8, 172.16/12, 192.168/16, loopback). Omitted: kept for the same address, off for a new one. */
	allowPrivate: z.boolean().optional(),
	/** Start deliveries again after a pause for failures. */
	resume: z.boolean().optional(),
});
export type SetAgentWebhookInput = z.infer<typeof SetAgentWebhookInput>;

/** One MCP session (one `agentSessionId` stored on each event it caused). */
export const AgentSessionDTO = z.object({
	id: z.string(),
	userId: z.string(),
	tokenId: z.string().nullable(),
	tokenName: z.string().nullable(),
	clientName: z.string().nullable(),
	startedAt: z.number(),
	lastSeenAt: z.number(),
	/** Task changes it made. */
	changes: z.number(),
	/** Changes an undo of the whole session would still take: not undone yet, of an undoable kind. */
	pending: z.number(),
	undoneAt: z.number().nullable(),
});
export type AgentSessionDTO = z.infer<typeof AgentSessionDTO>;

/** "Taken by X until 15:30": a notice between agents, not a lock. */
export const TaskClaimDTO = z.object({
	userId: z.string(),
	name: z.string(),
	expiresAt: z.number(),
});
export type TaskClaimDTO = z.infer<typeof TaskClaimDTO>;
