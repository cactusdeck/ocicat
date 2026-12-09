// `pnpm e2e` and `pnpm check:perf`: Playwright with the PostgreSQL its servers need.
//   node e2e/run.mjs <config> [playwright test options…]
// e2e (playwright.config.ts): OCICAT_E2E_DB=sqlite|postgres|all picks the server chains; unset,
// `all` when PostgreSQL can be had (OCICAT_TEST_PG_URL or Docker), else `sqlite` with a note.
// Budgets (playwright.perf.config.ts): OCICAT_PERF_DB=postgres measures on PostgreSQL.
// Without OCICAT_TEST_PG_URL a throwaway postgres:16 is started in Docker for the run and
// removed at the end, also on Ctrl-C. Each Ocicat server makes its own database on it
// (e2e/serve.mjs).
// For the e2e (not the budgets) it also compiles the e2e server entry and signs the sample
// module and a license key with pairs made in memory for this run (e2e/license.mjs); the signed
// files live in a temporary folder removed at the end, also on Ctrl-C.
// OCICAT_E2E_IMAGE=<image> (the release gate, e2e/image.mjs): the e2e's servers are containers of
// that image (it must be here and built from these sources), but the license spec's; they and
// their volumes go at the end, also on Ctrl-C.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	e2eDatabases,
	hasDocker,
	postgresSource,
	urlFromEnv,
} from "../scripts/test-postgres.mjs";
import {
	checkImage,
	checkPublished,
	checkReference,
	IMAGE_EXCLUDED_SPECS,
	imageOf,
	networkFor,
	onDockerDesktop,
	removeRun,
} from "./image.mjs";
import { prepareLicenseRun } from "./license.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [config, ...rest] = process.argv.slice(2);
if (!config) {
	console.error("Usage: node e2e/run.mjs <playwright config> [options…]");
	process.exit(2);
}

const env = { ...process.env };
let source = null;
let license = null;
let child = null;
/** The id the image mode's containers and volumes are labelled with (e2e/image.mjs). */
let imageRun = null;
const stop = () => {
	if (imageRun) removeRun(imageRun);
	imageRun = null;
	source?.stop();
	source = null;
	license?.cleanup();
	license = null;
};
// A crash or an early exit leaves no signed file behind either.
process.once("exit", stop);
// The first Ctrl-C (or SIGTERM) removes the signed files at once and lets Playwright wind its
// servers down; another one while it does removes the rest and leaves at once.
let signalled = false;
for (const [signal, code] of [
	["SIGINT", 130],
	["SIGTERM", 143],
])
	process.on(signal, () => {
		license?.cleanup();
		license = null;
		if (signalled || !child) {
			stop();
			process.exit(code);
		}
		signalled = true;
		child.kill(signal);
		child.once("exit", () => {
			stop();
			process.exit(code);
		});
	});

let needsPostgres;
const perf = basename(config).includes(".perf.");
if (perf) {
	const asked = env.OCICAT_PERF_DB?.trim() || "sqlite";
	if (asked !== "sqlite" && asked !== "postgres") {
		console.error(`OCICAT_PERF_DB=${asked}: use sqlite or postgres.`);
		process.exit(2);
	}
	env.OCICAT_PERF_DB = asked;
	needsPostgres = asked === "postgres";
} else {
	let picked;
	try {
		picked = e2eDatabases({
			asked: env.OCICAT_E2E_DB?.trim(),
			url: urlFromEnv() !== null,
			docker: urlFromEnv() === null && hasDocker(),
		});
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exit(2);
	}
	if (picked.note) console.log(picked.note);
	env.OCICAT_E2E_DB = picked.db;
	needsPostgres = picked.db !== "sqlite";
}

const image = imageOf(env);
if (image) {
	if (perf) {
		console.error(
			"OCICAT_E2E_IMAGE is for the e2e: the budgets measure the server built here.",
		);
		process.exit(2);
	}
	if (!hasDocker()) {
		console.error(`OCICAT_E2E_IMAGE=${image} needs Docker.`);
		process.exit(2);
	}
	let checked;
	let network;
	try {
		const local = env.OCICAT_E2E_IMAGE_LOCAL === "1";
		checkReference(image, { local });
		checked = checkImage(image, root);
		checkPublished(image, checked.digests, { local });
		network = networkFor({
			desktop: onDockerDesktop(),
			asked: env.OCICAT_E2E_IMAGE_NETWORK,
		});
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exit(2);
	}
	imageRun = `${process.pid}-${randomBytes(3).toString("hex")}`;
	Object.assign(env, {
		// Every container of the run starts from the Id found here, whatever the name points at later.
		OCICAT_E2E_IMAGE: checked.id,
		OCICAT_E2E_RUN: imageRun,
		OCICAT_E2E_NETWORK: network.mode,
		OCICAT_E2E_SERVER_HOST: network.serverHost,
	});
	console.log(
		`On the image ${image}: Id ${checked.id}, registry digests ${checked.digests.length > 0 ? checked.digests.join(", ") : "none (a local build)"}, built from ${checked.revision.slice(0, 12)}, ${network.mode} network. Every spec but ${IMAGE_EXCLUDED_SPECS.join(", ")}, which runs on the e2e entry built here.`,
	);
}

if (needsPostgres) {
	try {
		source = await postgresSource({ label: "e2e" });
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	}
	if (!source) {
		console.error(
			"PostgreSQL is needed: set OCICAT_TEST_PG_URL to a superuser URL, or start Docker.",
		);
		process.exit(2);
	}
	env.OCICAT_TEST_PG_URL = source.url;
	console.log(`PostgreSQL for this run: ${source.from}.`);
}

if (!perf) {
	try {
		license = await prepareLicenseRun();
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	}
	Object.assign(env, license.env);
}

const cli = createRequire(join(root, "package.json")).resolve(
	"@playwright/test/cli",
);
child = spawn(process.execPath, [cli, "test", "-c", config, ...rest], {
	stdio: "inherit",
	env,
	cwd: root,
});
child.on("exit", (code, signal) => {
	stop();
	process.exit(code ?? (signal ? 1 : 0));
});
