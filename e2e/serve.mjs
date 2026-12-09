// Starts one isolated Ocicat for an e2e project: fresh temp data dir, removed on exit.
//   node e2e/serve.mjs <port> [--postgres] [--entry <file>]
// The production server (`dist/main.js` through scripts/start.mjs) by default; `--entry` runs
// another built entry instead (the license spec's e2e/.build/mainE2e.js, which e2e/run.mjs
// compiles), and only that one gets the run's test keys (OCICAT_E2E_TRUSTED_KEYS).
// SQLite by default. With --postgres its data lives in a new database `ocicat_e2e_<port>` on the
// server of OCICAT_TEST_PG_URL (e2e/run.mjs provides it), plus an empty `ocicat_e2e_<port>_own`
// for a spec that starts a server of its own (`ownServer`); both are dropped on exit. The
// database is always explicit: a OCICAT_DATABASE_URL of the shell never reaches these servers.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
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
const entryAt = process.argv.indexOf("--entry");
const entry = entryAt < 0 ? null : process.argv[entryAt + 1];
if (entryAt >= 0 && !entry) {
	console.error("serve.mjs --entry needs a file.");
	process.exit(2);
}
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
if (entry && !existsSync(join(root, entry))) {
	console.error(
		`serve.mjs: ${entry} does not exist (e2e/run.mjs compiles it: run pnpm e2e).`,
	);
	process.exit(2);
}
const dataDir = join(tmpdir(), `ocicat-e2e-${port}`);
rmSync(dataDir, { recursive: true, force: true });
mkdirSync(dataDir, { recursive: true });

/** The databases of a server on `port` (see `ownDatabase` in playwright.config.ts). */
const databases = [`ocicat_e2e_${port}`, `ocicat_e2e_${port}_own`];
const serverUrl = urlFromEnv();
let databaseUrl = "";
if (onPostgres) {
	if (!serverUrl) {
		console.error(
			"serve.mjs --postgres needs OCICAT_TEST_PG_URL (pnpm e2e provides it).",
		);
		process.exit(2);
	}
	databaseUrl = await createDatabase(serverUrl, databases[0]);
	await createDatabase(serverUrl, databases[1]);
}

// The run's test keys reach the e2e entry only, never the production one.
const { OCICAT_E2E_TRUSTED_KEYS: keys, ...inherited } = process.env;
const child = spawn(
	process.execPath,
	entry ? [join(root, entry)] : [join(root, "scripts/start.mjs"), "--no-build"],
	{
		stdio: "inherit",
		env: {
			...inherited,
			...(entry
				? {
						...(keys ? { OCICAT_E2E_TRUSTED_KEYS: keys } : {}),
						// What scripts/start.mjs gives the production server.
						OCICAT_WEB_DIR:
							process.env.OCICAT_WEB_DIR ?? join(root, "apps/web/dist"),
					}
				: {}),
			PORT: port,
			OCICAT_PUBLIC_URL: `http://localhost:${port}`,
			OCICAT_DATA_DIR: dataDir,
			OCICAT_DATABASE_URL: databaseUrl,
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
