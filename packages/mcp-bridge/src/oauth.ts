import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, open, stat, unlink } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
	OAuthClientInformationMixed,
	OAuthClientMetadata,
	OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { readStore, type Store, writeStore } from "./store";

/** Why a sign-in is not possible or did not finish: fatal for the bridge. */
export class SignInError extends Error {}

const LOCK_WAIT_MS = 15_000;
const LOCK_STALE_MS = 30_000;

const LOGIN_TIMEOUT_MS = 5 * 60_000;

/** Can this machine show a page to the person? `PULSO_MCP_NO_BROWSER=1` says no. */
export function canOpenBrowser(
	env: Record<string, string | undefined>,
	platform: string,
): boolean {
	if (env.PULSO_MCP_NO_BROWSER || env.CI || env.SSH_CONNECTION || env.SSH_TTY)
		return false;
	if (platform === "darwin" || platform === "win32") return true;
	return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

function openBrowser(url: string, platform: string): void {
	const [cmd, args] =
		platform === "darwin"
			? ["open", [url]]
			: platform === "win32"
				? ["cmd", ["/c", "start", "", url.replace(/&/g, "^&")]]
				: ["xdg-open", [url]];
	const child = spawn(cmd as string, args as string[], {
		stdio: "ignore",
		detached: true,
	});
	child.on("error", () => {}); // The address is also printed to stderr.
	child.unref();
}

/**
 * OAuth with PKCE for the bridge (the SDK does discovery, registration and PKCE). Tokens and the
 * registered client live in `file` (mode 600); the redirect is a loopback listener on a free
 * port, which the server accepts on any port (RFC 8252).
 */
export class FileOAuthProvider implements OAuthClientProvider {
	private verifier = "";
	private server: Server | undefined;
	private port = 0;
	private code: Promise<string> | undefined;
	/** Set by the SDK when a sign-in is needed. */
	authorizationUrl: URL | undefined;

	constructor(
		private readonly file: string,
		private readonly log: (line: string) => void,
		private readonly env: Record<string, string | undefined>,
		private readonly platform: string,
	) {}

	get redirectUrl(): string {
		return `http://127.0.0.1:${this.port || 0}/callback`;
	}

	get clientMetadata(): OAuthClientMetadata {
		return {
			client_name: "Pulso MCP bridge",
			redirect_uris: [this.redirectUrl],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		};
	}

	/** Always from disk: another bridge on this host may have refreshed in the meantime. */
	private load(): Promise<Store> {
		return readStore(this.file);
	}

	private async save(patch: Partial<Store>): Promise<void> {
		await writeStore(this.file, { ...(await this.load()), ...patch });
	}

	/** True once any request came back 401: the stored authorization is not being accepted. */
	rejected = false;
	private readonly stateValue = randomBytes(16).toString("hex");

	state(): string {
		return this.stateValue;
	}

	/** A sign-in page can be shown (the loopback listener is up). */
	get canSignIn(): boolean {
		return this.server !== undefined;
	}

	/** Drops the stored tokens (keeps the registered client): they are no longer accepted. */
	async forget(): Promise<void> {
		await this.save({ tokens: undefined });
	}

	/**
	 * Wraps `fetch` for the SDK. Refresh tokens rotate and a reused one revokes the whole
	 * authorization, so refreshes are serialised across bridge processes with a lock file: whoever
	 * gets the lock re-reads the store, and if another process already refreshed it returns that
	 * result instead of presenting the old refresh token again.
	 */
	fetch(upstream: FetchLike = fetch): FetchLike {
		return async (url, init) => {
			const body = init?.body instanceof URLSearchParams ? init.body : null;
			if (body?.get("grant_type") === "refresh_token") {
				const release = await this.lock();
				try {
					const stored = (await this.load()).tokens;
					if (
						stored?.refresh_token &&
						stored.refresh_token !== body.get("refresh_token")
					)
						return Response.json(stored);
					const res = await upstream(url, init);
					if (res.ok)
						await this.saveTokens((await res.clone().json()) as OAuthTokens);
					return res;
				} finally {
					await release();
				}
			}
			const res = await upstream(url, init);
			if (res.status === 401) this.rejected = true;
			return res;
		};
	}

	private async lock(): Promise<() => Promise<void>> {
		const path = `${this.file}.lock`;
		await mkdir(this.file.slice(0, this.file.lastIndexOf("/")), {
			recursive: true,
			mode: 0o700,
		});
		const deadline = Date.now() + LOCK_WAIT_MS;
		for (;;) {
			try {
				const handle = await open(path, "wx", 0o600);
				await handle.close();
				return () => unlink(path).catch(() => {});
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
			}
			const age = await stat(path).then(
				(st) => Date.now() - st.mtimeMs,
				() => 0,
			);
			if (age > LOCK_STALE_MS) await unlink(path).catch(() => {});
			else if (Date.now() > deadline) return async () => {};
			else await new Promise((r) => setTimeout(r, 50));
		}
	}

	async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
		return (await this.load()).clientInformation;
	}
	async saveClientInformation(
		info: OAuthClientInformationMixed,
	): Promise<void> {
		await this.save({ clientInformation: info });
	}
	async tokens(): Promise<OAuthTokens | undefined> {
		return (await this.load()).tokens;
	}
	async saveTokens(tokens: OAuthTokens): Promise<void> {
		// A refresh response may omit the refresh token: keep the one we have.
		const old = (await this.load()).tokens;
		await this.save({
			tokens: {
				...tokens,
				refresh_token: tokens.refresh_token ?? old?.refresh_token,
			},
		});
	}
	saveCodeVerifier(codeVerifier: string): void {
		this.verifier = codeVerifier;
	}
	codeVerifier(): string {
		return this.verifier;
	}
	async invalidateCredentials(
		scope: "all" | "client" | "tokens" | "verifier" | "discovery",
	): Promise<void> {
		if (scope === "all")
			await this.save({ clientInformation: undefined, tokens: undefined });
		else if (scope === "client")
			await this.save({ clientInformation: undefined });
		else if (scope === "tokens") await this.save({ tokens: undefined });
	}

	/** Starts the loopback listener (needed before the SDK reads `redirectUrl`). */
	async listen(): Promise<void> {
		if (this.server || !canOpenBrowser(this.env, this.platform)) return;
		let resolveCode: (code: string) => void = () => {};
		let rejectCode: (err: Error) => void = () => {};
		this.code = new Promise<string>((res, rej) => {
			resolveCode = res;
			rejectCode = rej;
		});
		this.code.catch(() => {}); // Only awaited during a sign-in.
		this.server = createServer((req, res) => {
			const url = new URL(req.url ?? "/", "http://127.0.0.1");
			if (url.pathname !== "/callback") {
				res.writeHead(404).end();
				return;
			}
			// Only the sign-in this process started: ignore anything without our state.
			if (url.searchParams.get("state") !== this.stateValue) {
				res.writeHead(400).end();
				return;
			}
			const code = url.searchParams.get("code");
			const error = url.searchParams.get("error");
			res.writeHead(code ? 200 : 400, {
				"content-type": "text/plain; charset=utf-8",
			});
			res.end(
				code
					? "Signed in. You can close this tab."
					: "Sign-in was not completed. You can close this tab.",
			);
			if (code) resolveCode(code);
			else
				rejectCode(
					new Error(`Sign-in was refused${error ? ` (${error})` : ""}.`),
				);
		});
		await new Promise<void>((resolve, reject) => {
			this.server?.once("error", reject);
			this.server?.listen(0, "127.0.0.1", resolve);
		});
		this.port = (this.server.address() as AddressInfo).port;
		const timer = setTimeout(
			() => rejectCode(new SignInError("Timed out waiting for the sign-in.")),
			LOGIN_TIMEOUT_MS,
		);
		timer.unref();
	}

	redirectToAuthorization(url: URL): void {
		this.authorizationUrl = url;
	}

	/** Opens the sign-in page and waits for the code it sends back to the loopback address. */
	async signIn(): Promise<string> {
		const url = this.authorizationUrl;
		if (!url || !this.code)
			throw new SignInError("no sign-in is possible on this machine");
		this.log(
			`Opening your browser to sign in to Pulso. If nothing opens, visit:\n${url.href}`,
		);
		openBrowser(url.href, this.platform);
		return this.code;
	}

	close(): void {
		this.server?.close();
		this.server?.closeAllConnections();
	}
}
