import { acceptInvitation, createInvitation } from "@ocicat/core";
import { createTestCtx, type TestCtx } from "@ocicat/core/testing";
import type { Role, UserDTO } from "@ocicat/shared";
import type { Hono } from "hono";
import { mailEnvOf } from "../adapters/mailer";
import type { Config } from "../config";
import { createExtensionHost, type ExtensionHost } from "../extensions/host";
import type { Extension } from "../extensions/types";
import { createApp } from "../http/app";
import { createLimits, type Limits } from "../http/limits";
import { type AppEnv, sessionCookieName } from "../http/session";
import { createImportJobs, type ImportJobs } from "../importJobs";
import { createIntake, type Intake } from "../intake";
import { TRUSTED_KEYS, type TrustedKeys } from "../license/keys";
import { createLicenseManager, type LicenseManager } from "../license/manager";
import { createMcp, type Mcp } from "../mcp/server";
import type { Providers } from "../oauth/providers";
import { TEST_PUBLIC_URL, testConfig } from "../testing";
import type { WebhookPost } from "../webhooks";

export type ApiResponse<T = unknown> = {
	status: number;
	body: T;
	res: Response;
	/** Raw response text, for leak checks. */
	text: string;
};

type Headers_ = Record<string, string>;

/**
 * The session cookie's name in a test app left at its default public URL
 * (https: `__Host-ocicat_session`). A test on another URL asks
 * `sessionCookieName(t.config.publicUrl)`.
 */
export const TEST_SESSION_COOKIE = sessionCookieName(TEST_PUBLIC_URL);

export type TestClient = {
	/** Cookie jar: name -> value. */
	cookies: Map<string, string>;
	request<T = unknown>(
		method: string,
		path: string,
		body?: unknown,
		headers?: Headers_,
	): Promise<ApiResponse<T>>;
	get<T = unknown>(path: string, headers?: Headers_): Promise<ApiResponse<T>>;
	post<T = unknown>(
		path: string,
		body?: unknown,
		headers?: Headers_,
	): Promise<ApiResponse<T>>;
	patch<T = unknown>(
		path: string,
		body?: unknown,
		headers?: Headers_,
	): Promise<ApiResponse<T>>;
	put<T = unknown>(
		path: string,
		body?: unknown,
		headers?: Headers_,
	): Promise<ApiResponse<T>>;
	delete<T = unknown>(
		path: string,
		headers?: Headers_,
	): Promise<ApiResponse<T>>;
};

export type ClientOptions = {
	/** `Origin` sent on every request; `null` sends none. Defaults to the app's public URL. */
	origin?: string | null;
	/** Simulated socket address of this client. */
	ip?: string;
	/** `Accept-Language` sent on every request that does not set one; none by default. */
	lang?: "es" | "en";
};

const API = "/api/v1";
/** Paths served outside `/api/v1` (OAuth, metadata, MCP) are requested as written. */
const OUTSIDE_API =
	/^\/(api|oauth|\.well-known|mcp|brand|ext|theme\.css)(\/|\?|$|\.)/;

function hasHeader(h: Headers_, name: string): boolean {
	return Object.keys(h).some((k) => k.toLowerCase() === name);
}

/**
 * A cookie-jar wrapper over `app.request`: keeps `Set-Cookie` values, sends
 * `Origin` by default, and prefixes paths with `/api/v1` unless they start
 * with `/api/`, `/oauth/`, `/.well-known/`, `/ext/` or `/mcp`.
 */
