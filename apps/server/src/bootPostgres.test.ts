import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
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

async function start(databaseUrl: string): Promise<Run & { port: number }> {
	const port = await freePort();
	const child = spawn("node", [outfile], {
		cwd: scratch,
		env: {
			PATH: process.env.PATH,
			PULSO_PUBLIC_URL: `http://localhost:${port}`,
			PORT: String(port),
			PULSO_DATA_DIR: tempDir(),
			PULSO_DATABASE_URL: databaseUrl,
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
	while (!run.output().includes("escuchando")) {
		if (Date.now() > deadline || run.child.exitCode !== null)
			throw new Error(`did not start: ${run.output()}`);
		await new Promise((r) => setTimeout(r, 50));
	}
}

describe("booting with PULSO_DATABASE_URL", () => {
	it("exits 1 with one line, without the password, on a URL that is not PostgreSQL", async () => {
		const run = await start(`mysql://pulso:${PASSWORD}@db/pulso`);
		expect(await run.exit).toBe(1);
		const out = run.output().trim();
		expect(out).toContain("PULSO_DATABASE_URL");
		expect(out).not.toContain(PASSWORD);
		expect(out.split("\n")).toHaveLength(1);
	});

	it("exits 1 after its attempts when nothing answers, without the password", async () => {
		const port = await freePort();
		const run = await start(
			`postgres://pulso:${PASSWORD}@127.0.0.1:${port}/pulso`,
		);
		expect(await run.exit).toBe(1);
		const out = run.output().trim();
		expect(out).toContain(`127.0.0.1:${port}/pulso`);
		expect(out).toContain("3 intentos");
		expect(out).not.toContain(PASSWORD);
		expect(out.split("\n")).toHaveLength(1);
	}, 20_000);
});

describe.skipIf(!PG_TEST_URL)(
	"booting on a real PostgreSQL (needs PULSO_TEST_PG_URL)",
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
			expect(second.output()).toContain("Otro Pulso");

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
				const taking = other.unsafe(`SELECT pg_advisory_lock(${PG_LOCK_KEY})`);
				await new Promise((r) => setTimeout(r, 100));
				await admin`SELECT pg_terminate_backend(${holder?.pid as number})`;
				await taking;
				expect(await run.exit).toBe(3);
				expect(run.output()).toContain("Otro Pulso tomó el bloqueo");
				expect(run.output()).not.toContain(url);
			} finally {
				await other.end();
				await admin.end();
			}
		}, 60_000);
	},
);
