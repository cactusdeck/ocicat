import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import {
	type APIRequestContext,
	type Browser,
	expect,
	type Page,
	type PlaywrightWorkerArgs,
	type TestInfo,
} from "@playwright/test";
import en from "../apps/web/src/i18n/en";
import es from "../apps/web/src/i18n/es";

type Key = keyof typeof es;
const dictionaries = { es, en };

export const PASSWORD = "correct horse battery";
export const ADMIN = { name: "Ada Admin", email: "ada@example.com" };
export const GUEST = { name: "Gus Guest", email: "gus@example.com" };

/** Text the page shows for `key`, in the language this project runs in. */
export function dictionary(locale: "es" | "en") {
	return (key: Key, vars: Record<string, string | number> = {}) =>
		dictionaries[locale][key].replace(/\{(\w+)\}/g, (_, name) =>
			String(vars[name] ?? ""),
		);
}

export async function expectNoSeriousViolations(page: Page) {
	const { violations } = await new AxeBuilder({ page }).analyze();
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

export interface Api {
	baseURL: string;
	request: APIRequestContext;
	get<T>(path: string): Promise<T>;
	post<T>(path: string, body?: unknown): Promise<T>;
	put<T>(path: string, body: unknown): Promise<T>;
	patch<T>(path: string, body: unknown): Promise<T>;
	dispose(): Promise<void>;
}

/** A client for `/api/v1` with its own cookie jar; every call must succeed or it throws. */
export async function openApi(
	playwright: PlaywrightWorkerArgs["playwright"],
	baseURL: string,
): Promise<Api> {
	const request = await playwright.request.newContext({
		baseURL,
		// A state-changing request must come from the public URL (CSRF check).
		extraHTTPHeaders: { origin: baseURL },
	});
	async function send<T>(
		method: "get" | "post" | "put" | "patch",
		path: string,
		body?: unknown,
	): Promise<T> {
		const response = await request[method](`/api/v1${path}`, {
			...(body === undefined ? {} : { data: body }),
		});
		const text = await response.text();
		if (!response.ok())
			throw new Error(
				`${method.toUpperCase()} ${path}: ${response.status()} ${text}`,
			);
		return (text === "" ? undefined : JSON.parse(text)) as T;
	}
	return {
		baseURL,
		request,
		get: (path) => send("get", path),
		post: (path, body) => send("post", path, body),
		put: (path, body) => send("put", path, body),
		patch: (path, body) => send("patch", path, body),
		dispose: () => request.dispose(),
	};
}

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
			const { url } = await admin.post<{ url: string }>(
				`/workspaces/${workspaceSlug}/invitations`,
				{ email: person.email, role },
			);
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
		const context = await browser.newContext({
			...testInfo.project.use,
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

/** Creates `count` tasks in `statusId`, `batch` requests at a time, and returns when all exist. */
export async function seedMany(
	api: Api,
	projectId: string,
	statusId: string,
	count: number,
	label: string,
	batch = 20,
): Promise<void> {
	for (let from = 0; from < count; from += batch) {
		await Promise.all(
			Array.from({ length: Math.min(batch, count - from) }, (_, i) =>
				api.post("/tasks", {
					projectId,
					title: `${label} ${from + i + 1}`,
					statusId,
					priority: (["none", "low", "medium", "high"] as const)[
						(from + i) % 4
					],
				}),
			),
		);
	}
}

// ---- A server of its own ------------------------------------------------------------------
// For the case that stops and starts the server: the servers behind `webServer` belong to
// Playwright and must not be touched.

const repoRoot = join(__dirname, "..");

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
}

/** A Pulso on its own port that keeps `dataDir` between `stop()` and `start()`. */
export function ownServer(port: number, dataDir: string): OwnServer {
	const origin = `http://localhost:${port}`;
	let child: ChildProcess | undefined;
	return {
		origin,
		async start() {
			const started = spawn(
				process.execPath,
				[join(repoRoot, "apps/server/dist/main.js")],
				{
					stdio: ["ignore", "ignore", "inherit"],
					env: {
						...process.env,
						PORT: String(port),
						PULSO_PUBLIC_URL: origin,
						PULSO_DATA_DIR: dataDir,
						PULSO_WEB_DIR: join(repoRoot, "apps/web/dist"),
					},
				},
			);
			child = started;
			for (let i = 0; i < 150; i++) {
				if (started.exitCode !== null) throw new Error("the server exited");
				try {
					if ((await fetch(`${origin}/api/v1/health`)).ok) return;
				} catch {}
				await new Promise((r) => setTimeout(r, 200));
			}
			throw new Error("the server did not answer /api/v1/health in 30 s");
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
	};
}
