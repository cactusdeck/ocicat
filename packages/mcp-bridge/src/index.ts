import { homedir } from "node:os";
import { parseArgs, USAGE, UsageError } from "./args";
import { runBridge } from "./bridge";
import { canOpenBrowser, FileOAuthProvider } from "./oauth";
import { storePath } from "./store";

// stdout is the protocol channel: everything else is written to stderr.
const log = (line: string) => process.stderr.write(`ocicat-mcp: ${line}\n`);

async function main(): Promise<number> {
	let args: ReturnType<typeof parseArgs>;
	try {
		args = parseArgs(process.argv.slice(2), process.env);
	} catch (err) {
		if (!(err instanceof UsageError)) throw err;
		process.stderr.write(`ocicat-mcp: ${err.message}\n\n${USAGE}\n`);
		return 2;
	}
	if (args.help) {
		process.stderr.write(`${USAGE}\n`);
		return 0;
	}

	let oauth: FileOAuthProvider | null = null;
	if (!args.token) {
		oauth = new FileOAuthProvider(
			storePath(args.url, process.env, homedir()),
			log,
			process.env,
			process.platform,
			undefined,
			args.insecureHttp ? args.url.origin : undefined,
		);
		const stored = await oauth.tokens();
		if (!stored && !canOpenBrowser(process.env, process.platform)) {
			log(
				"no token and no browser to sign in with. Set OCICAT_TOKEN (or pass --token) with a token from Settings > Agents.",
			);
			return 1;
		}
		await oauth.listen();
	}

	if (args.insecureHttp)
		log(
			"warning: --allow-http: this address is plain http and the token travels unencrypted.",
		);
	// A client that kills the bridge still gets the session closed on the server.
	const stop = new AbortController();
	for (const sig of ["SIGTERM", "SIGINT"] as const)
		process.once(sig, () => stop.abort());

	return runBridge({
		signal: stop.signal,
		url: args.url,
		token: args.token,
		oauth,
		stdin: process.stdin,
		stdout: process.stdout,
		log,
	});
}

main().then(
	(code) => {
		process.exitCode = code;
		// An open SSE stream can keep the event loop alive after the session ended: leave
		// once stdout had a moment to drain.
		setTimeout(() => process.exit(code), 200).unref();
	},
	(err) => {
		log(err instanceof Error ? err.message : String(err));
		process.exitCode = 1;
	},
);
