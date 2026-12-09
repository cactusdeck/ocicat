import type { Readable, Writable } from "node:stream";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import {
	StreamableHTTPClientTransport,
	StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { type FileOAuthProvider, SignInError } from "./oauth";

export type BridgeOptions = {
	url: URL;
	/** A fixed Bearer token; without it `oauth` signs in. */
	token: string | null;
	oauth: FileOAuthProvider | null;
	/** Aborting (SIGTERM, SIGINT) ends the session on the server and resolves 0. */
	signal?: AbortSignal;
	stdin: Readable;
	stdout: Writable;
	/** Everything human-readable goes here (stderr), never to stdout. */
	log: (line: string) => void;
};

/** Why a bridge stopped: `0` the client left, `1` the installation refused us. */
export type ExitCode = 0 | 1;

type Request = JSONRPCMessage & { id: string | number; method: string };
const isRequest = (m: JSONRPCMessage): m is Request =>
	"method" in m && "id" in m;

/** The longest the bridge waits for answers after the client closed stdin. */
const IDLE_EXIT_MS = 15_000;
const SESSION_END_MS = 3_000;

const STORED_REJECTED =
	"The stored authorization was rejected and has been removed. Set OCICAT_TOKEN with a token from Settings > Agents, or run again where a browser can open to sign in.";

/** Credentials are definitively unusable: the bridge reports and exits 1. */
class Fatal extends Error {}

const REJECTED =
	"Ocicat rejected the credentials (401). The token is wrong, expired or revoked: create a new one in Settings > Agents.";

/**
 * Relays JSON-RPC between the client (stdio) and the installation (Streamable HTTP). Messages are
 * passed through untouched, so every tool, prompt and notification works without the bridge
 * knowing about it. Resolves when the client closes stdin or a credential is refused for good.
 */
export function runBridge(opts: BridgeOptions): Promise<ExitCode> {
	const { token, oauth, log } = opts;
	const redact = (text: string) =>
		token ? text.split(token).join("***") : text;
	const stdio = new StdioServerTransport(opts.stdin, opts.stdout);
	const http = new StreamableHTTPClientTransport(opts.url, {
		...(token
			? { requestInit: { headers: { authorization: `Bearer ${token}` } } }
			: {}),
		...(oauth ? { authProvider: oauth, fetch: oauth.fetch() } : {}),
	});

	return new Promise<ExitCode>((resolve) => {
		let done = false;
		let code: ExitCode = 0;
		const finish = async (exit: ExitCode) => {
			if (done) return;
			done = true;
			code = exit;
			await oauth?.close();
			// A hung server must not keep a terminating bridge alive.
			await Promise.race([
				http.terminateSession().catch(() => {}),
				new Promise((r) => setTimeout(r, SESSION_END_MS).unref()),
			]);
			await http.close().catch(() => {});
			await stdio.close().catch(() => {});
			resolve(code);
		};

		const fail = async (message: JSONRPCMessage, err: unknown) => {
			const fatal =
				err instanceof Fatal ||
				err instanceof UnauthorizedError ||
				(err instanceof StreamableHTTPError && err.code === 401);
			const text = fatal
				? err instanceof Fatal
					? err.message
					: REJECTED
				: `Could not reach Ocicat: ${redact(err instanceof Error ? err.message : String(err))}`;
			log(text);
			if (isRequest(message))
				await stdio
					.send({
						jsonrpc: "2.0",
						id: message.id,
						error: { code: -32000, message: text },
					})
					.catch(() => {});
			if (fatal) await finish(1);
		};

		// One sign-in at most per run: concurrent requests wait for the same one.
		let signingIn: Promise<void> | undefined;
		const signIn = (): Promise<void> => {
			signingIn ??= (async () => {
				if (!oauth) throw new UnauthorizedError("No sign-in available");
				try {
					await http.finishAuth(await oauth.signIn());
				} catch (err) {
					throw new Fatal(
						err instanceof SignInError
							? `Sign-in failed: ${err.message}.`
							: STORED_REJECTED,
					);
				}
			})();
			return signingIn;
		};

		const send = async (message: JSONRPCMessage) => {
			try {
				await http.send(message);
			} catch (err) {
				if (!oauth || err instanceof Fatal) throw err;
				if (err instanceof UnauthorizedError && oauth.canSignIn) {
					if (!oauth.authorizationUrl) throw new Fatal(STORED_REJECTED);
					await signIn();
					await http.send(message);
					return;
				}
				// The server answered 401 and there is nobody to sign in again.
				if (oauth.rejected) {
					await oauth.forget();
					throw new Fatal(STORED_REJECTED);
				}
				if (err instanceof UnauthorizedError || oauth.lockProblem)
					throw new Fatal(
						`Could not renew the stored authorization${oauth.lockProblem ? ` (${oauth.lockProblem})` : ""}. Nothing was removed: try again, or set OCICAT_TOKEN.`,
					);
				throw err;
			}
		};

		// Requests still waiting for their answer: a client that closes stdin right after
		// writing (a pipe) still gets them before the bridge leaves.
		const pending = new Set<string | number>();
		let leaving = false;
		const leaveWhenIdle = () => {
			if (leaving && pending.size === 0) void finish(0);
		};
		const answered = (id: string | number) => {
			pending.delete(id);
			leaveWhenIdle();
		};

		stdio.onmessage = (message) => {
			if (isRequest(message)) pending.add(message.id);
			send(message).catch((err) => {
				if (isRequest(message)) pending.delete(message.id);
				return fail(message, err);
			});
		};
		http.onmessage = (message) => {
			if (!("method" in message) && message.id !== undefined)
				answered(message.id);
			stdio.send(message).catch((err) => log(`stdout: ${redact(String(err))}`));
		};
		http.onerror = (err) => log(redact(`Ocicat: ${err.message}`));
		stdio.onerror = (err) => log(redact(`stdin: ${err.message}`));
		stdio.onclose = () => void finish(0);
		opts.stdin.once("end", () => {
			leaving = true;
			setTimeout(() => void finish(0), IDLE_EXIT_MS).unref();
			leaveWhenIdle();
		});

		opts.signal?.addEventListener("abort", () => void finish(0), {
			once: true,
		});
		stdio.start().catch((err) => {
			log(String(err));
			void finish(1);
		});
	});
}
