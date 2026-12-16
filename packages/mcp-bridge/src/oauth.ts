import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	link,
	mkdir,
	readFile,
	rename,
	stat,
	unlink,
	writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
	OAuthClientInformationMixed,
	OAuthClientMetadata,
	OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { isLocal } from "./args";
import { readStore, type Store, writeStore } from "./store";

/** Why a sign-in is not possible or did not finish: fatal for the bridge. */
export class SignInError extends Error {}

export type Timing = { waitMs: number; staleMs: number; refreshMs: number };
/** `staleMs` must exceed `waitMs + refreshMs`: a live holder is never taken for dead. */
const TIMING: Timing = { waitMs: 15_000, staleMs: 30_000, refreshMs: 10_000 };

async function readLockId(path: string): Promise<string | undefined> {
	try {
		return (JSON.parse(await readFile(path, "utf8")) as { id?: string }).id;
	} catch {
		return undefined;
	}
}

/** What the waiter saw of the lock it judged expired. */
export type SeenLock = { id: string | undefined; mtimeMs: number };

/**
 * Breaks a lock judged expired, but only that very lock. It is moved aside under a unique name
 * and the moved file is compared (id and mtime) with what was seen: if it is the same, it is
 * deleted and the caller goes on to create its own lock with `wx` (never by taking over). If it
 * is not the same, it is somebody's live lock: it is linked back, and if a new lock already
 * exists both stay and only our renamed copy is removed.
 */
export async function breakStale(path: string, seen: SeenLock): Promise<void> {
	const aside = `${path}.${randomBytes(6).toString("hex")}.stale`;
	try {
		await rename(path, aside);
	} catch {
		return; // Someone else already took it.
	}
	const moved = await stat(aside).catch(() => undefined);
	const same =
		moved !== undefined &&
		moved.mtimeMs === seen.mtimeMs &&
		(await readLockId(aside)) === seen.id;
	if (!same) await link(aside, path).catch(() => {});
	await unlink(aside).catch(() => {});
}

const LOGIN_TIMEOUT_MS = 5 * 60_000;

