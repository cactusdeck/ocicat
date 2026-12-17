import { type ChildProcess, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
	type Browser,
	type BrowserContext,
	test as base,
	expect,
	type Locator,
	type Page,
	type PlaywrightWorkerArgs,
	type TestInfo,
} from "@playwright/test";
import en from "../apps/web/src/i18n/en";
import es from "../apps/web/src/i18n/es";
import { type Api, openApi } from "./api";
import {
	assertRun,
	containerArgs,
	containerEnv,
	containerLogs,
	createVolume,
	imageOf,
	removeVolume,
	startContainer,
	stopContainer,
} from "./image.mjs";

type Key = keyof typeof es;
const dictionaries = { es, en };

// ---- Content Security Policy watcher -----------------------------------------------------
// Every spec imports `test` and `expect` from here. A page that breaks the policy (blocked
// script, style, image, form target or connection) fails the test that loaded it.

export { expect };

const VIOLATION_MARK = "OCICAT-CSP-VIOLATION";

/** Reports every `securitypolicyviolation` of the context's pages through the console. */
const REPORT_VIOLATIONS = `document.addEventListener("securitypolicyviolation", (e) => {
	console.error("${VIOLATION_MARK} " + e.violatedDirective + " " + e.blockedURI + " at " + e.documentURI);
});`;

function watchContext(context: BrowserContext, violations: string[]) {
	void context.addInitScript(REPORT_VIOLATIONS);
	context.on("console", (message) => {
		const text = message.text();
		if (
			text.includes(VIOLATION_MARK) ||
			text.includes("Content Security Policy")
		)
			violations.push(text);
	});
}

export const test = base.extend<{
	cspWatcher: undefined;
	noPageInErrors: undefined;
}>({
	// A failed locator assertion carries the page's ARIA tree, which Playwright writes into
	// error-context.md and the report: a field with a public link or a token would leave that
	// credential in test-results/ (the configs turn off the other page snapshot with
	// PLAYWRIGHT_NO_COPY_PROMPT). The error and the code excerpt stay.
	noPageInErrors: [
		// biome-ignore lint/correctness/noEmptyPattern: Playwright reads a fixture's needs from this pattern; it needs none.
		async ({}, use, testInfo) => {
			await use(undefined);
			for (const error of testInfo.errors)
				delete (error as { errorContext?: string }).errorContext;
		},
		{ auto: true },
	],
	cspWatcher: [
		async ({ browser, context }, use) => {
			const violations: string[] = [];
			watchContext(context, violations);
			// Contexts a spec opens itself (a second person, a visitor) are watched too.
			const open = browser.newContext.bind(browser);
			browser.newContext = async (...args) => {
				const created = await open(...args);
				watchContext(created, violations);
				return created;
			};
			try {
				await use();
			} finally {
				browser.newContext = open;
			}
			expect(violations, "Content Security Policy violations").toEqual([]);
		},
		{ auto: true },
	],
});

export const PASSWORD = "correct horse battery";
export const ADMIN = { name: "Ada Admin", email: "ada@example.com" };
export const GUEST = { name: "Gus Guest", email: "gus@example.com" };

/** Text the page shows for `key`, in the language this project runs in. */
export function dictionary(locale: "es" | "en") {
	return (key: Key, vars: Record<string, string | number> = {}) => {
		// No extension here, so the app is Ocicat.
		const given: Record<string, string | number> = { app: "Ocicat", ...vars };
		return dictionaries[locale][key].replace(/\{(\w+)\}/g, (_, name) =>
			String(given[name] ?? ""),
		);
	};
}

/** A calendar day `offset` days from today, in this machine's time zone (the browser's too). */
export function day(offset: number): string {
	const d = new Date();
	d.setDate(d.getDate() + offset);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Waits for the transitions to end, so a contrast check does not read a color halfway between two. */
export const settled = (page: Page) =>
	page.evaluate(() =>
		Promise.allSettled(document.getAnimations().map((a) => a.finished)),
	);

/** Drags `source` onto the middle of `target` with the mouse, in small steps. */
export async function drag(page: Page, source: Locator, target: Locator) {
	const from = await source.boundingBox();
	const to = await target.boundingBox();
	if (!from || !to) throw new Error("the elements are not on screen");
	await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
	await page.mouse.down();
	await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
		steps: 15,
	});
	await page.mouse.up();
}

