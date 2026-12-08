import { type ChildProcess, spawn } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { build } from "esbuild";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PG_TEST_URL, tempPgDatabase } from "./testing";

// The built server as a process, with a probe extension active (see
// `testing/probeProcess.ts`): how each way of being slow at shutdown ends.
// Either a whole, clean shutdown, or exit 1 at the 10 s deadline: never a
// silent exit 0 that skipped the end.

const root = new URL("..", import.meta.url).pathname;
let scratch = "";
let outfile = "";
const running = new Set<ChildProcess>();

beforeAll(async () => {
	scratch = mkdtempSync(join(root, ".tmp-shutdown-"));
	outfile = join(scratch, "app", "dist", "main.js");
	const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
		dependencies: Record<string, string>;
	};
	const probe = join(root, "src", "testing", "probeProcess.ts");
	// The options of `scripts/build.mjs`, with the probe in place of two modules of `boot.ts`.
	await build({
		entryPoints: [join(root, "src", "main.ts")],
		outfile,
		bundle: true,
		platform: "node",
		target: "node22",
		format: "esm",
		define: { __PULSO_VERSION__: JSON.stringify("0.0.0-probe") },
		external: Object.keys(pkg.dependencies).filter(
			(d) => !d.startsWith("@cactusdeck/"),
		),
		logLevel: "silent",
		plugins: [
			{
				name: "probe",
				setup(b) {
					b.onResolve({ filter: /^\.\/(db|extensions\/host)$/ }, (args) =>
						args.importer.endsWith(join("src", "boot.ts"))
							? { path: probe }
							: undefined,
					);
				},
			},
		],
	});
}, 60_000);

