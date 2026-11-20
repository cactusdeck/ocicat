// `pnpm e2e` and `pnpm check:perf`: Playwright with the PostgreSQL its servers need.
//   node e2e/run.mjs <config> [playwright test options…]
// e2e (playwright.config.ts): PULSO_E2E_DB=sqlite|postgres|all picks the server chains; unset,
// `all` when PostgreSQL can be had (PULSO_TEST_PG_URL or Docker), else `sqlite` with a note.
// Budgets (playwright.perf.config.ts): PULSO_PERF_DB=postgres measures on PostgreSQL.
// Without PULSO_TEST_PG_URL a throwaway postgres:16 is started in Docker for the run and
// removed at the end, also on Ctrl-C. Each Pulso server makes its own database on it
// (e2e/serve.mjs).
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	e2eDatabases,
	hasDocker,
	postgresSource,
	urlFromEnv,
} from "../scripts/test-postgres.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [config, ...rest] = process.argv.slice(2);
if (!config) {
	console.error("Usage: node e2e/run.mjs <playwright config> [options…]");
	process.exit(2);
}

const env = { ...process.env };
let needsPostgres;
if (basename(config).includes(".perf.")) {
	const asked = env.PULSO_PERF_DB?.trim() || "sqlite";
	if (asked !== "sqlite" && asked !== "postgres") {
		console.error(`PULSO_PERF_DB=${asked}: use sqlite or postgres.`);
		process.exit(2);
	}
	env.PULSO_PERF_DB = asked;
	needsPostgres = asked === "postgres";
} else {
	let picked;
	try {
		picked = e2eDatabases({
			asked: env.PULSO_E2E_DB?.trim(),
			url: urlFromEnv() !== null,
			docker: urlFromEnv() === null && hasDocker(),
		});
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exit(2);
	}
	if (picked.note) console.log(picked.note);
	env.PULSO_E2E_DB = picked.db;
	needsPostgres = picked.db !== "sqlite";
}

let source = null;
const stop = () => {
	source?.stop();
	source = null;
};
if (needsPostgres) {
	try {
		source = await postgresSource({ label: "e2e" });
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	}
	if (!source) {
		console.error(
			"PostgreSQL is needed: set PULSO_TEST_PG_URL to a superuser URL, or start Docker.",
		);
		process.exit(2);
	}
	env.PULSO_TEST_PG_URL = source.url;
	console.log(`PostgreSQL for this run: ${source.from}.`);
}

const cli = createRequire(join(root, "package.json")).resolve(
	"@playwright/test/cli",
);
const child = spawn(process.execPath, [cli, "test", "-c", config, ...rest], {
	stdio: "inherit",
	env,
	cwd: root,
});
for (const [signal, code] of [
	["SIGINT", 130],
	["SIGTERM", 143],
])
	process.once(signal, () => {
		child.kill(signal);
		child.once("exit", () => {
			stop();
			process.exit(code);
		});
	});
child.on("exit", (code, signal) => {
	stop();
	process.exit(code ?? (signal ? 1 : 0));
});