/** Waits for the animations and transitions that end; a loop (a spinner) is not waited for. */
const endingAnimationsDone = (page: Page) =>
	page.evaluate(() =>
		Promise.allSettled(
			document
				.getAnimations()
				.filter(
					(a) =>
						a.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY,
				)
				.map((a) => a.finished),
		),
	);

/**
 * Fails on any serious or critical axe violation of the page, or only of `include` (a selector).
 * The scan reads colors as they are painted: a notice or a dialog halfway through its fade (in,
 * or out when it closes by itself, maybe while the scan runs) has neither its own colors nor the
 * page's, and its contrast fails. So the page scans with reduced motion, where every animation
 * and transition of the app lasts 0.01 ms (apps/web/src/styles/global.css), once the running
 * ones that end are done; then motion is as it was.
 */
export async function expectNoSeriousViolations(page: Page, include?: string) {
	await page.emulateMedia({ reducedMotion: "reduce" });
	let violations: Awaited<ReturnType<AxeBuilder["analyze"]>>["violations"];
	try {
		await endingAnimationsDone(page);
		const builder = new AxeBuilder({ page });
		({ violations } = await (include
			? builder.include(include)
			: builder
		).analyze());
	} finally {
		await page.emulateMedia({ reducedMotion: null });
	}
	const serious = violations.filter(
		(v) => v.impact === "serious" || v.impact === "critical",
	);
	expect(
		serious.map(
			(v) =>
				`${v.id}: ${v.nodes.map((n) => `${n.html} :: ${n.failureSummary}`).join(" | ")}`,
		),
	).toEqual([]);
}

// ---- Seeding through the API -------------------------------------------------------------
// Specs that do not test the sign-up journey itself build their data over HTTP: faster, and it
// keeps the screen under test free of the steps that lead to it.

export const MEMBER = { name: "Beto Bravo", email: "beto@example.com" };
export const VIEWER = { name: "Gala Guest", email: "gala@example.com" };

export { type Api, openApi, withoutTokens } from "./api";

/** Signs in; when the instance does not exist yet (this spec ran alone) sets it up first. */
export async function signInAsAdmin(api: Api, locale: "es" | "en") {
	const login = await api.request.post("/api/v1/auth/login", {
		data: { email: ADMIN.email, password: PASSWORD },
	});
	if (!login.ok()) {
		await api.post("/setup", {
			instanceName: "Acme HQ",
			workspaceName: "Acme",
			name: ADMIN.name,
			email: ADMIN.email,
			password: PASSWORD,
			locale,
		});
	}
	const workspaces =
		await api.get<{ id: string; slug: string }[]>("/workspaces");
	const workspace = workspaces[0];
	if (!workspace) throw new Error("the instance has no workspace");
	return workspace;
}

/** Creates the person through an invitation by email, unless they can already sign in. */
export async function ensurePerson(
	admin: Api,
	playwright: PlaywrightWorkerArgs["playwright"],
	workspaceSlug: string,
	person: { name: string; email: string },
	role: "member" | "guest",
	locale: "es" | "en",
): Promise<string> {
	const own = await openApi(playwright, admin.baseURL);
	try {
		const login = await own.request.post("/api/v1/auth/login", {
			data: { email: person.email, password: PASSWORD },
		});
		if (!login.ok()) {
			const { url } = await admin.post<{ url: string | null }>(
				`/workspaces/${workspaceSlug}/invitations`,
				{ email: person.email, role },
			);
			// The link comes back only when no mail went out (mail not set up yet).
			if (!url) throw new Error("ensurePerson: the invitation was mailed");
			const token = url.split("/").pop();
			await own.post(`/invitations/by-token/${token}/accept`, {
				name: person.name,
				password: PASSWORD,
				locale,
			});
		}
		const me = await own.get<{ user: { id: string } }>("/auth/me");
		return me.user.id;
	} finally {
		await own.dispose();
	}
}

