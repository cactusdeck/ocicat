// The server `check:rss` measures. By default a local process (`apps/server/dist/main.js`):
// on Linux (CI) that is the measurement of the budget. On macOS its figure is only informative:
// the budget is for the Linux server we ship, and macOS's allocator keeps freed memory resident
// that Linux gives back. `--docker[=<image>]` runs the server in the project's Linux image
// instead (default `ocicat:check`; build it first with
// `docker build -t ocicat:check --build-arg OCICAT_VERSION=local .`), reads
// the resident size of its process from /proc/1/status and removes the container at the end.
// Nothing is pushed or published. `--postgres` runs that server on PostgreSQL (see check-rss.mjs:
// a database on OCICAT_TEST_PG_URL or a throwaway postgres:16 locally; with --docker, a
// postgres:16 next to the image on a Docker network of its own).
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const DEFAULT_IMAGE = "ocicat:check";

/**
 * The image's memory settings (Dockerfile `ENV`). glibc's allocator: two arenas instead of eight
 * per core, and blocks of 64 KB or more mapped on their own, so they go back to the system once
 * freed. V8: an old space of at most 512 MB, so the heap grows by ~1.4x its live data between
 * full collections instead of up to 4x on a host with lots of memory. A local run passes them
 * too, so CI on Linux measures what ships (macOS ignores the allocator's).
 */
export const MEMORY_ENV = {
	MALLOC_ARENA_MAX: "2",
	MALLOC_MMAP_THRESHOLD_: "65536",
	NODE_OPTIONS: "--max-old-space-size=512",
};

/**
 * What to measure, from the command line: `[]` → local, `--docker[=<image>]` → the image, and
 * `--postgres` with either → that server on PostgreSQL instead of SQLite.
 */
export function rssTarget(argv) {
	let where = { kind: "local" };
	let postgres = false;
	for (const arg of argv) {
		if (arg === "--docker") where = { kind: "docker", image: DEFAULT_IMAGE };
		else if (arg.startsWith("--docker=")) {
			const image = arg.slice("--docker=".length);
			if (!image) throw new Error("--docker= needs an image name.");
			where = { kind: "docker", image };
		} else if (arg === "--postgres") postgres = true;
		else
			throw new Error(
				`Unknown option ${arg} (only --docker[=<image>] and --postgres).`,
			);
	}
	return { ...where, postgres };
}

/** How a measured container goes: forced, and with its anonymous volume (`-v`). */
export const removeContainerArgs = (name) => ["rm", "-f", "-v", name];

/** `VmRSS` of a `/proc/<pid>/status` text, in kB. */
export function vmRssKb(status) {
	const m = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
	if (!m) throw new Error("No VmRSS line in the process status.");
	return Number(m[1]);
}

/**
 * Whether a peak over the limit fails the check. On Linux and in the image it does; a local
 * run on macOS only informs (`note` says why and how to measure the budget).
 */
export function budgetVerdict({ peakKb, limitKb, platform, kind }) {
	if (peakKb <= limitKb) return { fails: false, note: null };
	if (kind === "local" && platform === "darwin")
		return {
			fails: false,
			note: "Informative only: this is the macOS figure, whose allocator keeps freed memory resident. The 300 MB budget is for the Linux server we ship: CI measures it on Linux, and `pnpm check:rss --docker` measures it here in the project's image.",
		};
	return { fails: true, note: null };
}

