/** A mistake in how the bridge was started: printed to stderr, exit code 2. */
export class UsageError extends Error {}

export const USAGE = `Usage: ocicat-mcp --url <https://your-ocicat/mcp> [--token <token>]

Relays MCP over stdio to the /mcp endpoint of an Ocicat installation.

  --url     The installation: the full /mcp address or just its origin.
  --allow-http  Accept plain http:// to a non-local host (the token travels unencrypted).
  --token   An API token. Prefer the OCICAT_TOKEN environment variable: an argument
            shows in the process list.
Without a token the bridge reuses a stored authorization (~/.config/ocicat-mcp/) or,
when a browser can be opened, asks you to sign in there.`;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
export const isLocal = (host: string) =>
	LOOPBACK.has(host) || host.endsWith(".localhost");

/** The `/mcp` endpoint for an address given as origin, `…/mcp` or a prefix path. */
export function mcpUrl(input: string, allowHttp = false): URL {
	let url: URL;
	try {
		url = new URL(input);
	} catch {
		throw new UsageError(
			"--url is not a valid address (e.g. https://ocicat.example.com/mcp).",
		);
	}
	if (url.protocol !== "https:" && url.protocol !== "http:")
		throw new UsageError(
			"--url must start with https:// (or http:// for localhost).",
		);
	if (url.username || url.password)
		throw new UsageError("--url must not carry credentials; use OCICAT_TOKEN.");
	if (url.protocol === "http:" && !isLocal(url.hostname) && !allowHttp)
		throw new UsageError(
			"--url must use https:// (plain http is only accepted for localhost): the token would travel in the clear. Pass --allow-http to accept that risk.",
		);
	if (url.search || url.hash)
		throw new UsageError(
			"--url must not have a query or fragment; pass the token with OCICAT_TOKEN.",
		);
	const path = url.pathname.replace(/\/+$/, "");
	if (path.split("/").slice(0, -1).includes("mcp"))
		throw new UsageError(
			"--url has /mcp in the middle of its path: give the origin or the exact /mcp address.",
		);
	url.pathname = path.endsWith("/mcp") ? path : `${path}/mcp`;
	return url;
}

export type Args = {
	url: URL;
	token: string | null;
	help: boolean;
	/** `--allow-http`: the person accepted plain http to a non-local host. */
	insecureHttp: boolean;
};

export function parseArgs(
	argv: string[],
	env: Record<string, string | undefined>,
): Args {
	let rawUrl: string | undefined;
	let token: string | undefined;
	let help = false;
	let allowHttp = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i] ?? "";
		if (arg === "--help" || arg === "-h") {
			help = true;
			continue;
		}
		if (arg === "--allow-http") {
			allowHttp = true;
			continue;
		}
		const [flag, inline] = arg.startsWith("--")
			? splitOnce(arg)
			: [arg, undefined];
		if (flag !== "--url" && flag !== "--token")
			// Never repeat the value: a token pasted without its flag would reach stderr.
			throw new UsageError(
				/^--[a-z][a-z-]*$/.test(flag)
					? `Unknown option: ${flag}`
					: "Unexpected argument (values go after --url or --token).",
			);
		let value = inline;
		if (value === undefined) {
			value = argv[++i];
			if (value === undefined || value.startsWith("--"))
				throw new UsageError(`${flag} needs a value.`);
		}
		if (flag === "--url") rawUrl = value;
		else token = value;
	}
	if (help)
		return {
			url: new URL("https://help.invalid/mcp"),
			token: null,
			help,
			insecureHttp: false,
		};
	if (!rawUrl) throw new UsageError("--url is required.");
	const chosen = (token ?? env.OCICAT_TOKEN ?? "").trim();
	const url = mcpUrl(rawUrl, allowHttp);
	const insecureHttp = url.protocol === "http:" && !isLocal(url.hostname);
	return { url, token: chosen || null, help, insecureHttp };
}

function splitOnce(arg: string): [string, string | undefined] {
	const at = arg.indexOf("=");
	return at < 0 ? [arg, undefined] : [arg.slice(0, at), arg.slice(at + 1)];
}
