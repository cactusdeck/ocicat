import { z } from "zod";
import { ColorName } from "../palette";
import { trimmed } from "./common";
import { isValidWebhookUrl } from "./oauth";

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

export const AgentWebhookDTO = z.object({
	url: z.string(),
	lastStatus: z.number().nullable(),
	lastAt: z.number().nullable(),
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
