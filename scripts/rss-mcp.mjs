// Opens many MCP sessions for `check:rss`, as an agent would: Bearer token, `initialize`, a
// tool listing and one tool call each. The SDK is a dependency of the server, not of the root.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sdk = createRequire(join(root, "apps/server/package.json"));
const { Client } = sdk("@modelcontextprotocol/sdk/client/index.js");
const { StreamableHTTPClientTransport } = sdk(
	"@modelcontextprotocol/sdk/client/streamableHttp.js",
);

/**
 * Opens `perToken` sessions for each token (a token may hold ten), each one initialized and
 * having listed tools and called `get_context`. Returns the clients; the caller closes them.
 * Throws when a session cannot be opened or a call comes back as an error.
 */
export async function openSessions({ url, tokens, perToken }) {
	const clients = [];
	try {
		for (const token of tokens) {
			for (let i = 0; i < perToken; i++) {
				const client = new Client({ name: "rss-check", version: "1.0" });
				await client.connect(
					new StreamableHTTPClientTransport(new URL(url), {
						requestInit: { headers: { authorization: `Bearer ${token}` } },
					}),
				);
				clients.push(client);
				const { tools } = await client.listTools();
				if (tools.length === 0) throw new Error("tools/list came back empty.");
				const res = await client.callTool({
					name: "get_context",
					arguments: {},
				});
				if (res.isError) throw new Error("get_context answered an error.");
			}
		}
	} catch (error) {
		await closeSessions(clients);
		throw error;
	}
	return clients;
}

export async function closeSessions(clients) {
	await Promise.all(clients.map((c) => c.close().catch(() => {})));
}