/**
 * A context of the project's own settings (theme, language, storage) for a person who is not the
 * test's `context`: a second tab owner, a visitor. Every spec opens its contexts here, so the
 * Content Security Policy watcher above sees what each of them loads.
 */
export function newContext(
	browser: Browser,
	testInfo: TestInfo,
	overrides: Parameters<Browser["newContext"]>[0] = {},
): Promise<BrowserContext> {
	return browser.newContext({ ...testInfo.project.use, ...overrides });
}

/**
 * A browser context signed in as `person` (through the API, no login screen), with the
 * theme and language the project runs in.
 */
export async function openSession(
	browser: Browser,
	testInfo: TestInfo,
	playwright: PlaywrightWorkerArgs["playwright"],
	email: string,
	/** Another server than the project's (the restart case runs its own). */
	serverURL?: string,
) {
	const projectURL = String(testInfo.project.use.baseURL);
	const baseURL = serverURL ?? projectURL;
	const api = await openApi(playwright, baseURL);
	try {
		await api.post("/auth/login", { email, password: PASSWORD });
		const { cookies } = await api.request.storageState();
		const origins = (
			testInfo.project.use.storageState as { origins: [] } | undefined
		)?.origins;
		const context = await newContext(browser, testInfo, {
			baseURL,
			storageState: {
				cookies,
				// The theme and language are remembered per origin: carry them to this server's.
				origins: (origins ?? []).map((o) => ({ ...o, origin: baseURL })),
			},
		});
		return { context, page: await context.newPage() };
	} finally {
		await api.dispose();
	}
}

/**
 * The task sheet and page with «Más detalles» open, as a person who left it open would see them:
 * type, epic, parent, cycle, milestone, estimate, labels and custom fields are on screen.
 */
export async function keepMoreDetailsOpen(context: BrowserContext) {
	await context.addInitScript(() => {
		try {
			localStorage.setItem("ocicat.taskMoreDetails", "open");
		} catch {
			// No storage: the test that needs the fields opens it by hand.
		}
	});
}

export interface SeedTask {
	title: string;
	status?: number; // index in the project's statuses
	priority?: "none" | "urgent" | "high" | "medium" | "low";
	assigneeIds?: string[];
}

export interface SeededProject {
	id: string;
	key: string;
	statusIds: string[];
	refs: string[];
}

/** Creates a project and its tasks one after the other (so numbers follow the given order). */
export async function seedProject(
	api: Api,
	workspaceSlug: string,
	project: { name: string; key: string; memberIds?: string[] },
	tasks: SeedTask[],
): Promise<SeededProject> {
	const created = await api.post<{
		id: string;
		statuses: { id: string }[];
	}>(`/workspaces/${workspaceSlug}/projects`, {
		name: project.name,
		key: project.key,
		memberIds: project.memberIds ?? [],
	});
	const statusIds = created.statuses.map((s) => s.id);
	const refs: string[] = [];
	for (const task of tasks) {
		const made = await api.post<{ ref: string }>("/tasks", {
			projectId: created.id,
			title: task.title,
			statusId: statusIds[task.status ?? 0],
			priority: task.priority ?? "none",
			assigneeIds: task.assigneeIds ?? [],
		});
		refs.push(made.ref);
	}
	return { id: created.id, key: project.key, statusIds, refs };
}

/**
 * Creates `count` tasks in `statusId`, `batch` requests at a time, and returns when all exist,
 * with their ids in the order of their titles.
 */
export async function seedMany(
	api: Api,
	projectId: string,
	statusId: string,
	count: number,
	label: string,
	batch = 20,
	/** More properties for the task at `index` (0-based, across the whole call): type, epic, fields. */
	extra?: (index: number) => Record<string, unknown>,
): Promise<string[]> {
	const ids: string[] = [];
	for (let from = 0; from < count; from += batch) {
		const made = await Promise.all(
			Array.from({ length: Math.min(batch, count - from) }, (_, i) =>
				api.post<{ id: string }>("/tasks", {
					projectId,
					title: `${label} ${from + i + 1}`,
					statusId,
					priority: (["none", "low", "medium", "high"] as const)[
						(from + i) % 4
					],
					...extra?.(from + i),
				}),
			),
		);
		ids.push(...made.map((task) => task.id));
	}
	return ids;
}

