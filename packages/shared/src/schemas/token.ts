import { z } from "zod";
import { MAX_TOKENS_PER_USER, TOKEN_SCOPES } from "../tokenFormat";
import { trimmed } from "./common";

export const TokenScope = z.enum(TOKEN_SCOPES);
export type TokenScope = z.infer<typeof TokenScope>;

export const TOKEN_EXPIRY_DAYS = [7, 30, 90, 365] as const;
export const TOKEN_PROJECTS_MAX = 50;
export { MAX_TOKENS_PER_USER };

/** A token belongs to ONE workspace; `projectIds: null` means every project the person can see there. */
export const CreateTokenInput = z.object({
	workspaceId: z.string(),
	name: trimmed(1, 60),
	scope: TokenScope,
	projectIds: z.array(z.string()).max(TOKEN_PROJECTS_MAX).nullable(),
	expiresInDays: z
		.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365)])
		.nullable(),
});
export type CreateTokenInput = z.infer<typeof CreateTokenInput>;

export const TokenDTO = z.object({
	id: z.string(),
	workspaceId: z.string(),
	name: z.string(),
	prefix: z.string(),
	scope: TokenScope,
	projectIds: z.array(z.string()).nullable(),
	createdAt: z.number(),
	lastUsedAt: z.number().nullable(),
	expiresAt: z.number().nullable(),
	revokedAt: z.number().nullable(),
	clientName: z.string().nullable(),
	kind: z.enum(["pat", "oauth"]),
});
export type TokenDTO = z.infer<typeof TokenDTO>;

/** Only the response of creating a token carries the secret, once. */
export const CreatedTokenDTO = TokenDTO.extend({ token: z.string() });
export type CreatedTokenDTO = z.infer<typeof CreatedTokenDTO>;
