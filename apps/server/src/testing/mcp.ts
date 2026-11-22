import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { afterEach } from "vitest";
import type { Config } from "../config";
import { bootWork } from "./work";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
	for (const fn of cleanups.splice(0).reverse()) await fn();
});

/** What a tool answered: the text, whether it is an error, and the JSON of a success. */
export type ToolResult = {
	isError: boolean;
	text: string;
	data: Record<string, unknown>;
};

/** Calls a tool with the SDK client and parses the compact JSON of a success. */
export async function call(
	client: Client,
	name: string,
	args: Record<string, unknown> = {},
): Promise<ToolResult> {
	let res: Awaited<ReturnType<Client["callTool"]>>;
	try {
		res = await client.callTool({ name, arguments: args });
	} catch (err) {
		// A protocol-level refusal (invalid arguments, a tool that is not offered).
		if (err instanceof McpError)
			return { isError: true, text: err.message, data: {} };
		throw err;
	}
	const first = (res.content as { type: string; text?: string }[])[0];
	const text = first?.text ?? "";
	let data: Record<string, unknown> = {};
	if (!res.isError) data = JSON.parse(text) as Record<string, unknown>;
	return { isError: res.isError === true, text, data };
}

/** `bootWork()` plus a real HTTP server, so the SDK's own client talks to `/mcp`. */
export async function bootMcp(
	config: Partial<Config> = {},
	app: Parameters<typeof bootWork>[1] = {},
) {
	const w = await bootWork(config, app);
	const server = serve({
		fetch: w.t.app.fetch,
		port: 0,
		hostname: "127.0.0.1",
	});
	await new Promise<void>((resolve) => server.once("listening", resolve));
	const port = (server.address() as AddressInfo).port;
	const url = `http://127.0.0.1:${port}`;
	const clients: Client[] = [];
	cleanups.push(async () => {
		for (const c of clients.splice(0)) await c.close().catch(() => {});
		await w.t.mcp.stop();
		await new Promise<void>((resolve) => {
			server.close(() => resolve());
			if ("closeAllConnections" in server) server.closeAllConnections();
		});
	});
	return {
		...w,
		server,
		url,
		mcpUrl: `${url}/mcp`,
		/** A connected SDK client (initialize done) that sends `token` as Bearer. */
		async connect(
			token: string,
			opts: { name?: string; headers?: Record<string, string> } = {},
		): Promise<Client> {
			const client = new Client({
				name: opts.name ?? "Test Agent",
				version: "1.0",
			});
			await client.connect(
				new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
					requestInit: {
						headers: { authorization: `Bearer ${token}`, ...opts.headers },
					},
				}),
			);
			clients.push(client);
			return client;
		},
		/** A raw request to `/mcp`. */
		raw(init: {
			method?: string;
			token?: string;
			sessionId?: string;
			body?: unknown;
			headers?: Record<string, string>;
		}): Promise<Response> {
			const headers: Record<string, string> = {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				...init.headers,
			};
			if (init.token) headers.authorization = `Bearer ${init.token}`;
			if (init.sessionId) headers["mcp-session-id"] = init.sessionId;
			return fetch(`${url}/mcp`, {
				method: init.method ?? "POST",
				headers,
				...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
			});
		},
	};
}

/** What a tool answered, as text: an extension's reply need not be JSON. */
export async function ask(
	client: Client,
	name: string,
	args: Record<string, unknown> = {},
): Promise<{ isError: boolean; text: string }> {
	try {
		const res = await client.callTool({ name, arguments: args });
		const parts = res.content as { type: string; text?: string }[];
		return {
			isError: res.isError === true,
			text: parts.map((p) => p.text ?? "").join(""),
		};
	} catch (err) {
		if (err instanceof McpError) return { isError: true, text: err.message };
		throw err;
	}
}

export const INITIALIZE = {
	jsonrpc: "2.0",
	id: 1,
	method: "initialize",
	params: {
		protocolVersion: "2025-03-26",
		capabilities: {},
		clientInfo: { name: "raw", version: "1" },
	},
};