export function createClient(
	app: Hono<AppEnv>,
	publicUrl: string,
	options: ClientOptions = {},
): TestClient {
	const cookies = new Map<string, string>();
	const origin = options.origin === undefined ? publicUrl : options.origin;
	const ip = options.ip ?? "203.0.113.1";

	async function request<T>(
		method: string,
		path: string,
		body?: unknown,
		headers: Headers_ = {},
	): Promise<ApiResponse<T>> {
		const h: Headers_ = { ...headers };
		if (origin !== null && !hasHeader(h, "origin")) h.origin = origin;
		if (options.lang && !hasHeader(h, "accept-language"))
			h["accept-language"] = options.lang;
		if (cookies.size > 0 && !hasHeader(h, "cookie")) {
			h.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
		}
		let payload: string | undefined;
		if (body !== undefined) {
			payload = typeof body === "string" ? body : JSON.stringify(body);
			if (!hasHeader(h, "content-type")) h["content-type"] = "application/json";
		}
		const url = OUTSIDE_API.test(path) ? path : `${API}${path}`;
		const res = await app.request(
			url,
			{ method, headers: h, body: payload },
			{ incoming: { socket: { remoteAddress: ip } } },
		);
		for (const line of res.headers.getSetCookie()) {
			const [pair = "", ...attrs] = line.split(";");
			const eq = pair.indexOf("=");
			const name = pair.slice(0, eq).trim();
			const value = pair.slice(eq + 1).trim();
			const cleared =
				value === "" ||
				attrs.some((a) => a.trim().toLowerCase() === "max-age=0");
			if (cleared) cookies.delete(name);
			else cookies.set(name, value);
		}
		const text = await res.text();
		let parsed: unknown = null;
		if (text !== "") {
			try {
				parsed = JSON.parse(text);
			} catch {
				parsed = text;
			}
		}
		return { status: res.status, body: parsed as T, res, text };
	}

	return {
		cookies,
		request,
		get: (path, headers) => request("GET", path, undefined, headers),
		post: (path, body, headers) => request("POST", path, body, headers),
		patch: (path, body, headers) => request("PATCH", path, body, headers),
		put: (path, body, headers) => request("PUT", path, body, headers),
		delete: (path, headers) => request("DELETE", path, undefined, headers),
	};
}

export type TestApp = {
	app: Hono<AppEnv>;
	ctx: TestCtx;
	config: Config;
	/** Mutable clock that drives the rate limiters. */
	clock: { now: number };
	/** The MCP endpoint's sessions (no timers: tests call `sweep()` themselves). */
	mcp: Mcp;
	/** The app's rate limiters (to observe or wrap in tests). */
	limits: Limits;
	/** The import runner (not started: tests call `runNow()` or `step()`). */
	imports: ImportJobs;
	/** Shutdown's switch, shared by the app and its MCP. */
	intake: Intake;
	/** The extension host, to activate and deactivate while the app runs. */
	extensions: ExtensionHost;
	/** The license manager over that host (not booted: tests call `boot()`). */
	license: LicenseManager;
	client(options?: ClientOptions): TestClient;
	/**
	 * Adds a person to a workspace through the core services (not HTTP) and
	 * returns a client already signed in as them.
	 */
	addMember(args: {
		workspace: string;
		inviterId: string;
		email: string;
		name?: string;
		role?: Role;
		ip?: string;
	}): Promise<{ client: TestClient; user: UserDTO }>;
};

export const SETUP_BODY = {
	instanceName: "Sandbox",
	workspaceName: "Team One",
	name: "Ana",
	email: "ana@example.com",
	password: "a long password",
	// The setup screen in Spanish: what these tests were written against
	// (without one, the first admin is English).
	locale: "es" as const,
};

/**
 * Webhook names never reach real DNS in tests: `*.internal` answers a private
 * address, anything else a public one.
 */
export const testLookup = async (host: string): Promise<string[]> =>
	host.endsWith(".internal") ? ["10.0.0.7"] : ["93.184.216.34"];

/** Tests never reach the network through the app's webhook runner unless they pass their own POST. */
const offline: WebhookPost = async () => {
	throw new Error("no network in tests");
};

/** What creating an invitation answers, as far as tests need it. */
export type CreatedInvitation = {
	url: string | null;
	invitation: { email: string | null };
};

/**
 * The token of a new invitation: from the link handed back, or else (a
 * mailed invitation never hands it back) from the newest mail to its address.
 */
