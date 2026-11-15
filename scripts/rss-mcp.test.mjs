import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { closeSessions, openSessions } from "./rss-mcp.mjs";

const sdk = createRequire(
	fileURLToPath(new URL("../apps/server/package.json", import.meta.url)),
);
const { McpServer } = sdk("@modelcontextprotocol/sdk/server/mcp.js");
const { StreamableHTTPServerTransport } = sdk(
	"@modelcontextprotocol/sdk/server/streamableHttp.js",
);

/** A stateless fake MCP endpoint with one tool, recording the Bearer each request carried. */
async function fakeEndpoint({ failTool = false } = {}) {
	const bearers = [];
	const http = createServer(async (req, res) => {
		bearers.push(req.headers.authorization);
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const server = new McpServer({ name: "fake", version: "1" });
		server.registerTool("get_context", { description: "d" }, async () =>
			failTool
				? { content: [{ type: "text", text: "no" }], isError: true }
				: { content: [{ type: "text", text: "{}" }] },
		);
		const transport = new StreamableHTTPServerTransport({
			sessionIdGenerator: undefined,
			enableJsonResponse: true,
		});
		await server.connect(transport);
		await transport.handleRequest(
			req,
			res,
			JSON.parse(Buffer.concat(chunks).toString() || "null"),
		);
	});
	await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
	return {
		bearers,
		url: `http://127.0.0.1:${http.address().port}/mcp`,
		stop: () => new Promise((resolve) => http.close(resolve)),
	};
}

test("opens perToken sessions for every token, each with its Bearer", async () => {
	const endpoint = await fakeEndpoint();
	let clients = [];
	try {
		clients = await openSessions({
			url: endpoint.url,
			tokens: ["tok-a", "tok-b"],
			perToken: 3,
		});
		assert.equal(clients.length, 6);
		assert.ok(endpoint.bearers.includes("Bearer tok-a"));
		assert.ok(endpoint.bearers.includes("Bearer tok-b"));
	} finally {
		await closeSessions(clients);
		await endpoint.stop();
	}
});

test("fails when a tool call answers an error", async () => {
	const endpoint = await fakeEndpoint({ failTool: true });
	try {
		await assert.rejects(
			openSessions({ url: endpoint.url, tokens: ["t"], perToken: 1 }),
			/get_context answered an error/,
		);
	} finally {
		await endpoint.stop();
	}
});
