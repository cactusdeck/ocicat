// One PostgreSQL for the checks that need a real one (`pnpm e2e`, `pnpm check:perf` with
// OCICAT_PERF_DB=postgres, `pnpm check:rss --postgres`): the superuser URL in OCICAT_TEST_PG_URL
// (CI's postgres service), or else, with Docker, a throwaway `postgres:16` started here and
// removed at the end (`docker rm -f -v`). The Debian image on purpose: it sorts text by the
// language (not by bytes, like Alpine's musl does), so a text column that escaped COLLATE "C"
// shows. Each consumer makes its own database on it (`CREATE DATABASE`) and drops it.
// The password is random, goes to Docker through the environment (never the command line) and
// is never printed; nothing is pushed or published.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

export const PG_IMAGE = "postgres:16";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** `docker run` for a throwaway PostgreSQL: published on the loopback, or only on `network`. */
export function postgresRunArgs({ name, network }) {
	return [
		"run",
		"-d",
		"--name",
		name,
		// The value comes from the environment of the docker command.
		"-e",
		"POSTGRES_PASSWORD",
		...(network ? ["--network", network] : ["-p", "127.0.0.1::5432"]),
		// Data in memory: nothing to remove later but the container.
		"--tmpfs",
		"/var/lib/postgresql/data",
		PG_IMAGE,
		// Room for the parallel test files of `test:postgres`.
		"-c",
		"max_connections=300",
	];
}

/** How a throwaway container goes: forced, and with its anonymous volumes. */
export const removeArgs = (name) => ["rm", "-f", "-v", name];

/** `serverUrl` pointing at database `name` (same user, password, host and options). */
export function databaseUrl(serverUrl, name) {
	if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name))
		throw new Error(`Not a database name for the checks: «${name}».`);
	const url = new URL(serverUrl);
	url.pathname = `/${name}`;
	return url.toString();
}

/**
 * Which databases `pnpm e2e` runs on, from OCICAT_E2E_DB (`sqlite`, `postgres` or `all`).
 * Unset: `all` when PostgreSQL can be had (OCICAT_TEST_PG_URL or Docker), else `sqlite` with a
 * note. Asked for explicitly, PostgreSQL that cannot be had is an error.
 */
export function e2eDatabases({ asked, url, docker }) {
	const can = url || docker;
	if (asked === undefined || asked === "") {
		if (can) return { db: "all", note: null };
		return {
			db: "sqlite",
			note: "The PostgreSQL chain (light-es-pg) is skipped: Docker is not available and OCICAT_TEST_PG_URL is not set. Start Docker, or set OCICAT_TEST_PG_URL to a superuser URL of a PostgreSQL for tests.",
		};
	}
	if (!["sqlite", "postgres", "all"].includes(asked))
		throw new Error(
			`OCICAT_E2E_DB=${asked}: use sqlite|postgres|all (unset: all when PostgreSQL can be had).`,
		);
	if (asked !== "sqlite" && !can)
		throw new Error(
			`OCICAT_E2E_DB=${asked} needs PostgreSQL: set OCICAT_TEST_PG_URL to a superuser URL, or start Docker.`,
		);
	return { db: asked, note: null };
}

/** Whether the Docker daemon answers. */
export function hasDocker() {
	const r = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], {
		stdio: "ignore",
	});
	return r.status === 0;
}

/** The URL in OCICAT_TEST_PG_URL, or null. */
export const urlFromEnv = () => process.env.OCICAT_TEST_PG_URL?.trim() || null;

// postgres-js, as the server has it (the repository root does not depend on it).
let postgresJs;
async function loadPostgres() {
	if (!postgresJs) {
		const serverRequire = createRequire(join(root, "apps/server/package.json"));
		postgresJs = (
			await import(pathToFileURL(serverRequire.resolve("postgres")).href)
		).default;
	}
	return postgresJs;
}

