import {
	AgentWebhookDTO,
	ClientRegistrationInput,
	TaskClaimDTO,
	TokenDTO,
	TokenScope,
} from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import {
	expectDefined,
	makeAgentWebhook,
	makeApiToken,
	makeOauthClient,
	makeOauthCode,
	makeOauthRefresh,
	makeTaskClaim,
	makeWebhookDelivery,
	seedProject,
	seedTask,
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

	it("store a task claim and a webhook delivery that read back as the shared shapes", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const user = await seedUser(ctx, { name: "Agente" });
		const { project, statuses } = await seedProject(ctx, {
			workspaceId: ws.id,
		});
		const task = await seedTask(ctx, {
			projectId: project.id,
			statusId: expectDefined(statuses[0]).id,
		});
		const claim = await makeTaskClaim(ctx, {
			taskId: task.id,
			userId: user.id,
		});
		expect(
			TaskClaimDTO.parse({
				userId: claim.userId,
				name: user.name,
				expiresAt: claim.expiresAt,
			}),
		).toEqual({
			userId: user.id,
			name: "Agente",
			expiresAt: claim.expiresAt,
		});
		// No shared schema exists for a delivery or a refresh row: only their literal shape is fixed.
		const delivery = await makeWebhookDelivery(ctx, {
			userId: user.id,
			taskId: task.id,
		});
		expect(JSON.parse(delivery.body)).toEqual({});
		expect(["pending", "done", "failed"]).toContain(delivery.state);
	});
});
