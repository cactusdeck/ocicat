import { type ChildProcess, spawn } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDatabase } from "./db";
import { MODULE_DIR, MODULE_FILE } from "./license/manager";
import { makeTestKeys, signTestLicense } from "./license/testing";
import { type TestModuleOptions, testModuleFile } from "./license/testModules";
import { testConfig } from "./testing";

// The built server as a process, with a signed module and a license key in
// its data directory (C4, C5, C6): the module is active before the server
// listens, a module that hangs does not keep it from starting, a signal
// while activating ends in order, and a port in use takes the orderly way
// out. The entry is written here, in a temporary folder: production never
// reads test keys.

const root = new URL("..", import.meta.url).pathname;
const keys = makeTestKeys();
let scratch = "";
let outfile = "";
const running = new Set<ChildProcess>();

beforeAll(async () => {
	scratch = mkdtempSync(join(root, ".tmp-license-"));
	outfile = join(scratch, "app", "dist", "main.js");
	const entry = join(scratch, "entry.ts");
	writeFileSync(
		entry,
		`import { runOcicat } from ${JSON.stringify(join(root, "src", "boot.ts"))};
runOcicat(process.env, { trustedKeys: JSON.parse(process.env.OCICAT_TEST_KEYS ?? "") }).catch((err) => {
	console.error(err);
	process.exit(1);
});
`,
	);
	const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
		dependencies: Record<string, string>;
	};
	// The options of `scripts/build.mjs`, with this entry.
	await build({
		entryPoints: [entry],
		outfile,
		bundle: true,
		platform: "node",
		target: "node22",
		format: "esm",
		define: { __OCICAT_VERSION__: JSON.stringify("0.0.0-license") },
		external: Object.keys(pkg.dependencies).filter(
			(d) => !d.startsWith("@ocicat/"),
		),
		logLevel: "silent",
	});
}, 60_000);

afterAll(() => {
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

/** A data directory with a migrated database, a license key and the module `o`. */
async function prepared(o: TestModuleOptions): Promise<string> {
	const dataDir = mkdtempSync(join(scratch, "data-"));
	await (await openDatabase(testConfig({ dataDir }))).close();
	const c = createClient({ url: `file:${join(dataDir, "ocicat.db")}` });
	try {
		await c.execute({
			sql: "INSERT INTO instance_settings (key, value) VALUES ('license_key', ?)",
			args: [signTestLicense(keys.license)],
		});
	} finally {
		c.close();
	}
	mkdirSync(join(dataDir, MODULE_DIR), { mode: 0o700 });
	writeFileSync(
		join(dataDir, MODULE_DIR, MODULE_FILE),
		testModuleFile(keys.module, o),
		{ mode: 0o600 },
	);
	return dataDir;
}

function start(dataDir: string, port: number) {
	const startedAt = Date.now();
	const child = spawn("node", [outfile], {
		cwd: scratch,
		env: {
			PATH: process.env.PATH,
			OCICAT_PUBLIC_URL: `http://localhost:${port}`,
			PORT: String(port),
			OCICAT_DATA_DIR: dataDir,
			OCICAT_TEST_KEYS: JSON.stringify(keys.trusted),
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
	const until = async (line: string, ms = 30_000) => {
		const deadline = Date.now() + ms;
		while (!text.includes(line)) {
			if (Date.now() > deadline || child.exitCode !== null)
				throw new Error(`no "${line}" in: ${text}`);
			await new Promise((r) => setTimeout(r, 20));
		}
		return (Date.now() - startedAt) / 1000;
	};
	const url = `http://127.0.0.1:${port}`;
	return {
		child,
		url,
		until,
		output: () => text,
		exit,
		async stop() {
			child.kill("SIGTERM");
			return exit;
		},
	};
}

const mark = (what: string) => `[ext:sample] mark ${what}`;

describe("the built server with a signed module", { timeout: 90_000 }, () => {
	it("activates it before listening: the first request already reaches it (C4)", async () => {
		const dataDir = await prepared({});
		const p = start(dataDir, await freePort());
		await p.until("listening");
		const hello = await fetch(`${p.url}/api/v1/ext/sample/hello`);
		expect(hello.status).toBe(200);
		expect(await hello.json()).toEqual({ id: "sample", version: "1.0.0" });
		const out = p.output();
		expect(out.indexOf(mark("start"))).toBeGreaterThan(-1);
		expect(out.indexOf(mark("start"))).toBeLessThan(out.indexOf("listening"));
		expect(await p.stop()).toBe(0);
		expect(p.output()).toContain(mark("dispose"));
		// No key, ever, on the way.
		expect(p.output()).not.toContain("OCICAT1.");
	});

	it("a module whose setup never ends: Ocicat listens within 15 s and a margin, without it (C6)", async () => {
		const dataDir = await prepared({ setupDelay: "hang" });
		const p = start(dataDir, await freePort());
		const seconds = await p.until("listening", 40_000);
		expect(seconds).toBeLessThan(25);
		expect(p.output()).toContain("did not finish setup within 15 s");
		expect((await fetch(`${p.url}/api/v1/health`)).status).toBe(200);
		expect((await fetch(`${p.url}/api/v1/ext/sample/hello`)).status).toBe(404);
		expect(await p.stop()).toBe(0);
	});

	it("a SIGTERM while the module activates: it ends in order, never listening (C4)", async () => {
		const dataDir = await prepared({ setupDelay: 2_000 });
		const p = start(dataDir, await freePort());
		await p.until(mark("setup"));
		p.child.kill("SIGTERM");
		expect(await p.exit).toBe(0);
		const out = p.output();
		expect(out).toContain("SIGTERM received");
		expect(out).toContain(mark("stop"));
		expect(out).toContain(mark("dispose"));
		expect(out).not.toContain("listening");
		// 0 only once the database closed: the 10 s deadline exits with 1.
	});

	it("a port in use: the message in Spanish, the module stopped and disposed, the database closed, exit 1 (C5)", async () => {
		const dataDir = await prepared({});
		const port = await freePort();
		const taken: Server = createServer();
		// On 127.0.0.1, where a localhost OCICAT_PUBLIC_URL listens.
		await new Promise<void>((r) => taken.listen(port, "127.0.0.1", r));
		try {
			const p = start(dataDir, port);
			const startedAt = Date.now();
			expect(await p.exit).toBe(1);
			// The orderly way, not the 10 s deadline (which also exits with 1).
			expect(Date.now() - startedAt).toBeLessThan(9_000);
			const out = p.output();
			expect(out).toContain(`Port ${port} is already in use`);
			expect(out).toContain(mark("start"));
			expect(out).toContain(mark("stop"));
			expect(out).toContain(mark("dispose"));
			expect(out).toContain("The server cannot listen, shutting down");
		} finally {
			await new Promise((r) => taken.close(r));
		}
	});
});