// ---- A server of its own ------------------------------------------------------------------
// For the case that stops and starts the server: the servers behind `webServer` belong to
// Playwright and must not be touched.

const repoRoot = join(__dirname, "..");

/**
 * The server entry that trusts the run's ephemeral keys (apps/server/src/testing/mainE2e.ts),
 * compiled here by e2e/run.mjs (e2e/license.mjs).
 */
export const E2E_ENTRY = join(repoRoot, "e2e/.build/mainE2e.js");

export function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address() as { port: number };
			server.close(() => resolve(port));
		});
	});
}

export interface OwnServer {
	origin: string;
	start(): Promise<void>;
	/** SIGTERM, like a deploy: waits until the process is gone. */
	stop(): Promise<void>;
	/** Stops it for good and removes what it kept outside `dataDir` (the image's volume). */
	remove(): Promise<void>;
}

/**
 * The name an Ocicat server of the run gives this machine's loopback, where the specs' receivers
 * listen: the loopback itself, or the way out of its container on an image (e2e/image.mjs).
 */
export const SERVER_HOST = process.env.OCICAT_E2E_SERVER_HOST ?? "127.0.0.1";

/**
 * The database of a spec's own server for the running project: SQLite (`""`), or on a
 * PostgreSQL chain the empty database its webServer made (metadata `ownDatabase`) on the run's
 * PostgreSQL (OCICAT_TEST_PG_URL, which `pnpm e2e` provides).
 */
export function ownDatabaseUrl(metadata: unknown): string {
	const name = (metadata as { ownDatabase?: string }).ownDatabase;
	if (!name) return "";
	const server = process.env.OCICAT_TEST_PG_URL;
	if (!server)
		throw new Error("A PostgreSQL project needs OCICAT_TEST_PG_URL.");
	const url = new URL(server);
	url.pathname = `/${name}`;
	return url.toString();
}

/** Waits for `/api/v1/health` of `origin` for up to 30 s, while `alive()` says the server runs. */
async function answers(origin: string, alive: () => boolean) {
	for (let i = 0; i < 150; i++) {
		if (!alive()) throw new Error("the server exited");
		try {
			if ((await fetch(`${origin}/api/v1/health`)).ok) return;
		} catch {}
		await new Promise((r) => setTimeout(r, 200));
	}
	throw new Error("the server did not answer /api/v1/health in 30 s");
}

/**
 * An Ocicat on its own port that keeps `dataDir` (and its database: SQLite in it, or the
 * PostgreSQL of `databaseUrl`) between `stop()` and `start()`. On an image (OCICAT_E2E_IMAGE,
 * and no `entry`) it is a container of it, whose data stays in a volume of the run instead.
 */
export function ownServer(
	port: number,
	dataDir: string,
	databaseUrl = "",
	/** Another server entry than the production one (the license spec's `E2E_ENTRY`). */
	entry?: string,
): OwnServer {
	const image = entry ? null : imageOf();
	if (image) {
		assertRun();
		return ownContainer(image, port, databaseUrl);
	}
	const origin = `http://localhost:${port}`;
	let child: ChildProcess | undefined;
	// The run's test keys reach the e2e entry only, never the production one.
	const { OCICAT_E2E_TRUSTED_KEYS: keys, ...inherited } = process.env;
	return {
		origin,
		async start() {
			const started = spawn(
				process.execPath,
				[entry ?? join(repoRoot, "apps/server/dist/main.js")],
				{
					stdio: ["ignore", "ignore", "inherit"],
					env: {
						...inherited,
						...(entry && keys ? { OCICAT_E2E_TRUSTED_KEYS: keys } : {}),
						PORT: String(port),
						OCICAT_PUBLIC_URL: origin,
						OCICAT_DATA_DIR: dataDir,
						// Explicit: a OCICAT_DATABASE_URL of the shell must not leak in.
						OCICAT_DATABASE_URL: databaseUrl,
						OCICAT_WEB_DIR: join(repoRoot, "apps/web/dist"),
					},
				},
			);
			child = started;
			await answers(origin, () => started.exitCode === null);
		},
		async stop() {
			const running = child;
			child = undefined;
			if (!running || running.exitCode !== null) return;
			const gone = new Promise<void>((resolve) =>
				running.once("exit", () => resolve()),
			);
			running.kill("SIGTERM");
			const timer = setTimeout(() => running.kill("SIGKILL"), 15_000);
			await gone;
			clearTimeout(timer);
		},
		async remove() {
			await this.stop();
		},
	};
}

