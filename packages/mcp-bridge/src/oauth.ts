import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
	OAuthClientInformationMixed,
	OAuthClientMetadata,
	OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { readStore, type Store, writeStore } from "./store";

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
	private store: Store | undefined;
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

	private async load(): Promise<Store> {
		this.store ??= await readStore(this.file);
		return this.store;
	}

	private async save(patch: Partial<Store>): Promise<void> {
		this.store = { ...(await this.load()), ...patch };
		await writeStore(this.file, this.store);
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
			() => rejectCode(new Error("Timed out waiting for the sign-in.")),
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
		if (!url || !this.code) throw new Error("no sign-in is possible here");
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