/** Runs `statements` one by one on a single connection to `url`. */
export async function onServer(url, ...statements) {
	const postgres = await loadPostgres();
	const sql = postgres(url, {
		max: 1,
		onnotice: () => {},
		connect_timeout: 10,
	});
	try {
		for (const statement of statements) await sql.unsafe(statement);
	} finally {
		await sql.end({ timeout: 5 });
	}
}

/** A new, empty database `name` on the server of `serverUrl` (an old one goes first). */
export async function createDatabase(serverUrl, name) {
	databaseUrl(serverUrl, name);
	await onServer(
		serverUrl,
		`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`,
		`CREATE DATABASE "${name}"`,
	);
	return databaseUrl(serverUrl, name);
}

/** Drops database `name` (with whoever is still connected). */
export async function dropDatabase(serverUrl, name) {
	databaseUrl(serverUrl, name);
	await onServer(serverUrl, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
}

/** Runs docker quietly; a failure says the subcommand and docker's own words, never the args. */
function docker(args, env) {
	return new Promise((resolve, reject) => {
		const child = spawn("docker", args, {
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
		child.on("error", reject);
		child.on("close", (code) =>
			code === 0
				? resolve(out.trim())
				: reject(new Error(`docker ${args[0]} failed: ${err.trim()}`)),
		);
	});
}

/** Removes container `name` and its volumes. Synchronous: exit and signal handlers use it. */
export function removeContainer(name) {
	spawnSync("docker", removeArgs(name), { stdio: "ignore" });
}

/**
 * A throwaway `postgres:16`, ready for connections. On the loopback (`url` is its superuser
 * URL from here), or only on Docker network `network` (`url` is then the URL from that
 * network, with the container's name as host). `stop()` removes it with its volumes.
 */
export async function startPostgres({ label = "check", network } = {}) {
	const name = `ocicat-pg-${label}-${process.pid}-${randomBytes(3).toString("hex")}`;
	const password = randomBytes(18).toString("hex");
	const stop = () => removeContainer(name);
	try {
		await docker(postgresRunArgs({ name, network }), {
			POSTGRES_PASSWORD: password,
		});
		// The image restarts the server once after its first set-up: ready means ready over TCP.
		let ready = false;
		for (let i = 0; i < 240 && !ready; i++) {
			ready = await docker([
				"exec",
				name,
				"pg_isready",
				"-q",
				"-h",
				"127.0.0.1",
				"-U",
				"postgres",
			]).then(
				() => true,
				() => false,
			);
			if (!ready) await sleep(250);
		}
		if (!ready) throw new Error(`PostgreSQL (${name}) was not ready in 60 s.`);
		let host = name;
		let port = "5432";
		if (!network) {
			const published = await docker(["port", name, "5432/tcp"]);
			port = /:(\d+)\s*$/m.exec(published.split("\n")[0] ?? "")?.[1];
			if (!port) throw new Error(`No published port for ${name}.`);
			host = "127.0.0.1";
		}
		const url = `postgres://postgres:${password}@${host}:${port}/postgres`;
		if (!network) await waitForConnections(url);
		return { name, url, stop };
	} catch (error) {
		stop();
		throw error;
	}
}

/** pg_isready inside the container can answer before the published port takes connections. */
async function waitForConnections(url) {
	let last;
	for (let i = 0; i < 40; i++) {
		try {
			await onServer(url, "SELECT 1");
			return;
		} catch (error) {
			last = error;
			await sleep(250);
		}
	}
	throw new Error(
		`PostgreSQL did not take connections: ${last instanceof Error ? last.message : last}`,
	);
}

/**
 * The PostgreSQL to use: OCICAT_TEST_PG_URL, or a throwaway container when Docker is there,
 * or null. `stop()` removes what this started (nothing for OCICAT_TEST_PG_URL).
 */
export async function postgresSource({ label } = {}) {
	const url = urlFromEnv();
	if (url) return { url, from: "OCICAT_TEST_PG_URL", stop: () => {} };
	if (!hasDocker()) return null;
	const started = await startPostgres({ label });
	return {
		url: started.url,
		from: `${PG_IMAGE} in Docker`,
		stop: started.stop,
	};
}
