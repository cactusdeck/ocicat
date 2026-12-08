// The scripted agent's side of MCP, inside the worker: the server's own tools
// on an `McpServer`, and the MCP SDK's client talking to it over its in-memory
// transport, with a token of the seed's agent member. No language model: the
// page's script decides what is called.
import {
	type Actor,
	authenticateToken,
	createAgentToken,
	listAgentTokens,
	resolveSession,
	revokeAgentToken,
	users,
	workspaces,
} from "@cactusdeck/pulso-core";
import { createIntake } from "@cactusdeck/pulso-server/src/intake";
import { localeOf } from "@cactusdeck/pulso-server/src/mcp/format";
import { registerTools } from "@cactusdeck/pulso-server/src/mcp/tools";
import { createRateLimiter } from "@cactusdeck/pulso-server/src/rateLimit";
import { type Text, TOOL_CALLS_PER_MIN } from "@cactusdeck/pulso-shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { jsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/types.js";
import { asc, eq } from "drizzle-orm";
import { PRODUCT } from "../../../../scripts/product.mjs";
import type { DemoApp } from "../demoApp";

export type ToolResult = {
	ok: boolean;
	/** What the tool answered: compact JSON, or the error in words. */
	text: string;
};

export type AgentSession = {
	call(tool: string, args: Record<string, unknown>): Promise<ToolResult>;
	close(): Promise<void>;
};

/** The token's name, as Settings → Agents shows it. */
export const AGENT_TOKEN_NAME: Text = {
	es: "Agente de la demo (guion)",
	en: "Scripted demo agent",
};

/**
 * The SDK's default validator compiles with `new Function`, which the site's
 * CSP forbids. The server's tools declare no output schema and ask the client
 * nothing, so there is never anything for it to validate here.
 */
const noValidation = {
	getValidator: () => (input: unknown) => ({
		valid: true as const,
		data: input,
		errorMessage: undefined,
	}),
} as unknown as jsonSchemaValidator;

/** A new write token of the agent, made by the owner as in Settings → Agents. */
async function agentToken(
	app: DemoApp,
): Promise<{ raw: string; name: string }> {
	const { ctx } = app;
	const [agent] = await ctx.db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.kind, "agent"))
		.orderBy(asc(users.createdAt))
		.limit(1);
	const [workspace] = await ctx.db
		.select({ id: workspaces.id })
		.from(workspaces)
		.orderBy(asc(workspaces.createdAt))
		.limit(1);
	const owner = await resolveSession(ctx, await app.signInOwner());
	if (!agent || !workspace || !owner)
		throw new Error("the demo's studio has no agent");
	const name = AGENT_TOKEN_NAME[await localeOf(ctx, owner.actor)];
	// One token at a time: earlier ones of this script are revoked.
	const ours = new Set(Object.values(AGENT_TOKEN_NAME));
	for (const token of await listAgentTokens(ctx, owner.actor, agent.id))
		if (ours.has(token.name) && token.revokedAt === null)
			await revokeAgentToken(ctx, owner.actor, agent.id, token.id);
	const made = await createAgentToken(ctx, owner.actor, agent.id, {
		workspaceId: workspace.id,
		name,
		scope: "write",
		projectIds: null,
		expiresInDays: 7,
	});
	return { raw: made.token, name };
}

export async function openAgentSession(app: DemoApp): Promise<AgentSession> {
	const { ctx } = app;
	const { raw, name } = await agentToken(app);
	const found = await authenticateToken(ctx, raw, ctx.now(), { via: "mcp" });
	if (found?.actor.kind !== "user" || !found.actor.token)
		throw new Error("the demo's agent token does not work");
	const sessionId = `demo.mcp-${ctx.newId().slice(0, 16)}`;
	const actor: Actor = {
		...found.actor,
		via: "mcp",
		agentSessionId: sessionId,
		token: { ...found.actor.token, clientName: name },
	};

	const server = new McpServer(
		{ name: PRODUCT.slug, version: ctx.version },
		{ jsonSchemaValidator: noValidation },
	);
	registerTools(
		server,
		{
			ctx,
			limiter: createRateLimiter({
				limit: TOOL_CALLS_PER_MIN,
				windowMs: 60_000,
				now: () => ctx.now(),
			}),
			sessionKey: sessionId,
			timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
			intake: createIntake(),
		},
		"write",
	);
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	// What the HTTP route does for each request: say who is calling.
	const send = clientSide.send.bind(clientSide);
	clientSide.send = (message, options) =>
		send(message, {
			...options,
			authInfo: {
				token: "",
				clientId: PRODUCT.slug,
				scopes: ["write"],
				extra: { actor },
			},
		});
	await server.connect(serverSide);
	const client = new Client(
		{ name, version: ctx.version },
		{ jsonSchemaValidator: noValidation },
	);
	await client.connect(clientSide);

	return {
		async call(name, args) {
			const result = await client.callTool({ name, arguments: args });
			const content = result.content as { type: string; text?: string }[];
			return {
				ok: result.isError !== true,
				text: content.map((c) => c.text ?? "").join("\n"),
			};
		},
		async close() {
			await client.close();
			await server.close();
		},
	};
}