const asyncRun = (command, args, env = {}) =>
	new Promise((resolve, reject) => {
		const child = spawn(command, args, {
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
				? resolve(out)
				: reject(new Error(`${command} ${args[0]} failed: ${err.trim()}`)),
		);
	});

/**
 * The server as a local process, with a forced collection on SIGUSR2 (scripts/rss-gc.cjs), on
 * SQLite or on the PostgreSQL database of `databaseUrl`.
 */
export function localServer({ root, port, databaseUrl = "" }) {
	const origin = `http://localhost:${port}`;
	const dataDir = mkdtempSync(join(tmpdir(), "ocicat-rss-"));
	let child;
	let exited = false;
	return {
		origin,
		label: `local process (${process.platform}${databaseUrl ? ", PostgreSQL" : ""})`,
		async start() {
			child = spawn(
				process.execPath,
				[
					"--expose-gc",
					"--require",
					join(root, "scripts/rss-gc.cjs"),
					join(root, "apps/server/dist/main.js"),
				],
				{
					stdio: ["ignore", "ignore", "inherit"],
					env: {
						...process.env,
						...MEMORY_ENV,
						PORT: String(port),
						OCICAT_PUBLIC_URL: origin,
						OCICAT_DATA_DIR: dataDir,
						// Explicit: a OCICAT_DATABASE_URL of the shell must not leak in.
						OCICAT_DATABASE_URL: databaseUrl,
						OCICAT_WEB_DIR: join(root, "apps/web/dist"),
					},
				},
			);
			child.on("exit", () => {
				exited = true;
			});
		},
		exited: () => exited,
		async rssKb() {
			const ps = spawnSync("ps", ["-o", "rss=", "-p", String(child.pid)], {
				encoding: "utf8",
			});
			const kb = Number.parseInt(ps.stdout.trim(), 10);
			if (!Number.isFinite(kb))
				throw new Error("Could not read the process memory.");
			return kb;
		},
		async gc() {
			process.kill(child.pid, "SIGUSR2");
		},
		async stop() {
			if (child && !exited) child.kill("SIGKILL");
			rmSync(dataDir, { recursive: true, force: true });
		},
	};
}

/**
 * `docker run` of the measured container. On PostgreSQL it joins `network` and gets
 * OCICAT_DATABASE_URL from the docker command's environment, never on the command line.
 */
export function dockerRunArgs({ name, port, image, root, network }) {
	return [
		"run",
		"-d",
		"--rm",
		"--name",
		name,
		"-p",
		`127.0.0.1:${port}:3000`,
		"-e",
		`OCICAT_PUBLIC_URL=http://localhost:${port}`,
		...(network ? ["--network", network, "-e", "OCICAT_DATABASE_URL"] : []),
		"-v",
		`${join(root, "scripts/rss-gc.cjs")}:/check/rss-gc.cjs:ro`,
		image,
		"node",
		"--expose-gc",
		"--require",
		"/check/rss-gc.cjs",
		"dist/main.js",
	];
}

/**
 * The server in a container of `image` (Linux), published on 127.0.0.1:`port`, with the same
 * collection hook mounted read-only. Its data lives in the container's anonymous /data volume:
 * `stop()` removes the container together with that volume (`docker rm -f -v`; a forced removal
 * without `-v` leaves the volume behind even with `--rm`).
 */
export function dockerServer({ root, port, image, network, databaseUrl }) {
	const origin = `http://localhost:${port}`;
	const name = `ocicat-rss-${process.pid}-${port}`;
	let started = false;
	return {
		origin,
		label: `${image} (Linux container${network ? ", PostgreSQL" : ""})`,
		async start() {
			await asyncRun(
				"docker",
				dockerRunArgs({ name, port, image, root, network }),
				network ? { OCICAT_DATABASE_URL: databaseUrl } : {},
			);
			started = true;
		},
		exited() {
			if (!started) return false;
			const r = spawnSync(
				"docker",
				["inspect", "-f", "{{.State.Running}}", name],
				{ encoding: "utf8" },
			);
			return r.status !== 0 || r.stdout.trim() !== "true";
		},
		async rssKb() {
			// Node is the container's process 1 (the image's CMD).
			return vmRssKb(
				await asyncRun("docker", ["exec", name, "cat", "/proc/1/status"]),
			);
		},
		async gc() {
			await asyncRun("docker", ["kill", "-s", "USR2", name]);
		},
		async stop() {
			// Also after a start that failed half-way: removing a missing container is harmless.
			spawnSync("docker", removeContainerArgs(name), { stdio: "ignore" });
		},
	};
}
