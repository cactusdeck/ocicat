// Fails when the idle server uses more than 300 MB of resident memory.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const LIMIT_KB = 300 * 1024;
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function freePort() {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			server.close(() => resolve(port));
		});
	});
}

const dataDir = mkdtempSync(join(tmpdir(), "pulso-rss-"));
let child;
let exited = false;

async function run() {
	const port = await freePort();
	const origin = `http://localhost:${port}`;
	child = spawn(process.execPath, [join(root, "apps/server/dist/main.js")], {
		stdio: ["ignore", "ignore", "inherit"],
		env: {
			...process.env,
			PORT: String(port),
			PULSO_PUBLIC_URL: origin,
			PULSO_DATA_DIR: dataDir,
			PULSO_WEB_DIR: join(root, "apps/web/dist"),
		},
	});
	child.on("exit", () => {
		exited = true;
	});

	let ready = false;
	for (let i = 0; i < 100 && !exited; i++) {
		try {
			if ((await fetch(`${origin}/api/v1/health`)).ok) {
				ready = true;
				break;
			}
		} catch {}
		await sleep(200);
	}
	if (!ready)
		throw new Error("The server did not answer /api/v1/health in 20 s.");

	const setup = await fetch(`${origin}/api/v1/setup`, {
		method: "POST",
		headers: { "content-type": "application/json", origin },
		body: JSON.stringify({
			instanceName: "RSS check",
			workspaceName: "RSS",
			name: "Check",
			email: "check@example.com",
			password: "correct horse battery",
		}),
	});
	if (!setup.ok) throw new Error(`Setup failed with status ${setup.status}.`);
	const cookie = (setup.headers.getSetCookie?.() ?? [])
		.map((c) => c.split(";")[0])
		.join("; ");

	for (let i = 0; i < 50; i++) {
		const res = await fetch(
			`${origin}/api/v1/${i % 2 ? "workspaces" : "auth/me"}`,
			{
				headers: { cookie },
			},
		);
		await res.arrayBuffer();
		if (!res.ok) throw new Error(`Request ${i + 1} failed with ${res.status}.`);
	}

	await sleep(5000);
	const ps = spawnSync("ps", ["-o", "rss=", "-p", String(child.pid)], {
		encoding: "utf8",
	});
	const rssKb = Number.parseInt(ps.stdout.trim(), 10);
	if (!Number.isFinite(rssKb))
		throw new Error("Could not read the process memory.");
	const mb = (kb) => `${(kb / 1024).toFixed(1)} MB`;
	console.log(
		`Resident memory after 50 requests: ${mb(rssKb)} (limit ${mb(LIMIT_KB)})`,
	);
	if (rssKb > LIMIT_KB) {
		console.error("The server is over the memory budget.");
		process.exitCode = 1;
	}
}

try {
	await run();
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
} finally {
	if (child && !exited) child.kill("SIGKILL");
	rmSync(dataDir, { recursive: true, force: true });
}
