import {
	AgentWebhookDTO,
	ClientRegistrationInput,
	TokenDTO,
	TokenScope,
} from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import {
	makeAgentWebhook,
	makeApiToken,
	makeOauthClient,
	makeOauthCode,
	makeOauthRefresh,
	seedUser,
	seedWorkspace,
} from "./fixtures";
import { createTestCtx } from "./harness";

describe("agent fixtures", () => {
	it("store defaults that parse with the shared schemas", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const user = await seedUser(ctx);
		const client = await makeOauthClient(ctx);
		const token = await makeApiToken(ctx, {
			userId: user.id,
			workspaceId: ws.id,
		});
		const code = await makeOauthCode(ctx, {
			userId: user.id,
			workspaceId: ws.id,
			clientId: client.id,
		});
		const refresh = await makeOauthRefresh(ctx, { tokenId: token.id });
		const hook = await makeAgentWebhook(ctx, { userId: user.id });

		expect(
			ClientRegistrationInput.parse({
				client_name: client.name,
				redirect_uris: JSON.parse(client.redirectUris),
			}),
		).toBeDefined();
		expect(
			TokenDTO.parse({
				id: token.id,
				workspaceId: token.workspaceId,
				name: token.name,
				prefix: token.prefix,
				scope: token.scope,
				projectIds: token.projectIds && JSON.parse(token.projectIds),
				createdAt: token.createdAt,
				lastUsedAt: token.lastUsedAt,
				expiresAt: token.expiresAt,
				revokedAt: token.revokedAt,
				clientName: null,
				kind: token.kind,
			}),
		).toBeDefined();
		expect(TokenScope.parse(code.scope)).toBe(code.scope);
		expect(token.prefix).toMatch(/^[A-Za-z0-9]{8}$/);
		expect(code.codeChallenge.length).toBeGreaterThanOrEqual(43);
		expect(refresh.familyId).toBeTruthy();
		expect(
			AgentWebhookDTO.parse({
				url: hook.url,
				lastStatus: hook.lastStatus,
				lastAt: hook.lastAt,
				allowPrivate: hook.allowPrivate,
				paused: null,
			}),
		).toBeDefined();
	});
});