export function invitationToken(
	ctx: { sent: readonly { to: string; text: string }[] },
	created: CreatedInvitation,
): string {
	const url =
		created.url ??
		[...ctx.sent]
			.reverse()
			.find((m) => m.to === created.invitation.email)
			?.text.match(/https:\/\/\S+\/invite\/\S+/)?.[0];
	if (!url) throw new Error("no invitation link came back or was mailed");
	return url.slice(url.lastIndexOf("/") + 1);
}

/** A full app on a fresh test database, with a controllable rate-limit clock. */
export async function makeTestApp(
	configOverrides: Partial<Config> = {},
	appOverrides: {
		providers?: Providers;
		setupToken?: string | null;
		/** The webhook runner's POST; by default nothing leaves the test (every post fails). */
		webhookPost?: WebhookPost;
		/** How long a download may stay open (shortened by tests). */
		exportMaxMs?: number;
		/** Activated before the app is returned (it must activate). */
		extension?: Extension;
		/** The keys the license manager trusts; `TRUSTED_KEYS` (none) by default. */
		trustedKeys?: TrustedKeys;
	} = {},
): Promise<TestApp> {
	const { extension, trustedKeys, ...overrides } = appOverrides;
	const config = testConfig(configOverrides);
	// Like buildCtx: OCICAT_SMTP_URL shows on the admin screen as the environment's.
	const ctx = await createTestCtx(
		config.smtp ? { mailEnv: mailEnvOf(config.smtp) } : {},
	);
	const clock = { now: 1_000_000 };
	const limits = createLimits(() => clock.now);
	const imports = createImportJobs({ ctx });
	// Quiet: the host's lines land in `ctx.warnings` (errors too), not on the console.
	const extensions = createExtensionHost({
		ctx,
		config,
		log: {
			info: () => {},
			warn: (m) => ctx.log.warn(m),
			error: (m) => ctx.log.warn(m),
		},
	});
	const intake = createIntake();
	const license = createLicenseManager({
		ctx,
		config,
		host: extensions,
		keys: trustedKeys ?? TRUSTED_KEYS,
		warn: (m) => ctx.log.warn(m),
	});
	const mcp = createMcp({ ctx, timeZone: config.timeZone, extensions, intake });
	const app = createApp({
		ctx,
		config,
		intake,
		extensions,
		license,
		limits,
		mcp,
		imports,
		webhookLookup: testLookup,
		webhookPost: offline,
		...overrides,
	});
	if (extension) {
		const status = await extensions.activate(extension);
		if (status.state !== "active")
			throw new Error(
				`makeTestApp: the extension did not activate: ${JSON.stringify(status)}`,
			);
	}
	const client = (options?: ClientOptions) =>
		createClient(app, config.publicUrl, options);
	return {
		app,
		ctx,
		config,
		clock,
		mcp,
		limits,
		imports,
		extensions,
		license,
		intake,
		client,
		async addMember({ workspace, inviterId, email, name, role, ip }) {
			const inviter = { kind: "user", userId: inviterId, via: "web" } as const;
			const { url: handedBack } = await createInvitation(
				ctx,
				inviter,
				workspace,
				{ email, role: role ?? "member", teamIds: [] },
			);
			const token = invitationToken(ctx, {
				url: handedBack,
				invitation: { email: email.toLowerCase() },
			});
			const accepted = await acceptInvitation(ctx, null, token, {
				name: name ?? email.split("@")[0] ?? "Person",
				password: SETUP_BODY.password,
				// Members speak the language of the setup screen, as the tests expect.
				locale: SETUP_BODY.locale,
			});
			const c = client({
				...(ip ? { ip } : {}),
				lang: SETUP_BODY.locale,
			});
			c.cookies.set(
				sessionCookieName(config.publicUrl),
				accepted.sessionToken ?? "",
			);
			return { client: c, user: accepted.user };
		},
	};
}