afterAll(() => {
	// Each one by the handle it was started with.
	for (const child of running) child.kill("SIGKILL");
	if (scratch) rmSync(scratch, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
	const probe = createServer();
	await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
	const { port } = probe.address() as { port: number };
	await new Promise((r) => probe.close(r));
	return port;
}

type Booted = Awaited<ReturnType<typeof boot>>;

/** Starts the probe server, signs Ana up, makes a token and a project. */
async function boot(
	probe: string[],
	options: { databaseUrl?: string; webDir?: string } = {},
) {
	const port = await freePort();
	// Not `tempDir()`: its cleanup after each test would take the others' too.
	const dataDir = mkdtempSync(join(scratch, "data-"));
	const origin = `http://localhost:${port}`;
	const child = spawn("node", [outfile], {
		cwd: scratch,
		env: {
			PATH: process.env.PATH,
			PULSO_PUBLIC_URL: origin,
			PORT: String(port),
			PULSO_DATA_DIR: dataDir,
			PULSO_PROBE: probe.join(","),
			...(options.databaseUrl
				? { PULSO_DATABASE_URL: options.databaseUrl }
				: {}),
			...(options.webDir ? { PULSO_WEB_DIR: options.webDir } : {}),
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	running.add(child);
	let text = "";
	child.stdout?.on("data", (c: Buffer) => {
		text += c.toString();
	});
	child.stderr?.on("data", (c: Buffer) => {
		text += c.toString();
	});
	const exit = new Promise<number | null>((r) =>
		child.on("exit", (code) => {
			running.delete(child);
			r(code);
		}),
	);
	const until = async (line: string, ms = 20_000) => {
		const deadline = Date.now() + ms;
		while (!text.includes(line)) {
			if (Date.now() > deadline || child.exitCode !== null)
				throw new Error(`no "${line}" in: ${text}`);
			await new Promise((r) => setTimeout(r, 20));
		}
	};
	await until("listening");
	await until("probe module:active");
	const url = `http://127.0.0.1:${port}`;
	const json = { "content-type": "application/json", origin };
	const setup = await fetch(`${url}/api/v1/setup`, {
		method: "POST",
		headers: json,
		body: JSON.stringify({
			instanceName: "Sonda",
			workspaceName: "Equipo",
			name: "Ana",
			email: "ana@example.com",
			password: "una contraseña larga",
		}),
	});
	const { workspace } = (await setup.json()) as { workspace: { id: string } };
	const cookie = (setup.headers.getSetCookie()[0] ?? "").split(";")[0] ?? "";
	const made = await fetch(`${url}/api/v1/workspaces/${workspace.id}/tokens`, {
		method: "POST",
		headers: { ...json, cookie },
		body: JSON.stringify({
			name: "sonda",
			scope: "write",
			projectIds: null,
			expiresInDays: null,
		}),
	});
	const { token } = (await made.json()) as { token: string };
	const project = await fetch(
		`${url}/api/v1/workspaces/${workspace.id}/projects`,
		{
			method: "POST",
			headers: { ...json, cookie },
			body: JSON.stringify({ name: "Abierto", key: "OPN" }),
		},
	);
	const { id: projectId } = (await project.json()) as { id: string };
	const bearer = { authorization: `Bearer ${token}` };
	/** A request to the probe's routes, as Ana's token. */
	const ext = (method: string, path: string) =>
		fetch(`${url}/api/v1/ext/probe${path}`, { method, headers: bearer });
	/** Sends `signal` and says how it ended: exit code, seconds from the signal, output. */
	const stop = async (signal: NodeJS.Signals = "SIGTERM") => {
		const sent = Date.now();
		child.kill(signal);
		const code = await exit;
		return { code, seconds: (Date.now() - sent) / 1000, output: text };
	};
	return { child, port, url, origin, dataDir, projectId, ext, until, stop };
}

/** The comments the database holds once the process is gone. */
async function comments(w: Booted, databaseUrl?: string): Promise<number> {
	if (databaseUrl) {
		const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
		try {
			const [row] = await sql`SELECT count(*)::int AS n FROM comments`;
			return row?.n as number;
		} finally {
			await sql.end();
		}
	}
	const db = createClient({ url: `file:${join(w.dataDir, "pulso.db")}` });
	try {
		const result = await db.execute("SELECT count(*) AS n FROM comments");
		return Number(result.rows[0]?.n);
	} finally {
		db.close();
	}
}

const cleanly = (end: { code: number | null; output: string }) => {
	expect(end.code).toBe(0);
	expect(end.output).toContain("probe dispose:out");
	expect(end.output).toContain("probe database:closed");
};

describe.concurrent("a slow extension at shutdown, SQLite", {
	timeout: 60_000,
}, () => {
	it.each([
		["stop-hangs", "stop"],
		["dispose-hangs", "dispose"],
	])(
		"%s: let go at 5 s with a warning, the database closes, exit 0",
		async (what, step) => {
			const w = await boot([what]);
			const end = await w.stop();
			expect(end.code).toBe(0);
			expect(end.output).toContain(`${step} did not finish within 5 s`);
			expect(end.output).toContain("probe database:closed");
			expect(end.seconds).toBeGreaterThanOrEqual(4.9);
			expect(end.seconds).toBeLessThan(9.5);
		},
	);

	it("an afterCommit listener that hangs: exit 1 at the deadline", async () => {
		const w = await boot([]);
		await w.ext("POST", `/task?project=${w.projectId}&listener=hang`);
		await w.until("probe listener:in:hang");
		const end = await w.stop();
		expect(end.code).toBe(1);
		expect(end.seconds).toBeGreaterThanOrEqual(9.5);
	});

	it("a stop that sleeps 7 s is let go at 5 s: the rest is done, then exit 0", async () => {
		const w = await boot(["stop-7s"]);
		const end = await w.stop();
		cleanly(end);
		expect(end.output).toContain("stop did not finish within 5 s");
		expect(end.seconds).toBeGreaterThanOrEqual(4.9);
		expect(end.seconds).toBeLessThan(6.9);
	});

	it("a hung call, then a stop that sleeps 1.5 s: everything is done, then exit 0", async () => {
		const w = await boot(["stop-1500"]);
		void w.ext("GET", "/hung").catch(() => {});
		await w.until("probe hung:in");
		const end = await w.stop("SIGINT");
		cleanly(end);
		expect(end.output).toContain("probe stop:out");
		expect(end.seconds).toBeGreaterThanOrEqual(6.4);
	});
});

/** Ways a stranger, with no account, would keep the server from closing. */
const strangers: Record<string, (w: Booted) => Promise<{ done: () => void }>> =
	{
		"a request whose headers never end": async (w) => {
			const s = await opened(w.port);
			s.write("GET /api/v1/health HTTP/1.1\r\nHost: x\r\n");
			return { done: () => s.destroy() };
		},
		"a sign-in whose body never ends": async (w) => {
			const s = await opened(w.port);
			s.write(
				`POST /api/v1/auth/login HTTP/1.1\r\nHost: x\r\nOrigin: ${w.origin}\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"email":`,
			);
			return { done: () => s.destroy() };
		},
		"an OAuth token request whose body never ends": async (w) => {
			const s = await opened(w.port);
			s.write(
				"POST /oauth/token HTTP/1.1\r\nHost: x\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: 100\r\n\r\ngrant_type=",
			);
			return { done: () => s.destroy() };
		},
		"a big file it never reads": async (w) => {
			const req = httpRequest(`${w.url}/assets/big.js`);
			req.on("error", () => {});
			const answered = new Promise<void>((resolve) =>
				req.on("response", (res) => {
					res.pause();
					resolve();
				}),
			);
			req.end();
			await answered;
			return { done: () => req.destroy() };
		},
		"one who opens a new stuck connection every 100 ms": async (w) => {
			const sockets: Socket[] = [];
			let on = true;
			const again = () => {
				if (!on) return;
				const s = connect({
					port: w.port,
					host: "127.0.0.1",
					allowHalfOpen: true,
				});
				s.on("error", () => {});
				s.on("connect", () =>
					s.write("GET /api/v1/health HTTP/1.1\r\nHost: x\r\n"),
				);
				sockets.push(s);
				setTimeout(again, 100);
			};
			again();
			return {
				done: () => {
					on = false;
					for (const s of sockets) s.destroy();
				},
			};
		},
		"a refused upgrade it never closes": async (w) => {
			const s = await opened(w.port);
			s.write(
				"GET /nowhere HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
			);
			return { done: () => s.destroy() };
		},
	};

/** A raw connection that never closes its side. */
async function opened(port: number): Promise<Socket> {
	const s = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
	s.on("error", () => {});
	s.on("data", () => {});
	await new Promise((r) => s.once("connect", r));
	return s;
}

describe.concurrent("a stranger cannot hold a restart", {
	timeout: 60_000,
}, () => {
	it.each(Object.keys(strangers))(
		"%s: cut past the bound, a whole shutdown, exit 0",
		async (what) => {
			const web = mkdtempSync(join(scratch, "web-"));
			mkdirSync(join(web, "assets"));
			writeFileSync(join(web, "index.html"), "<!doctype html>");
			writeFileSync(join(web, "assets", "big.js"), Buffer.alloc(24 << 20, 97));
			const w = await boot([], { webDir: web });
			const stranger = await (strangers[what] as (typeof strangers)[string])(w);
			await new Promise((r) => setTimeout(r, 200));
			const end = await w.stop();
			stranger.done();
			cleanly(end);
			expect(end.seconds).toBeLessThan(9);
		},
	);

	it("a big file read within the bound arrives whole", async () => {
		const web = mkdtempSync(join(scratch, "web-"));
		mkdirSync(join(web, "assets"));
		writeFileSync(join(web, "index.html"), "<!doctype html>");
		const size = 24 << 20;
		writeFileSync(join(web, "assets", "big.js"), Buffer.alloc(size, 97));
		const w = await boot([], { webDir: web });
		let got = 0;
		const ended = new Promise<void>((resolve) => {
			const req = httpRequest(`${w.url}/assets/big.js`);
			req.on("error", () => resolve());
			req.on("response", (res) => {
				res.pause();
				setTimeout(() => res.resume(), 2_000);
				res.on("data", (c: Buffer) => {
					got += c.length;
				});
				res.on("close", () => resolve());
			});
			req.end();
		});
		await new Promise((r) => setTimeout(r, 200));
		const end = await w.stop();
		await ended;
		cleanly(end);
		expect(got).toBe(size);
	});
});

const databases: Array<[string, () => Promise<string | undefined>]> = [
	["SQLite", async () => undefined],
	...(PG_TEST_URL
		? ([["PostgreSQL", () => tempPgDatabase()]] as Array<
				[string, () => Promise<string | undefined>]
			>)
		: []),
];

// One at a time: each test drops the PostgreSQL databases it made.
describe.each(databases)(
	"what the policy forbids stays forbidden at shutdown, %s",
	{ timeout: 60_000 },
	(_name, database) => {
		it("a host.mcp.run that starts 4.7 s in writes nothing", async () => {
			const databaseUrl = await database();
			const w = await boot(["dispose-1200"], { databaseUrl });
			const task = (await (
				await w.ext("POST", `/task?project=${w.projectId}`)
			).json()) as { ref: string };
			void w.ext("POST", `/late?issue=${task.ref}`).catch(() => {});
			await w.until("probe late:in");
			const end = await w.stop();
			cleanly(end);
			expect(await comments(w, databaseUrl)).toBe(0);
		});

		it("an afterCommit listener in flight still gets forbidden", async () => {
			const databaseUrl = await database();
			const w = await boot([], { databaseUrl });
			await w.ext("POST", `/task?project=${w.projectId}&listener=write`);
			await w.until("probe listener:in:write");
			const end = await w.stop();
			cleanly(end);
			expect(end.output).toContain("probe listener:refused");
			expect(await comments(w, databaseUrl)).toBe(0);
		});

		it("a listener that runs its own transaction and a tool does not deadlock", async () => {
			const databaseUrl = await database();
			const w = await boot([], { databaseUrl });
			await w.ext("POST", `/task?project=${w.projectId}&listener=run`);
			await w.until("probe listener:in:run");
			const end = await w.stop();
			cleanly(end);
			expect(end.output).toContain("probe listener:run:done");
		});
	},
);