/** `ownServer` on the image: one container per start, on one volume of the run. */
function ownContainer(
	image: string,
	port: number,
	databaseUrl: string,
): OwnServer {
	const origin = `http://localhost:${port}`;
	const run = process.env.OCICAT_E2E_RUN ?? "";
	const volume = `ocicat-e2e-own-${port}-${run}`;
	const name = `ocicat-e2e-own-${port}-${run}`;
	let volumeMade = false;
	let running = false;
	return {
		origin,
		async start() {
			if (!volumeMade) createVolume(volume, run);
			volumeMade = true;
			const values = containerEnv({
				port,
				databaseUrl,
				serverHost: SERVER_HOST,
			});
			startContainer(
				containerArgs({
					image,
					name,
					port,
					network: process.env.OCICAT_E2E_NETWORK,
					run,
					volume,
					env: Object.keys(values),
				}),
				values,
			);
			running = true;
			try {
				await answers(origin, () => running);
			} catch (error) {
				throw new Error(
					`${error instanceof Error ? error.message : error}:\n${containerLogs(name)}`,
				);
			}
		},
		async stop() {
			if (!running) return;
			running = false;
			stopContainer(name);
		},
		async remove() {
			await this.stop();
			if (volumeMade) removeVolume(volume);
			volumeMade = false;
		},
	};
}

// ---- A real MCP client and the receivers it needs -----------------------------------------
// The SDK client connects to `<origin>/mcp` the way an agent does; the receivers are the
// loopback servers an OAuth redirect and a webhook need.

/** An MCP client of the SDK, connected over HTTP with a Bearer token. */
export async function connectMcp(
	origin: string,
	token: string,
	name = "test client",
) {
	const client = new Client({ name, version: "1.0.0" });
	const transport = new StreamableHTTPClientTransport(
		new URL(`${origin}/mcp`),
		{
			requestInit: { headers: { authorization: `Bearer ${token}` } },
		},
	);
	await client.connect(transport);
	return client;
}

/** What a tool answered: its JSON block parsed, or the error text of an `isError` result. */
export async function callTool(
	client: Client,
	name: string,
	args: Record<string, unknown> = {},
): Promise<{ ok: boolean; text: string; json: Record<string, unknown> }> {
	const result = (await client.callTool({ name, arguments: args })) as {
		isError?: boolean;
		content: { type: string; text?: string }[];
	};
	const text = result.content.map((c) => c.text ?? "").join("\n");
	let json: Record<string, unknown> = {};
	if (!result.isError) {
		try {
			json = JSON.parse(text);
		} catch {}
	}
	return { ok: !result.isError, text, json };
}

export interface Receiver {
	url: string;
	/** Resolves with the first request that satisfies `match`, or rejects after `timeoutMs`. */
	next(
		match: (request: ReceivedRequest) => boolean,
		timeoutMs?: number,
	): Promise<ReceivedRequest>;
	close(): Promise<void>;
}
export interface ReceivedRequest {
	method: string;
	url: string;
	headers: Record<string, string | string[] | undefined>;
	body: string;
}

/** A loopback HTTP server that answers 200 and keeps every request it gets. */
export async function startReceiver(): Promise<Receiver> {
	const seen: ReceivedRequest[] = [];
	const waiting = new Set<() => void>();
	const server = createHttpServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c: Buffer) => chunks.push(c));
		req.on("end", () => {
			seen.push({
				method: req.method ?? "",
				url: req.url ?? "",
				headers: req.headers,
				body: Buffer.concat(chunks).toString("utf8"),
			});
			res.writeHead(200, { "content-type": "text/plain" });
			res.end("ok");
			for (const wake of [...waiting]) wake();
		});
	});
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	const { port } = server.address() as { port: number };
	return {
		// As the server reaches it (on an image, from its container).
		url: `http://${SERVER_HOST}:${port}`,
		next(match, timeoutMs = 60_000) {
			return new Promise((resolve, reject) => {
				const check = () => {
					const found = seen.find(match);
					if (!found) return false;
					waiting.delete(check);
					clearTimeout(timer);
					resolve(found);
					return true;
				};
				const timer = setTimeout(() => {
					waiting.delete(check);
					reject(new Error("no matching request reached the receiver"));
				}, timeoutMs);
				if (!check()) waiting.add(check);
			});
		},
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}

