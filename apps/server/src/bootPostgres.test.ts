import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { PG_LOCK_KEY } from "./pgLock";
import { PG_TEST_URL, tempDir, tempPgDatabase } from "./testing";

// The built server, started as a process: what a person sees when the
// database URL is wrong or the database is busy, and how it shuts down.

const root = new URL("..", import.meta.url).pathname;
const PASSWORD = "s3cr3t-Cl4ve";
let scratch = "";
let outfile = "";
const children: ChildProcess[] = [];

beforeAll(() => {
	scratch = mkdtempSync(join(root, ".tmp-boot-pg-"));
	outfile = join(scratch, "app", "dist", "main.js");
	mkdirSync(join(scratch, "app", "dist"), { recursive: true });
	execFileSync("node", ["scripts/build.mjs", outfile], {
		cwd: root,
		stdio: "pipe",
	});
}, 60_000);

afterEach(() => {
	for (const child of children.splice(0)) child.kill("SIGKILL");
});

afterAll(() => {
	if (scratch) rmSync(scratch, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
	const probe = createServer();
	await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
	const { port } = probe.address() as { port: number };
	await new Promise((r) => probe.close(r));
	return port;
}

type Run = {
	child: ChildProcess;
	output: () => string;
	exit: Promise<number | null>;
};

async function start(
	databaseUrl: string,
	dataDir = tempDir(),
): Promise<Run & { port: number }> {
	const port = await freePort();
	const child = spawn("node", [outfile], {
		cwd: scratch,
		env: {
			PATH: process.env.PATH,
			OCICAT_PUBLIC_URL: `http://localhost:${port}`,
			PORT: String(port),
			OCICAT_DATA_DIR: dataDir,
			OCICAT_DATABASE_URL: databaseUrl,
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	children.push(child);
	let text = "";
	child.stdout?.on("data", (c: Buffer) => {
		text += c.toString();
	});
	child.stderr?.on("data", (c: Buffer) => {
		text += c.toString();
	});
	const exit = new Promise<number | null>((r) => child.on("exit", r));
	return { child, port, output: () => text, exit };
}

async function listening(run: Run): Promise<void> {
	const deadline = Date.now() + 20_000;
	while (!run.output().includes("listening")) {
		if (Date.now() > deadline || run.child.exitCode !== null)
			throw new Error(`did not start: ${run.output()}`);
		await new Promise((r) => setTimeout(r, 50));
	}
}

/** A stored file written two days ago: what the orphan sweep would delete. */
function oldFile(dataDir: string): string {
	const dir = join(dataDir, "files", "ab");
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "ab000000-0000-4000-8000-000000000001");
	writeFileSync(file, "attachment");
	const then = (Date.now() - 2 * 24 * 3600_000) / 1000;
	utimesSync(file, then, then);
	return file;
}

describe("switching databases over the same data directory", () => {
	it("SQLite, then PostgreSQL: the second boot exits 1 before connecting and the files stay", async () => {
		const dataDir = tempDir();
		const sqlite = await start("", dataDir);
		await listening(sqlite);
		sqlite.child.kill("SIGTERM");
		expect(await sqlite.exit).toBe(0);
		// The first boot marked the directory, without a word about it.
		expect(existsSync(join(dataDir, "database.json"))).toBe(true);
		expect(sqlite.output()).not.toMatch(/database\.json|OCICAT_ADOPT_DATABASE/);
		const file = oldFile(dataDir);

		const port = await freePort();
		const pg = await start(
			`postgres://ocicat:${PASSWORD}@127.0.0.1:${port}/ocicat`,
			dataDir,
		);
		expect(await pg.exit).toBe(1);
		const out = pg.output();
		expect(out).toMatch(/OCICAT_ADOPT_DATABASE=[0-9a-f]{12}\b/);
		expect(out).toContain("SQLite");
		expect(out).not.toContain(PASSWORD);
		expect(out).not.toContain("attempts");
		expect(existsSync(file)).toBe(true);
	}, 30_000);

	it("PostgreSQL, then SQLite: the boot exits 1 without creating ocicat.db and the files stay", async () => {
		const dataDir = tempDir();
		mkdirSync(dataDir, { recursive: true });
		writeFileSync(
			join(dataDir, "database.json"),
			JSON.stringify({ dialect: "postgres", installationId: "x" }),
		);
		const file = oldFile(dataDir);
		const run = await start("", dataDir);
		expect(await run.exit).toBe(1);
		expect(run.output()).toContain("OCICAT_DATABASE_URL");
		expect(run.output()).toMatch(/OCICAT_ADOPT_DATABASE=[0-9a-f]{12}\b/);
		expect(existsSync(join(dataDir, "ocicat.db"))).toBe(false);
		expect(existsSync(file)).toBe(true);
	});
});

/**
 * A health check whose headers end only on `finish()`: a connection that is
 * not idle, so it is still there while the server shuts down.
 */
async function healthInFlight(port: number) {
	const socket = connect(port, "127.0.0.1");
	await new Promise((r) => socket.once("connect", r));
	let text = "";
	socket.on("data", (c: Buffer) => {
		text += c.toString();
	});
	socket.on("error", () => {});
	const closed = new Promise((r) => socket.once("close", r));
	socket.write("GET /api/v1/health HTTP/1.1\r\nHost: localhost\r\n");
	await new Promise((r) => setTimeout(r, 100));
	return {
		async finish(): Promise<string> {
			socket.write("\r\n");
			await Promise.race([closed, new Promise((r) => setTimeout(r, 2_000))]);
			socket.destroy();
			return text;
		},
	};
}

async function closing(run: Run): Promise<void> {
	const deadline = Date.now() + 20_000;
	while (!run.output().includes("shutting down")) {
		if (Date.now() > deadline || run.child.exitCode !== null)
			throw new Error(`did not begin to close: ${run.output()}`);
		await new Promise((r) => setTimeout(r, 20));
	}
}

describe("a server that is closing says so", () => {
	it.each(["SIGTERM", "SIGINT"] as const)(
		"%s: the next request is 503, the health check too, and it exits 0",
		async (signal) => {
			const run = await start("");
			await listening(run);
			const health = await healthInFlight(run.port);
			run.child.kill(signal);
			await closing(run);
			const answer = await health.finish();
			expect(answer).toContain("HTTP/1.1 503");
			expect(answer).toContain('"unavailable"');
			expect(answer).not.toContain('"ok"');
			expect(await run.exit).toBe(0);
		},
		30_000,
	);
});

describe("booting with OCICAT_DATABASE_URL", () => {
	it("exits 1 with one line, without the password, on a URL that is not PostgreSQL", async () => {
		const run = await start(`mysql://ocicat:${PASSWORD}@db/ocicat`);
		expect(await run.exit).toBe(1);
		const out = run.output().trim();
		expect(out).toContain("OCICAT_DATABASE_URL");
		expect(out).not.toContain(PASSWORD);
		expect(out.split("\n")).toHaveLength(1);
	});

	it("exits 1 after its attempts when nothing answers, without the password", async () => {
		const port = await freePort();
		const run = await start(
			`postgres://ocicat:${PASSWORD}@127.0.0.1:${port}/ocicat`,
		);
		expect(await run.exit).toBe(1);
		const out = run.output().trim();
		expect(out).toContain(`127.0.0.1:${port}/ocicat`);
		expect(out).toContain("3 attempts");
		expect(out).not.toContain(PASSWORD);
		expect(out.split("\n")).toHaveLength(1);
	}, 20_000);
});

describe.skipIf(!PG_TEST_URL)(
	"booting on a real PostgreSQL (needs OCICAT_TEST_PG_URL)",
	() => {
		it("serves, refuses a second process on the same database and closes every connection on SIGTERM", async () => {
			const url = await tempPgDatabase();
			const name = new URL(url).pathname.slice(1);
			const first = await start(url);
			await listening(first);
			const health = await fetch(
				`http://127.0.0.1:${first.port}/api/v1/health`,
			);
			expect(await health.json()).toEqual({ ok: true, database: "postgres" });

			const second = await start(url);
			expect(await second.exit).toBe(1);
			expect(second.output()).toContain("Another Ocicat");

			first.child.kill("SIGTERM");
			expect(await first.exit).toBe(0);
			// Nothing printed the NOTICE of CREATE TABLE IF NOT EXISTS, nor the URL.
			expect(first.output()).not.toMatch(/NOTICE|already exists/i);
			expect(first.output()).not.toContain(url);

			const admin = postgres(PG_TEST_URL as string, {
				max: 1,
				onnotice: () => {},
			});
			try {
				const [row] =
					await admin`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = ${name}`;
				expect(row?.n).toBe(0);
			} finally {
				await admin.end();
			}
		}, 60_000);

		it("stops with exit code 3 when another process takes its lock while the lock connection is cut", async () => {
			const url = await tempPgDatabase();
			const name = new URL(url).pathname.slice(1);
			const run = await start(url);
			await listening(run);
			const other = postgres(url, { max: 1, onnotice: () => {} });
			const admin = postgres(PG_TEST_URL as string, {
				max: 1,
				onnotice: () => {},
			});
			try {
				const [holder] = await admin`
					SELECT l.pid FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
					WHERE l.locktype = 'advisory' AND l.granted AND a.datname = ${name}`;
				// Waits inside PostgreSQL: it gets the lock the moment the session ends.
				await other`SELECT 1`;
				const taking = other.unsafe(`SELECT pg_advisory_lock(${PG_LOCK_KEY})`);
				await new Promise((r) => setTimeout(r, 100));
				const health = await healthInFlight(run.port);
				// No new connection meanwhile, so Ocicat cannot win the race to the lock
				// (its attempts fail and it retries, as when PostgreSQL does not answer).
				await admin.unsafe(`ALTER DATABASE "${name}" ALLOW_CONNECTIONS false`);
				try {
					await admin`SELECT pg_terminate_backend(${holder?.pid as number})`;
					await taking;
				} finally {
					await admin.unsafe(`ALTER DATABASE "${name}" ALLOW_CONNECTIONS true`);
				}
				await closing(run);
				const answer = await health.finish();
				expect(answer).toContain("HTTP/1.1 503");
				expect(answer).not.toContain('"ok"');
				expect(await run.exit).toBe(3);
				expect(run.output()).toContain("Another Ocicat took the lock");
				expect(run.output()).not.toContain(url);
			} finally {
				await other.end();
				await admin.end();
			}
		}, 60_000);
	},
);
