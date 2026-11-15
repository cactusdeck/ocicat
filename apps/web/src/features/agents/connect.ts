/*
 * What each client needs to reach this installation's MCP endpoint. Pure text builders: the
 * address is the page's own origin (the server only serves the app on `PULSO_PUBLIC_URL`, and
 * checks every browser request against it), the token is optional: without one, clients that
 * speak OAuth ask the person to sign in.
 */

/** The MCP endpoint of the installation served at `origin`. */
export const mcpEndpoint = (origin: string) =>
	`${origin.replace(/\/+$/, "")}/mcp`;

/** The origin the page was loaded from. */
export const pageOrigin = () => window.location.origin;

/** claude.ai reaches the server from the internet: a local address cannot work there. */
export function isLocalOrigin(origin: string): boolean {
	try {
		const { hostname } = new URL(origin);
		return (
			hostname === "localhost" ||
			hostname.endsWith(".localhost") ||
			hostname === "127.0.0.1" ||
			hostname === "[::1]" ||
			hostname === "::1"
		);
	} catch {
		return false;
	}
}

const SERVER = "pulso";
const authHeader = (token: string) => `Bearer ${token}`;
const headers = (token: string | null) =>
	token ? { headers: { Authorization: authHeader(token) } } : {};
const pretty = (value: unknown) => JSON.stringify(value, null, 2);

export function claudeCodeCommand(url: string, token: string | null): string {
	const base = `claude mcp add --transport http ${SERVER} ${url}`;
	return token
		? `${base} --header "Authorization: ${authHeader(token)}"`
		: base;
}

export function cursorLink(url: string, token: string | null): string {
	const config = btoa(JSON.stringify({ url, ...headers(token) }));
	return `cursor://anysphere.cursor-deeplink/mcp/install?name=${SERVER}&config=${encodeURIComponent(config)}`;
}

export function cursorJson(url: string, token: string | null): string {
	return pretty({ mcpServers: { [SERVER]: { url, ...headers(token) } } });
}

export function vscodeLink(url: string, token: string | null): string {
	const config = { name: SERVER, type: "http", url, ...headers(token) };
	return `vscode:mcp/install?${encodeURIComponent(JSON.stringify(config))}`;
}

export function vscodeJson(url: string, token: string | null): string {
	return pretty({
		servers: { [SERVER]: { type: "http", url, ...headers(token) } },
	});
}

export function windsurfJson(url: string, token: string | null): string {
	return pretty({
		mcpServers: { [SERVER]: { serverUrl: url, ...headers(token) } },
	});
}

/** The stdio bridge reads the token from the environment, so it never shows in a process list. */
export function bridgeCommand(url: string, token: string | null): string {
	const run = `npx @cactusdeck/pulso-mcp --url ${url}`;
	return token ? `PULSO_TOKEN=${token} ${run}` : run;
}

/**
 * How the list names a token it can no longer show: the visible prefix, never the secret.
 * An OAuth authorization has no `pulso_pat_` token: it shows the name of the client that holds it.
 */
export const tokenLabel = (token: {
	prefix: string;
	kind: "pat" | "oauth";
	clientName: string | null;
	name: string;
}) =>
	token.kind === "oauth"
		? (token.clientName ?? token.name)
		: `pulso_pat_${token.prefix}_…`;