// ---- A local SMTP receiver ------------------------------------------------------------------
// Mail never leaves the machine: the mail spec points Ocicat at this loopback server, which
// speaks just enough SMTP (EHLO/HELO, MAIL, RCPT, DATA, RSET, NOOP, QUIT; no TLS, no AUTH) and
// keeps every message in memory, decoded. Nothing here prints a message: links carry tokens.

export interface ReceivedMail {
	/** Envelope recipients (RCPT TO), lowercased. */
	to: string[];
	/** Headers, names lowercased, folded lines joined and encoded words decoded. */
	headers: Record<string, string>;
	subject: string;
	/** The text/plain part, decoded; empty when there is none. */
	text: string;
	/** The text/html part, decoded; empty when there is none. */
	html: string;
}

export interface SmtpReceiver {
	/** Where the server reaches it (on an image, from its container): the screen's host and port. */
	host: string;
	port: number;
	/** Every message received so far, in order. */
	messages: ReceivedMail[];
	/** Resolves with the first message that satisfies `match`, or rejects after `timeoutMs`. */
	next(
		match: (mail: ReceivedMail) => boolean,
		timeoutMs?: number,
	): Promise<ReceivedMail>;
	close(): Promise<void>;
}

/** Bytes kept as a latin1 string, read as UTF-8. */
const utf8 = (latin1: string) => Buffer.from(latin1, "latin1").toString("utf8");

function decodeQuotedPrintable(latin1: string): string {
	return utf8(
		latin1
			.replace(/=\r?\n/g, "")
			.replace(/=([0-9A-Fa-f]{2})/g, (_, hex: string) =>
				String.fromCharCode(Number.parseInt(hex, 16)),
			),
	);
}

/** RFC 2047 encoded words (`=?UTF-8?Q?…?=`, `=?UTF-8?B?…?=`) in a header value. */
function decodeWords(value: string): string {
	return value
		.replace(/(\?=)\s+(=\?)/g, "$1$2")
		.replace(
			/=\?[^?]+\?([QqBb])\?([^?]*)\?=/g,
			(_, encoding: string, data: string) =>
				encoding.toUpperCase() === "B"
					? Buffer.from(data, "base64").toString("utf8")
					: decodeQuotedPrintable(data.replace(/_/g, " ")),
		);
}

function parseHeaders(block: string): Record<string, string> {
	const headers: Record<string, string> = {};
	for (const line of block.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
		const colon = line.indexOf(":");
		if (colon <= 0) continue;
		const name = line.slice(0, colon).trim().toLowerCase();
		headers[name] = decodeWords(utf8(line.slice(colon + 1).trim()));
	}
	return headers;
}

/** Splits a MIME entity into its text and HTML parts (multipart bodies recursively). */
function readEntity(
	raw: string,
	into: { text: string; html: string },
): Record<string, string> {
	const split = raw.search(/\r?\n\r?\n/);
	const head = split < 0 ? raw : raw.slice(0, split);
	const body = split < 0 ? "" : raw.slice(split).replace(/^\r?\n\r?\n/, "");
	const headers = parseHeaders(head);
	const type = headers["content-type"] ?? "text/plain";
	const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
	if (/^multipart\//i.test(type) && boundary) {
		const parts = body.split(`--${boundary}`).slice(1);
		for (const part of parts) {
			if (part.startsWith("--")) break;
			readEntity(part.replace(/^\r?\n/, ""), into);
		}
		return headers;
	}
	const encoding = (headers["content-transfer-encoding"] ?? "").toLowerCase();
	const decoded =
		encoding === "quoted-printable"
			? decodeQuotedPrintable(body)
			: encoding === "base64"
				? Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8")
				: utf8(body);
	if (/^text\/html/i.test(type)) into.html ||= decoded;
	else if (/^text\/plain/i.test(type)) into.text ||= decoded;
	return headers;
}

