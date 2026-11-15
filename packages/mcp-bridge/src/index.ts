import { homedir } from "node:os";
import { parseArgs, USAGE, UsageError } from "./args";
import { runBridge } from "./bridge";
import { canOpenBrowser, FileOAuthProvider } from "./oauth";
import { storePath } from "./store";

// stdout is the protocol channel: everything else is written to stderr.
const log = (line: string) => process.stderr.write(`pulso-mcp: ${line}\n`);

async function main(): Promise<number> {
	let args: ReturnType<typeof parseArgs>;
	try {
		args = parseArgs(process.argv.slice(2), process.env);
	} catch (err) {
		if (!(err instanceof UsageError)) throw err;
		process.stderr.write(`pulso-mcp: ${err.message}\n\n${USAGE}\n`);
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
		);
		const stored = await oauth.tokens();
		if (!stored && !canOpenBrowser(process.env, process.platform)) {
			log(
				"no token and no browser to sign in with. Set PULSO_TOKEN (or pass --token) with a token from Settings > Agents.",
			);
			return 1;
		}
		await oauth.listen();
	}

	return runBridge({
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
	},
	(err) => {
		log(err instanceof Error ? err.message : String(err));
		process.exitCode = 1;
	},
);
