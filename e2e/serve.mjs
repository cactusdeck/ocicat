// Starts one isolated Pulso for an e2e project: fresh temp data dir, removed on exit.
//   node e2e/serve.mjs <port> [--postgres]
// SQLite by default. With --postgres its data lives in a new database `pulso_e2e_<port>` on the
// server of PULSO_TEST_PG_URL (e2e/run.mjs provides it), plus an empty `pulso_e2e_<port>_own`
// for a spec that starts a server of its own (`ownServer`); both are dropped on exit. The
// database is always explicit: a PULSO_DATABASE_URL of the shell never reaches these servers.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	createDatabase,
	dropDatabase,
	urlFromEnv,
} from "../scripts/test-postgres.mjs";

const port = process.argv[2];
const onPostgres = process.argv.includes("--postgres");
const dataDir = join(tmpdir(), `pulso-e2e-${port}`);
rmSync(dataDir, { recursive: true, force: true });
mkdirSync(dataDir, { recursive: true });

/** The databases of a server on `port` (see `ownDatabase` in playwright.config.ts). */
const databases = [`pulso_e2e_${port}`, `pulso_e2e_${port}_own`];
const serverUrl = urlFromEnv();
let databaseUrl = "";
if (onPostgres) {
	if (!serverUrl) {
		console.error(
			"serve.mjs --postgres needs PULSO_TEST_PG_URL (pnpm e2e provides it).",
		);
		process.exit(2);
	}
	databaseUrl = await createDatabase(serverUrl, databases[0]);
	await createDatabase(serverUrl, databases[1]);
}

const child = spawn(
	process.execPath,
	[
		join(dirname(fileURLToPath(import.meta.url)), "../scripts/start.mjs"),
		"--no-build",
	],
	{
		stdio: "inherit",
		env: {
			...process.env,
			PORT: port,
			PULSO_PUBLIC_URL: `http://localhost:${port}`,
			PULSO_DATA_DIR: dataDir,
			PULSO_DATABASE_URL: databaseUrl,
		},
	},
);

async function cleanup() {
	rmSync(dataDir, { recursive: true, force: true });
	if (onPostgres && serverUrl)
		for (const name of databases)
			await dropDatabase(serverUrl, name).catch(() => {});
}
for (const signal of ["SIGINT", "SIGTERM"]) {
	process.on(signal, () => child.kill(signal));
}
child.on("exit", async (code) => {
	await cleanup();
	process.exit(code ?? 0);
});