/** A loopback SMTP server on a free port that accepts every message and keeps it. */
export async function startSmtpReceiver(): Promise<SmtpReceiver> {
	const messages: ReceivedMail[] = [];
	const waiting = new Set<() => void>();
	const sockets = new Set<Socket>();
	const server = createServer((socket) => {
		sockets.add(socket);
		socket.on("close", () => sockets.delete(socket));
		socket.on("error", () => socket.destroy());
		socket.setEncoding("latin1");
		let buffer = "";
		let inData = false;
		let to: string[] = [];
		const reply = (line: string) => socket.write(`${line}\r\n`);
		reply("220 ocicat-e2e ESMTP");
		socket.on("data", (chunk: string) => {
			buffer += chunk;
			for (;;) {
				if (inData) {
					const end = buffer.startsWith(".\r\n")
						? 0
						: buffer.indexOf("\r\n.\r\n");
					if (end < 0) return;
					const data = end === 0 ? "" : buffer.slice(0, end);
					buffer = buffer.slice(end === 0 ? 3 : end + 5);
					inData = false;
					// Dot-stuffing: a line that starts with "." was sent as "..".
					const raw = data.replace(/^\.\./gm, ".");
					const parts = { text: "", html: "" };
					const headers = readEntity(raw, parts);
					messages.push({
						to,
						headers,
						subject: headers.subject ?? "",
						...parts,
					});
					to = [];
					reply("250 OK: queued");
					for (const wake of [...waiting]) wake();
					continue;
				}
				const eol = buffer.indexOf("\r\n");
				if (eol < 0) return;
				const line = buffer.slice(0, eol);
				buffer = buffer.slice(eol + 2);
				const verb = line.slice(0, 4).toUpperCase();
				if (verb === "EHLO") reply("250-ocicat-e2e\r\n250 8BITMIME");
				else if (verb === "HELO") reply("250 ocicat-e2e");
				else if (verb === "MAIL") {
					to = [];
					reply("250 OK");
				} else if (verb === "RCPT") {
					const address = /<([^>]*)>/.exec(line)?.[1] ?? "";
					to.push(utf8(address).toLowerCase());
					reply("250 OK");
				} else if (verb === "DATA") {
					inData = true;
					reply("354 End data with <CR><LF>.<CR><LF>");
				} else if (verb === "RSET") {
					to = [];
					reply("250 OK");
				} else if (verb === "NOOP") reply("250 OK");
				else if (verb === "QUIT") {
					reply("221 Bye");
					socket.end();
					return;
				} else reply("502 Command not implemented");
			}
		});
	});
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	const { port } = server.address() as { port: number };
	return {
		host: SERVER_HOST,
		port,
		messages,
		next(match, timeoutMs = 60_000) {
			return new Promise((resolve, reject) => {
				const check = () => {
					const found = messages.find(match);
					if (!found) return false;
					waiting.delete(check);
					clearTimeout(timer);
					resolve(found);
					return true;
				};
				const timer = setTimeout(() => {
					waiting.delete(check);
					reject(new Error("no matching mail reached the SMTP receiver"));
				}, timeoutMs);
				if (!check()) waiting.add(check);
			});
		},
		close: () =>
			new Promise<void>((resolve) => {
				for (const socket of sockets) socket.destroy();
				server.close(() => resolve());
			}),
	};
}

/** True when `header` (`t=<s>,v1=<hex>`) is the HMAC-SHA256 of `<t>.<body>` under `secret`. */
export function signatureMatches(
	secret: string,
	header: string,
	body: string,
): boolean {
	const t = /(?:^|,)t=(\d+)/.exec(header)?.[1];
	const v1 = /(?:^|,)v1=([0-9a-f]+)/.exec(header)?.[1];
	if (!t || !v1) return false;
	return (
		createHmac("sha256", secret).update(`${t}.${body}`).digest("hex") === v1
	);
}
