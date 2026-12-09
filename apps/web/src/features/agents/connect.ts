/*
 * What each client needs to reach this installation's MCP endpoint. Pure text builders: the
 * address is the one the installation publishes in `ocicat.json` (built from `PULSO_PUBLIC_URL`, not
 * from where the page was opened), the token is optional: without one, clients that speak OAuth
 * ask the person to sign in. `server` is the name the MCP server gives itself (`/instance`'s
 * `branding.mcpName`).
 */

const authHeader = (token: string) => `Bearer ${token}`;
const headers = (token: string | null) =>
	token ? { headers: { Authorization: authHeader(token) } } : {};
const pretty = (value: unknown) => JSON.stringify(value, null, 2);

export function claudeCodeCommand(
	url: string,
	token: string | null,
	server = "ocicat",
): string {
	const base = `claude mcp add --transport http ${server} ${url}`;
	return token
		? `${base} --header "Authorization: ${authHeader(token)}"`
		: base;
}

export function cursorLink(
	url: string,
	token: string | null,
	server = "ocicat",
): string {
	const config = btoa(JSON.stringify({ url, ...headers(token) }));
	return `cursor://anysphere.cursor-deeplink/mcp/install?name=${server}&config=${encodeURIComponent(config)}`;
}

export function cursorJson(
	url: string,
	token: string | null,
	server = "ocicat",
): string {
	return pretty({ mcpServers: { [server]: { url, ...headers(token) } } });
}

export function vscodeLink(
	url: string,
	token: string | null,
	server = "ocicat",
): string {
	const config = { name: server, type: "http", url, ...headers(token) };
	return `vscode:mcp/install?${encodeURIComponent(JSON.stringify(config))}`;
}

export function vscodeJson(
	url: string,
	token: string | null,
	server = "ocicat",
): string {
	return pretty({
		servers: { [server]: { type: "http", url, ...headers(token) } },
	});
}

export function windsurfJson(
	url: string,
	token: string | null,
	server = "ocicat",
): string {
	return pretty({
		mcpServers: { [server]: { serverUrl: url, ...headers(token) } },
	});
}

/** The stdio bridge reads the token from the environment, so it never shows in a process list. */
export function bridgeCommand(url: string, token: string | null): string {
	const run = `npx @cactusdeck/pulso-mcp --url ${url}`;
	return token ? `PULSO_TOKEN=${token} ${run}` : run;
}

/**
 * How the list names a token it can no longer show: the visible prefix, never the secret.
 * An OAuth authorization has no `ocicat_pat_` token: it shows the name of the client that holds it.
 */
export const tokenLabel = (token: {
	prefix: string;
	kind: "pat" | "oauth";
	clientName: string | null;
	name: string;
}) =>
	token.kind === "oauth"
		? (token.clientName ?? token.name)
		: `ocicat_pat_${token.prefix}_…`;
