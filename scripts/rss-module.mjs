// Resident memory of Ocicat in the project's Linux image with the signed sample module of the
// e2e installed and then replaced three times (C12 of E3 plan 03: every distinct version stays
// in memory until a restart). A measurement for developers, not a budget: `check:rss` measures
// Community, without a module.
//   node scripts/rss-module.mjs [--postgres]
// Needs `docker build -t ocicat:check --build-arg OCICAT_VERSION=local .`.
// The image runs the e2e entry (e2e/.build/mainE2e.js,
// mounted read-only, never copied into an image) with the public keys of a run of
// e2e/license.mjs, whose pairs live only in this process's memory. It sets Ocicat up, pastes the
// license key, uploads 1.0.0 and replaces it with 1.0.1–1.0.3 (each one writes a note through
// its route), and prints VmRSS of the server after a forced collection each time. The
// container, its volume, the PostgreSQL (with --postgres, on a Docker network of its own) and
// the signed files are removed at the end, also on Ctrl-C.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
	E2E_ENTRY,
	LICENSE_FILE,
	moduleFileName,
	prepareLicenseRun,
} from "../e2e/license.mjs";
import { removeContainerArgs, vmRssKb } from "./rss-server.mjs";
import { startPostgres } from "./test-postgres.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const postgres = process.argv.includes("--postgres");
const VERSIONS = ["1.0.0", "1.0.1", "1.0.2", "1.0.3"];
const name = `ocicat-rssmod-${process.pid}`;
const network = `ocicat-rssmod-net-${process.pid}`;
let run;
let pg;
let networkMade = false;

const exec = (cmd, args, env = {}) =>
	new Promise((resolve, reject) => {
		const child = spawn(cmd, args, {
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, ...env },
		});
		let out = "";
		let err = "";
		child.stdout.on("data", (d) => {
			out += d;
		});
		child.stderr.on("data", (d) => {
			err += d;
		});
		child.on("close", (code) =>
			code === 0
				? resolve(out)
				: reject(new Error(`${cmd} ${args[0]}: ${err.trim()}`)),
		);
	});

async function cleanup() {
	spawnSync("docker", removeContainerArgs(name), { stdio: "ignore" });
	pg?.stop();
	pg = undefined;
	if (networkMade)
		spawnSync("docker", ["network", "rm", network], { stdio: "ignore" });
	networkMade = false;
	run?.cleanup();
	run = undefined;
}
for (const s of ["SIGINT", "SIGTERM"])
	process.once(s, async () => {
		await cleanup();
		process.exit(130);
	});

function freePort() {
	return new Promise((resolve) => {
		const srv = createServer();
		srv.listen(0, "127.0.0.1", () => {
			const { port } = srv.address();
			srv.close(() => resolve(port));
		});
	});
}

const rss = async () =>
	vmRssKb(await exec("docker", ["exec", name, "cat", "/proc/1/status"]));
async function settle() {
	let last = await rss();
	for (let i = 0; i < 20; i++) {
		await exec("docker", ["kill", "-s", "USR2", name]);
		await sleep(500);
		const now = await rss();
		if (Math.abs(now - last) <= 5 * 1024) return now;
		last = now;
	}
	return last;
}
const mb = (kb) => `${(kb / 1024).toFixed(1)} MB`;

try {
	run = await prepareLicenseRun({ versions: VERSIONS });
	const dir = run.env.OCICAT_E2E_LICENSE_DIR;
	const port = await freePort();
	const origin = `http://localhost:${port}`;
	let dbEnv = {};
	if (postgres) {
		spawnSync("docker", ["network", "create", network], { stdio: "ignore" });
		networkMade = true;
		pg = await startPostgres({ label: "rssmod", network });
		dbEnv = { OCICAT_DATABASE_URL: pg.url };
	}
	await exec(
		"docker",
		[
			"run",
			"-d",
			"--name",
			name,
			"-p",
			`127.0.0.1:${port}:3000`,
			"-e",
			`OCICAT_PUBLIC_URL=${origin}`,
			"-e",
			"OCICAT_E2E_TRUSTED_KEYS",
			...(postgres ? ["--network", network, "-e", "OCICAT_DATABASE_URL"] : []),
			"-v",
			`${E2E_ENTRY}:/app/e2e/mainE2e.js:ro`,
			"-v",
			`${join(repo, "scripts/rss-gc.cjs")}:/check/rss-gc.cjs:ro`,
			"ocicat:check",
			"node",
			"--expose-gc",
			"--require",
			"/check/rss-gc.cjs",
			"/app/e2e/mainE2e.js",
		],
		{ OCICAT_E2E_TRUSTED_KEYS: run.env.OCICAT_E2E_TRUSTED_KEYS, ...dbEnv },
	);
	let ok = false;
	for (let i = 0; i < 150; i++) {
		try {
			if ((await fetch(`${origin}/api/v1/health`)).ok) {
				ok = true;
				break;
			}
		} catch {}
		await sleep(200);
	}
	if (!ok) throw new Error("no health in 30 s");
	const setup = await fetch(`${origin}/api/v1/setup`, {
		method: "POST",
		headers: { "content-type": "application/json", origin },
		body: JSON.stringify({
			instanceName: "RSS module",
			workspaceName: "RSS",
			name: "Check",
			email: "check@example.com",
			password: "correct horse battery",
		}),
	});
	if (!setup.ok) throw new Error(`setup ${setup.status}`);
	const cookie = setup.headers
		.getSetCookie()
		.map((c) => c.split(";")[0])
		.join("; ");
	const headers = { origin, cookie };
	const base = await settle();
	console.log(
		`${postgres ? "PostgreSQL" : "SQLite"} · ocicat:check · e2e entry`,
	);
	console.log(`without a module (after setup, forced GC): ${mb(base)}`);
	const key = await fetch(`${origin}/api/v1/admin/license/key`, {
		method: "PUT",
		headers: { ...headers, "content-type": "application/json" },
		body: JSON.stringify({
			key: readFileSync(join(dir, LICENSE_FILE), "utf8"),
		}),
	});
	if (!key.ok) throw new Error(`key ${key.status}`);
	let peak = base;
	for (const [i, version] of VERSIONS.entries()) {
		const sent = await fetch(`${origin}/api/v1/admin/license/module`, {
			method: "POST",
			headers: { ...headers, "content-type": "application/octet-stream" },
			body: readFileSync(join(dir, moduleFileName(version))),
		});
		const status = await sent.json();
		if (status.module?.state !== "active" || status.module.version !== version)
			throw new Error(
				`upload of ${version}: ${sent.status} ${status.module?.state}`,
			);
		const note = await fetch(`${origin}/api/v1/ext/sample/notes`, {
			method: "POST",
			headers: { ...headers, "content-type": "application/json" },
			body: JSON.stringify({ body: `note ${version}` }),
		});
		if (note.status !== 201) throw new Error(`note ${note.status}`);
		const now = await settle();
		peak = Math.max(peak, now);
		console.log(
			`${i === 0 ? "installed" : `replacement ${i}`} (${version}): ${mb(now)} (+${mb(now - base)})`,
		);
	}
	console.log(`after 3 replacements: ${mb(peak)} at most (limit 300.0 MB)`);
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
} finally {
	await cleanup();
}