/** Can this machine show a page to the person? `OCICAT_MCP_NO_BROWSER=1` says no. */
export function canOpenBrowser(
	env: Record<string, string | undefined>,
	platform: string,
): boolean {
	if (env.OCICAT_MCP_NO_BROWSER || env.CI || env.SSH_CONNECTION || env.SSH_TTY)
		return false;
	if (platform === "darwin" || platform === "win32") return true;
	return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

/** Only the characters RFC 3986 allows in a URL (unreserved, reserved and `%XX` escapes). */
const URL_TEXT = /^(?:[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=]|%[0-9A-Fa-f]{2})+$/;

/**
 * The sign-in address the server gave, as it may be handed to the system's opener: only https,
 * or http on this machine or on the origin the person accepted with `--allow-http`, and nothing
 * that a program reading a command line could split or reinterpret.
 */
export function authorizationHref(url: URL, httpOrigin?: string): string {
	const allowed =
		url.protocol === "https:" ||
		(url.protocol === "http:" &&
			(isLocal(url.hostname) || url.origin === httpOrigin));
	if (!allowed)
		throw new SignInError(
			"the server's sign-in address is not https, so it was not opened. Set OCICAT_TOKEN with a token from Settings > Agents instead",
		);
	if (!URL_TEXT.test(url.href))
		throw new SignInError(
			"the server's sign-in address contains characters that are not allowed in an address, so it was not opened",
		);
	return url.href;
}

/**
 * The opener and its arguments: an argument vector, never a command line for a shell. On
 * Windows, rundll32 is named by its full path in the system folder, so a program of that name
 * in the working folder or on PATH is never the one started.
 */
export function browserCommand(
	url: string,
	platform: string,
	env: Record<string, string | undefined>,
): [string, string[]] {
	if (platform === "darwin") return ["open", [url]];
	if (platform === "win32")
		return [
			// An empty SystemRoot would leave a path without its drive.
			`${env.SystemRoot?.trim() || "C:\\Windows"}\\System32\\rundll32.exe`,
			["url.dll,FileProtocolHandler", url],
		];
	return ["xdg-open", [url]];
}

function openBrowser(
	url: string,
	platform: string,
	env: Record<string, string | undefined>,
): void {
	const [cmd, args] = browserCommand(url, platform, env);
	const child = spawn(cmd, args, { stdio: "ignore", detached: true });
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
		private readonly timing: Timing = TIMING,
		/** The plain-http origin the person accepted with `--allow-http`, if any. */
		private readonly httpOrigin?: string,
	) {}

	get redirectUrl(): string {
		return `http://127.0.0.1:${this.port || 0}/callback`;
	}

	get clientMetadata(): OAuthClientMetadata {
		return {
			client_name: "Ocicat MCP bridge",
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

	/**
	 * The stored authorization is being refused: the refresh itself was refused, a request right
	 * after a good refresh got 401, or there was nothing to renew. A plain 401 from an expired
	 * access token is not one, and a later 2xx clears it.
	 */
	rejected = false;
	/** What was refused, so only that token is ever removed. */
	private refused: { refresh?: string; access?: string } = {};
	private refreshedThisRun = false;
	/** Why an exclusive refresh could not happen (lock), for the exit message. */
	lockProblem: string | undefined;
	private readonly held = new Set<() => Promise<void>>();
	private readonly inflight = new AbortController();
	private readonly stateValue = randomBytes(16).toString("hex");

	state(): string {
		return this.stateValue;
	}

	/** A sign-in page can be shown (the loopback listener is up). */
	get canSignIn(): boolean {
		return this.server !== undefined;
	}

	/**
	 * Drops the stored tokens (keeps the registered client) when they are the ones that were
	 * refused. Tokens another process just refreshed are left alone.
	 */
	async forget(): Promise<void> {
		const release = await this.lock().catch(() => undefined);
		if (!release) return;
		try {
			const stored = (await this.load()).tokens;
			const same = this.refused.refresh
				? stored?.refresh_token === this.refused.refresh
				: this.refused.access !== undefined &&
					stored?.access_token === this.refused.access;
			if (same) await this.save({ tokens: undefined });
		} finally {
			await release();
		}
	}

	/**
	 * Wraps `fetch` for the SDK. Refresh tokens rotate and a reused one revokes the whole
	 * authorization, so refreshes are serialised across bridge processes with a lock file: whoever
	 * gets the lock re-reads the store, and if another process already refreshed it returns that
	 * result instead of presenting the old refresh token again. Never refreshes without the lock.
	 */
	fetch(upstream: FetchLike = fetch): FetchLike {
		return async (url, init) => {
			const body = init?.body instanceof URLSearchParams ? init.body : null;
			if (body?.get("grant_type") === "refresh_token")
				return this.refresh(upstream, url, init, body);
			const res = await upstream(url, init);
			// Only requests that carried our credentials say anything about them (not discovery).
			const authed = new Headers(init?.headers).has("authorization");
			if (authed && res.ok) this.rejected = false;
			else if (authed && res.status === 401) {
				const stored = (await this.load()).tokens;
				if (this.refreshedThisRun || (stored && !stored.refresh_token)) {
					this.rejected = true;
					this.refused = stored?.refresh_token
						? { refresh: stored.refresh_token }
						: { access: stored?.access_token };
				}
			}
			return res;
		};
	}

	private async refresh(
		upstream: FetchLike,
		url: string | URL,
		init: RequestInit | undefined,
		body: URLSearchParams,
	): Promise<Response> {
		const offered = body.get("refresh_token") ?? "";
		let release: () => Promise<void>;
		try {
			release = await this.lock();
		} catch (err) {
			// Could not get exclusive access in time: use what another process stored, never
			// present the same refresh token twice.
			const stored = (await this.load()).tokens;
			if (stored?.refresh_token && stored.refresh_token !== offered)
				return Response.json(stored);
			this.lockProblem = err instanceof Error ? err.message : String(err);
			throw err;
		}
		this.held.add(release);
		try {
			const stored = (await this.load()).tokens;
			if (stored?.refresh_token && stored.refresh_token !== offered)
				return Response.json(stored);
			const signal = AbortSignal.any([
				this.inflight.signal,
				AbortSignal.timeout(this.timing.refreshMs),
				...(init?.signal ? [init.signal] : []),
			]);
			const res = await upstream(url, { ...init, signal });
			if (res.ok) {
				await this.saveTokens((await res.clone().json()) as OAuthTokens);
				this.refreshedThisRun = true;
				this.rejected = false;
			} else if (res.status >= 400 && res.status < 500) {
				this.rejected = true;
				this.refused = { refresh: offered };
			}
			return res;
		} finally {
			this.held.delete(release);
			await release();
		}
	}

	/** An exclusive lock file holding our own id; it is only ever removed by its owner. */
	private async lock(): Promise<() => Promise<void>> {
		const path = `${this.file}.lock`;
		await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
		const id = randomBytes(12).toString("hex");
		const deadline = Date.now() + this.timing.waitMs;
		const closing = () => new SignInError("the bridge is closing");
		for (;;) {
			// After close() a queued refresh must not take the lock again: close() only frees
			// the locks held when it ran.
			if (this.inflight.signal.aborted) throw closing();
			try {
				await writeFile(
					path,
					JSON.stringify({ id, pid: process.pid, at: Date.now() }),
					{ mode: 0o600, flag: "wx" },
				);
				const release = async () => {
					if ((await readLockId(path)) === id)
						await unlink(path).catch(() => {});
				};
				if (this.inflight.signal.aborted) {
					await release();
					throw closing();
				}
				return release;
			} catch (err) {
				if (err instanceof SignInError) throw err;
				if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
			}
			const seen = await stat(path).then(
				(st) => st.mtimeMs,
				() => undefined,
			);
			if (seen !== undefined && Date.now() - seen > this.timing.staleMs)
				await breakStale(path, {
					id: await readLockId(path),
					mtimeMs: seen,
				});
			else if (Date.now() > deadline)
				throw new SignInError(
					"another ocicat-mcp process holds the refresh lock and did not finish in time",
				);
			else await new Promise((r) => setTimeout(r, 25));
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
		// Tokens only go if they are the refused ones (see `forget`).
		if (scope === "all" || scope === "tokens") await this.forget();
		if (scope === "all" || scope === "client")
			await this.save({ clientInformation: undefined });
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
		const href = authorizationHref(url, this.httpOrigin);
		this.log(
			`Opening your browser to sign in to Ocicat. If nothing opens, visit:\n${href}`,
		);
		openBrowser(href, this.platform, this.env);
		return this.code;
	}

	/** Stops listening, aborts a refresh in flight and frees the lock if we hold it. */
	async close(): Promise<void> {
		this.inflight.abort();
		await Promise.all([...this.held].map((release) => release()));
		this.server?.close();
		this.server?.closeAllConnections();
	}
}
