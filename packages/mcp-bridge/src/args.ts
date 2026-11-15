/** A mistake in how the bridge was started: printed to stderr, exit code 2. */
export class UsageError extends Error {}

export const USAGE = `Usage: pulso-mcp --url <https://your-pulso/mcp> [--token <token>]

Relays MCP over stdio to the /mcp endpoint of a Pulso installation.

  --url     The installation: the full /mcp address or just its origin.
  --token   An API token. Prefer the PULSO_TOKEN environment variable: an argument
            shows in the process list.
Without a token the bridge reuses a stored authorization (~/.config/pulso-mcp/) or,
when a browser can be opened, asks you to sign in there.`;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The `/mcp` endpoint for an address given as origin, `…/mcp` or a prefix path. */
export function mcpUrl(input: string): URL {
	let url: URL;
	try {
		url = new URL(input);
	} catch {
		throw new UsageError(
			"--url is not a valid address (e.g. https://pulso.example.com/mcp).",
		);
	}
	if (url.protocol !== "https:" && url.protocol !== "http:")
		throw new UsageError(
			"--url must start with https:// (or http:// for localhost).",
		);
	if (url.username || url.password)
		throw new UsageError("--url must not carry credentials; use PULSO_TOKEN.");
	if (
		url.protocol === "http:" &&
		!LOOPBACK.has(url.hostname) &&
		!url.hostname.endsWith(".localhost")
	)
		throw new UsageError(
			"--url must use https:// (plain http is only accepted for localhost): the token would travel in the clear.",
		);
	const path = url.pathname.replace(/\/+$/, "");
	url.pathname = path.endsWith("/mcp") ? path : `${path}/mcp`;
	url.search = "";
	url.hash = "";
	return url;
}

export type Args = { url: URL; token: string | null; help: boolean };

export function parseArgs(
	argv: string[],
	env: Record<string, string | undefined>,
): Args {
	let rawUrl: string | undefined;
	let token: string | undefined;
	let help = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i] ?? "";
		if (arg === "--help" || arg === "-h") {
			help = true;
			continue;
		}
		const [flag, inline] = arg.startsWith("--")
			? splitOnce(arg)
			: [arg, undefined];
		if (flag !== "--url" && flag !== "--token")
			throw new UsageError(`Unknown argument: ${flag}`);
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
		return { url: new URL("https://help.invalid/mcp"), token: null, help };
	if (!rawUrl) throw new UsageError("--url is required.");
	const chosen = (token ?? env.PULSO_TOKEN ?? "").trim();
	return { url: mcpUrl(rawUrl), token: chosen || null, help };
}

function splitOnce(arg: string): [string, string | undefined] {
	const at = arg.indexOf("=");
	return at < 0 ? [arg, undefined] : [arg.slice(0, at), arg.slice(at + 1)];
}
