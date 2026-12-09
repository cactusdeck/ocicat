// `pnpm check:docker [--postgres] [--all-platforms]`: builds the image as `ocicat:check` and checks it the way
// people will run it. (1) size; (2) one container with a temporary volume: healthy in time, CSP,
// ocicat.json, MCP asks for a token, setup and a task through the API, a restart keeps it, `ocicat
// backup` and a restore with the container stopped, uid 10001, memory, a clean and quick stop, and a
// half-done restore that stops the start loudly; (3) a data folder owned by root;
// (4) deploy/docker-compose.yml behind Caddy (https, HSTS, wss, MCP and its event stream, webhooks
// to the compose network and to itself, backup and restore with compose); (S3) Ocicat against a
// local MinIO; (5) with --all-platforms, an amd64 build without loading it; (6) with --postgres,
// deploy/docker-compose.postgres.yml (Ocicat on PostgreSQL 16: health, data through a restart,
// `ocicat backup` pointing at pg_dump, `--files-only`, and pg_dump in the db container).
// Everything it starts is removed.
// Ports 80/443 are never bound here (18080/18443). The image tag `ocicat:check` stays.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

export const IMAGE = "ocicat:check";
export const IMAGE_LIMIT_BYTES = 350 * 1000 * 1000;
/**
 * Development packages that reach the server's production graph through an optional peer
 * (drizzle-orm resolves core's PGlite): the Dockerfile removes them and the image must not
 * have them.
 */
export const DEV_ONLY_PACKAGES = ["@electric-sql/pglite"];
export const RSS_LIMIT_BYTES = 300 * 1024 * 1024;
export const HEALTHY_WITHIN_MS = 30_000;
export const STOP_WITHIN_MS = 10_000;
export const EVENT_WITHIN_MS = 2_000;
/**
 * MinIO built by Chainguard, pinned by digest (minio/minio is no longer published). Its
 * entrypoint is `minio` and it runs as a non-root user. `OCICAT_CHECK_MINIO_IMAGE` overrides it.
 */
export const MINIO_IMAGE =
	process.env.OCICAT_CHECK_MINIO_IMAGE ??
	"cgr.dev/chainguard/minio@sha256:9158c67aa441627c366442e84656f689e16bec4809851ec64318561a365b69e4";
const PREFIX = "ocicat-check";
const DOMAIN = "localhost:18443";
const PASSWORD = "correct horse battery";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// The server's dependencies, not the repository root's.
const serverRequire = createRequire(join(root, "apps/server/package.json"));

// ---------------------------------------------------------------- pure helpers (tested)

const UNITS = {
	B: 1,
	kB: 1e3,
	KB: 1e3,
	MB: 1e6,
	GB: 1e9,
	KiB: 1024,
	MiB: 1024 ** 2,
	GiB: 1024 ** 3,
};

/** `45.2MiB`, `2kB`, `0B` → bytes. */
export function parseSize(text) {
	const m = /^\s*(\d+(?:\.\d+)?)\s*([kKMG]i?B|B)\s*$/.exec(text);
	const unit = m && UNITS[m[2]];
	if (!m || unit === undefined) throw new Error(`Not a size: «${text}».`);
	return Math.round(Number(m[1]) * unit);
}

/** The used part of `docker stats --format {{.MemUsage}}` (`45.2MiB / 7.6GiB`), in bytes. */
export function parseMemUsage(text) {
	return parseSize(text.split("/")[0] ?? "");
}

/** Uncompressed image size: the layers of `docker history --human=false --format {{.Size}}`. */
export function imageBytes(history) {
	let total = 0;
	for (const line of history.split("\n").map((l) => l.trim())) {
		if (line === "") continue;
		if (!/^\d+$/.test(line)) throw new Error(`Not a layer size: «${line}».`);
		total += Number(line);
	}
	return total;
}

/** A container, volume or network this check made: `ocicat-check-…` or compose's `ocicat-check_…`. */
export function isCheckName(name) {
	return /^ocicat-check[-_]/.test(name);
}

/** The folder `ocicat backup` says it created. */
export function backupDirOf(output) {
	const m = /Backup created in (\S+) \(/.exec(output);
	if (!m) throw new Error(`No backup folder in: ${output}`);
	return m[1];
}

/**
 * Polls `status()` (the container's health, or `exited`) until `healthy`, `unhealthy`, `exited`
 * or the deadline. `ms` is the time it took by the given clock.
 */
export async function waitForHealthy({
	status,
	now = Date.now,
	sleep: wait = sleep,
	everyMs = 250,
	timeoutMs = HEALTHY_WITHIN_MS,
}) {
	const start = now();
	let last = "";
	for (;;) {
		last = await status();
		const ms = now() - start;
		if (last === "healthy") return { healthy: true, ms, last };
		if (last === "exited" || last === "unhealthy" || ms >= timeoutMs)
			return { healthy: false, ms, last };
		await wait(everyMs);
	}
}

// ---------------------------------------------------------------- docker and http plumbing

function run(cmd, args, { input, allowFail = false, env } = {}) {
	const r = spawnSync(cmd, args, {
		encoding: "utf8",
		input,
		env: env ? { ...process.env, ...env } : process.env,
		maxBuffer: 64 * 1024 * 1024,
	});
	if (r.error) throw r.error;
	if (r.status !== 0 && !allowFail)
		throw new Error(
			`${cmd} ${args.join(" ")} failed (${r.status}): ${(r.stderr || r.stdout).trim()}`,
		);
	return { code: r.status, out: r.stdout, err: r.stderr };
}
const docker = (args, opts) => run("docker", args, opts);

function inherit(cmd, args) {
	return new Promise((resolve, reject) => {
		const child = spawn(cmd, args, { stdio: "inherit", cwd: root });
		child.on("error", reject);
		child.on("exit", (code) =>
			code === 0
				? resolve()
				: reject(new Error(`${cmd} ${args.join(" ")} exited with ${code}.`)),
		);
	});
}

function healthOf(container) {
	const r = docker(
		[
			"inspect",
			"-f",
			"{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}",
			container,
		],
		{ allowFail: true },
	);
	if (r.code !== 0) return "missing";
	const [state, health] = r.out.trim().split(" ");
	return state === "exited" || state === "dead" ? "exited" : health || state;
}

async function healthy(container, label) {
	const r = await waitForHealthy({ status: () => healthOf(container) });
	if (!r.healthy)
		throw new Error(
			`${label}: not healthy after ${(r.ms / 1000).toFixed(1)} s (${r.last}). Logs:\n${docker(["logs", "--tail", "30", container], { allowFail: true }).err}`,
		);
	return r.ms;
}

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

function check(ok, message) {
	if (!ok) throw new Error(message);
}

const cookieOf = (res) =>
	(res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");

/** A tiny client for Ocicat's API at `origin`, carrying a cookie and the Origin header. */
function apiAt(origin) {
	const call = async (method, path, body, { cookie, expect = 200 } = {}) => {
		const res = await fetch(`${origin}/api/v1${path}`, {
			method,
			headers: {
				origin,
				...(body !== undefined ? { "content-type": "application/json" } : {}),
				...(cookie ? { cookie } : {}),
			},
			body: body !== undefined ? JSON.stringify(body) : undefined,
		});
		const text = await res.text();
		const json = text ? JSON.parse(text) : null;
		if (expect !== null && res.status !== expect)
			throw new Error(
				`${method} ${path}: ${res.status} instead of ${expect}: ${text.slice(0, 300)}`,
			);
		return { status: res.status, body: json, res };
	};
	return {
		call,
		/** Setup (first admin), a project and a task; returns the admin's cookie and the ids. */
		async seed(taskTitle) {
			const setup = await call(
				"POST",
				"/setup",
				{
					instanceName: "Docker check",
					workspaceName: "Docker",
					name: "Check",
					email: "check@example.com",
					password: PASSWORD,
				},
				{ expect: 201 },
			);
			const cookie = cookieOf(setup.res);
			const ws = (await call("GET", "/workspaces", undefined, { cookie }))
				.body[0];
			const project = (
				await call(
					"POST",
					`/workspaces/${ws.id}/projects`,
					{ name: "Docker", key: "DOC" },
					{ cookie, expect: 201 },
				)
			).body;
			const task = (
				await call(
					"POST",
					"/tasks",
					{ projectId: project.id, title: taskTitle },
					{ cookie, expect: 201 },
				)
			).body;
			return { cookie, ws, project, task };
		},
		async upload(taskId, bytes, cookie) {
			const res = await fetch(
				`${origin}/api/v1/tasks/${taskId}/attachments?name=check.bin`,
				{
					method: "POST",
					headers: { origin, cookie, "content-type": "application/zip" },
					body: bytes,
				},
			);
			const text = await res.text();
			check(res.status === 201, `Upload: ${res.status} ${text.slice(0, 200)}`);
			return JSON.parse(text);
		},
	};
}

/** Validates ocicat.json with the shared schema (TypeScript, so through the server's tsx). */
function assertOcicatJson(json) {
	const code = `import { OcicatJson } from "@ocicat/shared";
let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
	const r = OcicatJson.safeParse(JSON.parse(s));
	if (!r.success) { console.error(r.error.message); process.exit(1); }
});`;
	const r = spawnSync(
		process.execPath,
		["--import", "tsx", "--input-type=module", "-e", code],
		{
			cwd: join(root, "apps/server"),
			input: JSON.stringify(json),
			encoding: "utf8",
		},
	);
	check(r.status === 0, `ocicat.json does not pass OcicatJson: ${r.stderr}`);
}

const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const say = (line) => console.log(`[check:docker] ${line}`);

// ---------------------------------------------------------------- the steps

/** The version the image is built as: the server's. */
const imageVersion = () =>
	JSON.parse(readFileSync(join(root, "apps/server/package.json"), "utf8"))
		.version;

function stepImage() {
	const version = imageVersion();
	return inherit("docker", [
		"build",
		"-t",
		IMAGE,
		"--build-arg",
		`OCICAT_VERSION=${version}`,
		".",
	]).then(() => {
		const bytes = imageBytes(
			docker(["history", "--human=false", "--format", "{{.Size}}", IMAGE]).out,
		);
		say(`(1) image ${IMAGE}: ${mb(bytes)} uncompressed`);
		check(
			bytes <= IMAGE_LIMIT_BYTES,
			`The image is ${mb(bytes)}, over ${mb(IMAGE_LIMIT_BYTES)}.`,
		);
		const names = DEV_ONLY_PACKAGES.flatMap((name) => [
			"-name",
			name.split("/")[0],
			"-o",
			"-name",
			`${name.replace("/", "+")}@*`,
			"-o",
		]).slice(0, -1);
		const left = docker([
			"run",
			"--rm",
			"--entrypoint",
			"find",
			IMAGE,
			"/app/node_modules",
			...names,
		]).out.trim();
		check(left === "", `Development packages left in the image:\n${left}`);
		say(
			`(1) no development package in the image (${DEV_ONLY_PACKAGES.join(", ")})`,
		);
		return bytes;
	});
}

async function stepContainer() {
	const name = `${PREFIX}-solo`;
	const volume = `${PREFIX}-solo`;
	const port = await freePort();
	const origin = `http://localhost:${port}`;
	const start = () =>
		docker([
			"run",
			"-d",
			"--name",
			name,
			"-v",
			`${volume}:/data`,
			"-p",
			`127.0.0.1:${port}:3000`,
			"-e",
			`OCICAT_PUBLIC_URL=${origin}`,
			IMAGE,
		]);
	start();
	const healthyMs = await healthy(name, "(2) container");
	say(`(2) healthy after ${seconds(healthyMs)}`);
	check(healthyMs <= HEALTHY_WITHIN_MS, "Not healthy within 30 s.");

	const home = await fetch(`${origin}/`);
	await home.arrayBuffer();
	check(
		/default-src/.test(home.headers.get("content-security-policy") ?? ""),
		"/ has no Content-Security-Policy.",
	);
	const pj = await fetch(`${origin}/.well-known/ocicat.json`);
	check(pj.status === 200, `ocicat.json: ${pj.status}`);
	assertOcicatJson(await pj.json());
	const mcp = await fetch(`${origin}/mcp`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: "{}",
	});
	await mcp.arrayBuffer();
	check(
		mcp.status === 401 && /Bearer/.test(mcp.headers.get("www-authenticate")),
		`/mcp without a token: ${mcp.status} ${mcp.headers.get("www-authenticate")}`,
	);

	const api = apiAt(origin);
	const { cookie, task } = await api.seed("Survives the restart");
	const payload = new Uint8Array(4096).fill(42);
	await api.upload(task.id, payload, cookie);

	docker(["restart", name]);
	await healthy(name, "(2) after docker restart");
	const kept = await api.call("GET", `/tasks/${task.id}`, undefined, {
		cookie,
	});
	check(
		kept.body.title === "Survives the restart",
		"The task is gone after restart.",
	);

	const backup = docker(["exec", name, "ocicat", "backup"]).out;
	const dir = backupDirOf(backup);
	const listing = docker(["exec", name, "ls", dir]).out.split("\n");
	check(
		listing.includes("ocicat.db") && listing.includes("files"),
		`The backup ${dir} lacks ocicat.db or files/: ${listing.join(" ")}`,
	);
	const uid = docker(["exec", name, "id", "-u"]).out.trim();
	check(uid === "10001", `Runs as uid ${uid}, not 10001.`);
	const rss = parseMemUsage(
		docker(["stats", "--no-stream", "--format", "{{.MemUsage}}", name]).out,
	);
	say(`(2) memory at rest: ${mb(rss)} (docker stats)`);
	check(rss <= RSS_LIMIT_BYTES, `Memory ${mb(rss)} is over 300 MB.`);

	// After the copy: this task must be gone once the copy is restored.
	const later = (
		await api.call(
			"POST",
			"/tasks",
			{ projectId: task.projectId, title: "After the backup" },
			{ cookie, expect: 201 },
		)
	).body;

	const t0 = Date.now();
	docker(["stop", "-t", "10", name]);
	const stopMs = Date.now() - t0;
	const exit = docker([
		"inspect",
		"-f",
		"{{.State.ExitCode}}",
		name,
	]).out.trim();
	say(`(2) docker stop: exit ${exit} in ${seconds(stopMs)}`);
	check(exit === "0", `docker stop: exit code ${exit}.`);
	check(stopMs < STOP_WITHIN_MS, `docker stop took ${seconds(stopMs)}.`);

	// Restore with Ocicat stopped, through the image's own `ocicat` (no ENTRYPOINT in the way).
	const restored = docker([
		"run",
		"--rm",
		"-v",
		`${volume}:/data`,
		IMAGE,
		"ocicat",
		"restore",
		dir,
	]).out;
	check(/restored in/.test(restored), `Unexpected restore output: ${restored}`);
	docker(["start", name]);
	await healthy(name, "(2) after restore");
	check(
		(await api.call("GET", `/tasks/${task.id}`, undefined, { cookie })).body
			.title === "Survives the restart",
		"The task from before the backup is missing after restore.",
	);
	await api.call("GET", `/tasks/${later.id}`, undefined, {
		cookie,
		expect: 404,
	});
	say("(2) backup → restore with the container stopped: OK");

	// A restore cut half-way: the server must refuse to start, out loud, with exit code 1.
	docker(["stop", "-t", "10", name]);
	docker([
		"run",
		"--rm",
		"-v",
		`${volume}:/data`,
		"--entrypoint",
		"sh",
		IMAGE,
		"-c",
		'echo "{}" > /data/.restore-in-progress',
	]);
	docker(["start", name]);
	const refused = await waitForHealthy({ status: () => healthOf(name) });
	const code = docker([
		"inspect",
		"-f",
		"{{.State.ExitCode}}",
		name,
	]).out.trim();
	const logs = docker(["logs", "--tail", "5", name]);
	check(
		refused.last === "exited" && code === "1",
		`With the restore marker the container did not stop with 1 (${refused.last}, ${code}).`,
	);
	check(
		/restore was interrupted/.test(logs.err + logs.out),
		`The logs do not say why it stopped: ${logs.err}`,
	);
	say("(2) half-done restore: exits 1 and says why in the logs");
	return { healthyMs, rss, stopMs };
}

async function stepRootOwned() {
	const name = `${PREFIX}-root`;
	const volume = `${PREFIX}-root`;
	// A folder that belongs to root and already holds something, as a host folder made with sudo
	// would (an empty volume would get the image's /data owner copied in on the next mount).
	docker([
		"run",
		"--rm",
		"--user",
		"root",
		"-v",
		`${volume}:/data`,
		"--entrypoint",
		"sh",
		IMAGE,
		"-c",
		"touch /data/LEEME && chown -R root:root /data && chmod 755 /data",
	]);
	docker([
		"run",
		"-d",
		"--name",
		name,
		"-v",
		`${volume}:/data`,
		"-e",
		"OCICAT_PUBLIC_URL=http://localhost:3000",
		IMAGE,
	]);
	const end = await waitForHealthy({ status: () => healthOf(name) });
	const code = docker([
		"inspect",
		"-f",
		"{{.State.ExitCode}}",
		name,
	]).out.trim();
	const logs = docker(["logs", name]);
	const text = logs.out + logs.err;
	check(
		end.last === "exited" && code === "1",
		`Root-owned /data: ${end.last}, exit ${code}, not a stop with 1.`,
	);
	check(
		/Cannot write to OCICAT_DATA_DIR/.test(text) &&
			/sudo chown -R 10001:10001/.test(text),
		`Root-owned /data: no chown hint in: ${text}`,
	);
	say("(3) root-owned /data: exits 1 with the chown hint");
}

async function stepS3() {
	const network = `${PREFIX}-s3`;
	const minio = `${PREFIX}-minio`;
	const name = `${PREFIX}-s3-ocicat`;
	const pull = docker(["pull", "-q", MINIO_IMAGE], { allowFail: true });
	check(
		pull.code === 0,
		`Cannot pull ${MINIO_IMAGE} (${pull.err.trim()}). Set OCICAT_CHECK_MINIO_IMAGE to another MinIO image.`,
	);
	const user = "ocicatcheck";
	const secret = `s${Math.random().toString(36).slice(2)}${Date.now()}`;
	const bucket = "ocicat-check";
	const minioPort = await freePort();
	const port = await freePort();
	docker(["network", "create", network]);
	docker([
		"run",
		"-d",
		"--name",
		minio,
		"--network",
		network,
		"-p",
		`127.0.0.1:${minioPort}:9000`,
		"-e",
		`MINIO_ROOT_USER=${user}`,
		"-e",
		`MINIO_ROOT_PASSWORD=${secret}`,
		MINIO_IMAGE,
		"server",
		// Writable by the image's non-root user; the container is thrown away afterwards.
		"/tmp/minio",
	]);
	const endpoint = `http://127.0.0.1:${minioPort}`;
	for (let i = 0; ; i++) {
		try {
			if ((await fetch(`${endpoint}/minio/health/live`)).ok) break;
		} catch {}
		check(i < 60, "MinIO did not start in 30 s.");
		await sleep(500);
	}
	const { AwsClient } = serverRequire("aws4fetch");
	const s3 = new AwsClient({
		accessKeyId: user,
		secretAccessKey: secret,
		region: "us-east-1",
		service: "s3",
	});
	const made = await s3.fetch(`${endpoint}/${bucket}`, { method: "PUT" });
	check(made.ok, `Creating the bucket: ${made.status} ${await made.text()}`);

	const origin = `http://localhost:${port}`;
	docker([
		"run",
		"-d",
		"--name",
		name,
		"--network",
		network,
		"-v",
		`${name}:/data`,
		"-p",
		`127.0.0.1:${port}:3000`,
		"-e",
		`OCICAT_PUBLIC_URL=${origin}`,
		"-e",
		`OCICAT_S3_ENDPOINT=http://${minio}:9000`,
		"-e",
		`OCICAT_S3_BUCKET=${bucket}`,
		"-e",
		"OCICAT_S3_REGION=us-east-1",
		"-e",
		`OCICAT_S3_ACCESS_KEY_ID=${user}`,
		"-e",
		`OCICAT_S3_SECRET_ACCESS_KEY=${secret}`,
		IMAGE,
	]);
	await healthy(name, "(S3) Ocicat with MinIO");
	const api = apiAt(origin);
	const { cookie, task } = await api.seed("Con S3");
	// Several MB, so the streamed PUT (UNSIGNED-PAYLOAD with a known length) really streams.
	const payload = new Uint8Array(3 * 1024 * 1024).map((_, i) => i % 251);
	const attachment = await api.upload(task.id, payload, cookie);
	const back = await fetch(`${origin}${attachment.url}`, {
		headers: { cookie },
	});
	const got = new Uint8Array(await back.arrayBuffer());
	check(
		back.ok &&
			got.length === payload.length &&
			got.every((b, i) => b === payload[i]),
		`The attachment did not come back intact from S3 (${back.status}, ${got.length} bytes).`,
	);
	const list = await s3.fetch(
		`${endpoint}/${bucket}?list-type=2&prefix=ocicat/`,
	);
	const keys = (await list.text()).match(/<Key>[^<]+<\/Key>/g) ?? [];
	check(
		keys.length === 1,
		`Expected one object in the bucket, found ${keys.length}.`,
	);
	check(
		docker(["exec", name, "test", "-e", "/data/files"], { allowFail: true })
			.code !== 0,
		"With S3 the attachment must not be on disk.",
	);
	const temps = docker(["exec", name, "ls", "-A", "/data/tmp"], {
		allowFail: true,
	});
	check(
		temps.code === 0 && temps.out.trim() === "",
		`With S3, /data/tmp must exist and be empty after an upload (${temps.code}: ${temps.out.trim()}).`,
	);
	say("(S3) upload and download through MinIO: OK");
}

/** `docker compose` of the check: the SQLite compose, or with "postgres" the PostgreSQL one. */
export function composeArgs(envFile, database = "sqlite") {
	const postgres = database === "postgres";
	return [
		"compose",
		"-p",
		postgres ? `${PREFIX}-pg` : PREFIX,
		"-f",
		join(
			root,
			postgres
				? "deploy/docker-compose.postgres.yml"
				: "deploy/docker-compose.yml",
		),
		"-f",
		join(root, "deploy/test/docker-compose.check.yml"),
		"--env-file",
		envFile,
	];
}

async function stepCompose(tmp) {
	const envFile = join(tmp, "check.env");
	writeFileSync(
		envFile,
		`OCICAT_DOMAIN=${DOMAIN}\nACME_EMAIL=\nOCICAT_IMAGE=${IMAGE}\n`,
	);
	const env = { OCICAT_CHECK_ENV_FILE: envFile };
	const compose = (args, opts = {}) =>
		docker([...composeArgs(envFile), ...args], { env, ...opts });
	compose(["up", "-d", "--wait", "--wait-timeout", "90"]);

	// Trust Caddy's internal root, only in the child that makes the https requests.
	const ca = join(tmp, "caddy-root.crt");
	for (let i = 0; ; i++) {
		const r = compose(
			["cp", "caddy:/data/caddy/pki/authorities/local/root.crt", ca],
			{ allowFail: true },
		);
		if (r.code === 0) break;
		check(i < 40, `Caddy's root certificate never appeared: ${r.err}`);
		await sleep(500);
	}
	await probeInChild(ca);

	// Backup and restore exactly as the guide says.
	const dir = backupDirOf(
		compose(["exec", "-T", "ocicat", "ocicat", "backup"]).out,
	);
	compose(["stop", "ocicat"]);
	const restored = compose([
		"run",
		"--rm",
		"--no-deps",
		"-T",
		"ocicat",
		"ocicat",
		"restore",
		dir,
	]).out;
	check(/restored in/.test(restored), `compose restore said: ${restored}`);
	compose(["start", "ocicat"]);
	const id = compose(["ps", "-q", "ocicat"]).out.trim();
	await healthy(id, "(4) ocicat after the compose restore");
	say(`(4) docker compose run --rm --no-deps ocicat ocicat restore ${dir}: OK`);
}

/** Node inside the ocicat service: `script` (ESM, from stdin) talks to http://127.0.0.1:3000. */
const IN_OCICAT_API = `const origin = "https://${DOMAIN}";
const base = "http://127.0.0.1:3000/api/v1";
async function call(method, path, body, cookie, expect = 200) {
	const res = await fetch(base + path, { method, headers: { origin, ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
	const text = await res.text();
	if (res.status !== expect) throw new Error(method + " " + path + ": " + res.status + " " + text.slice(0, 300));
	return { res, body: text ? JSON.parse(text) : null };
}
const cookieOf = (res) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
`;

async function stepComposePostgres(tmp) {
	const envFile = join(tmp, "check-pg.env");
	// Random, only in this file (600) and in the containers: never on a command line or printed.
	writeFileSync(
		envFile,
		`OCICAT_DOMAIN=${DOMAIN}\nACME_EMAIL=\nOCICAT_IMAGE=${IMAGE}\nPOSTGRES_PASSWORD=${randomBytes(18).toString("hex")}\n`,
		{ mode: 0o600 },
	);
	const env = { OCICAT_CHECK_ENV_FILE: envFile };
	const compose = (args, opts = {}) =>
		docker([...composeArgs(envFile, "postgres"), ...args], { env, ...opts });
	// Caddy stays down: (4) already checked it, and 18080/18443 are its.
	compose(["up", "-d", "--wait", "--wait-timeout", "120", "db", "ocicat"]);
	const inOcicat = (script) =>
		compose(["exec", "-T", "ocicat", "node", "--input-type=module", "-"], {
			input: IN_OCICAT_API + script,
		}).out.trim();

	const health = inOcicat(
		`console.log(JSON.stringify((await call("GET", "/health")).body));`,
	);
	check(
		health === JSON.stringify({ ok: true, database: "postgres" }),
		`(6) /api/v1/health on PostgreSQL said ${health}.`,
	);
	const ref = inOcicat(`
const setup = await call("POST", "/setup", { instanceName: "Docker check", workspaceName: "Docker", name: "Check", email: "check@example.com", password: ${JSON.stringify(PASSWORD)} }, undefined, 201);
const cookie = cookieOf(setup.res);
const ws = (await call("GET", "/workspaces", undefined, cookie)).body[0];
const project = (await call("POST", "/workspaces/" + ws.id + "/projects", { name: "Docker", key: "DOC" }, cookie, 201)).body;
const task = (await call("POST", "/tasks", { projectId: project.id, title: "En PostgreSQL" }, cookie, 201)).body;
console.log(ws.slug + "/" + task.ref);`);
	check(/^[\w-]+\/DOC-1$/.test(ref), `(6) setup and a task said ${ref}.`);
	say(
		"(6) compose with PostgreSQL: healthy, /health says postgres, setup and a task: OK",
	);

	compose(["restart", "ocicat"]);
	await healthy(
		compose(["ps", "-q", "ocicat"]).out.trim(),
		"(6) ocicat after a restart",
	);
	const [slug, taskRef] = ref.split("/");
	const title = inOcicat(`
const login = await call("POST", "/auth/login", { email: "check@example.com", password: ${JSON.stringify(PASSWORD)} });
console.log((await call("GET", "/workspaces/${slug}/tasks/${taskRef}", undefined, cookieOf(login.res))).body.title);`);
	check(
		title === "En PostgreSQL",
		`(6) after a restart the task is «${title}».`,
	);
	say("(6) restart keeps the data in PostgreSQL: OK");

	const plain = compose(["exec", "-T", "ocicat", "ocicat", "backup"], {
		allowFail: true,
	});
	const said = plain.out + plain.err;
	check(
		plain.code === 2 && /pg_dump/.test(said),
		`(6) ocicat backup on PostgreSQL: exit ${plain.code}, «${said.trim().slice(0, 300)}».`,
	);
	check(
		!said.includes(
			readFileSync(envFile, "utf8").match(/POSTGRES_PASSWORD=(\w+)/)?.[1] ??
				"\0",
		),
		"(6) ocicat backup printed the database password.",
	);
	const filesOnly = compose([
		"exec",
		"-T",
		"ocicat",
		"ocicat",
		"backup",
		"--files-only",
	]).out;
	check(
		/Files-only backup created in \S+ \(/.test(filesOnly),
		`(6) ocicat backup --files-only said: ${filesOnly.trim()}`,
	);
	const dump = compose([
		"exec",
		"-T",
		"db",
		"sh",
		"-c",
		'pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB" | head -c 5',
	]).out;
	check(dump === "PGDMP", `(6) pg_dump in the db container wrote «${dump}».`);
	say(
		"(6) ocicat backup → pg_dump, --files-only and pg_dump in the db container: OK",
	);
	compose(["down", "-v", "--remove-orphans"]);
}

function probeInChild(ca) {
	return new Promise((resolve, reject) => {
		const child = spawn(
			process.execPath,
			[fileURLToPath(import.meta.url), "--https-probe"],
			{
				stdio: "inherit",
				env: { ...process.env, NODE_EXTRA_CA_CERTS: ca },
			},
		);
		child.on("error", reject);
		child.on("exit", (code) =>
			code === 0
				? resolve()
				: reject(new Error(`The https probe failed (exit ${code}).`)),
		);
	});
}

/** Runs in a child that trusts Caddy's internal root: everything behind Caddy. */
async function httpsProbe() {
	const origin = `https://${DOMAIN}`;
	const plain = await fetch("http://localhost:18080/", { redirect: "manual" });
	await plain.arrayBuffer();
	check(
		[301, 302, 307, 308].includes(plain.status) &&
			(plain.headers.get("location") ?? "").startsWith(`${origin}/`),
		`http:// does not redirect to https:// (${plain.status} ${plain.headers.get("location")}).`,
	);
	const pj = await fetch(`${origin}/.well-known/ocicat.json`);
	const doc = await pj.json();
	check(
		pj.status === 200 &&
			/max-age=31536000/.test(
				pj.headers.get("strict-transport-security") ?? "",
			),
		`ocicat.json over https: ${pj.status}, HSTS «${pj.headers.get("strict-transport-security")}».`,
	);
	check(
		// requiresHttps is false here only because the check's domain is localhost.
		doc.mcp?.url === `${origin}/mcp`,
		`ocicat.json behind Caddy names ${doc.mcp?.url}.`,
	);
	const home = await fetch(`${origin}/`, {
		headers: { "accept-encoding": "gzip, zstd" },
	});
	await home.arrayBuffer();
	check(
		/connect-src 'self' wss:\/\/localhost:18443/.test(
			home.headers.get("content-security-policy") ?? "",
		),
		`The CSP did not survive Caddy: ${home.headers.get("content-security-policy")}`,
	);
	const encoding = home.headers.get("content-encoding") ?? "";
	check(!encoding.includes(","), `Compressed twice: ${encoding}`);
	// A script Ocicat gzips itself: Caddy must pass it through, not compress it again.
	const html = await (await fetch(`${origin}/`)).text();
	const script = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
	check(script !== undefined, "No script in index.html.");
	const asset = await fetch(`${origin}${script}`, {
		headers: { "accept-encoding": "gzip, zstd" },
	});
	const code = await asset.text();
	check(
		asset.headers.get("content-encoding") === "gzip" && code.length > 1000,
		`${script} came back as «${asset.headers.get("content-encoding")}» (${code.length} chars).`,
	);
	console.log(
		`[check:docker] (4) https: redirect, HSTS, CSP intact, encoding «${encoding || "none"}»`,
	);

	const api = apiAt(origin);
	const { cookie, ws, task } = await api.seed("Behind Caddy");

	// The API is never compressed, by Ocicat or by Caddy (BREACH). The task is long enough for
	// Caddy's 512-byte minimum, so a missing exclusion would show.
	const apiRes = await fetch(`${origin}/api/v1/tasks/${task.id}`, {
		headers: { origin, cookie, "accept-encoding": "gzip, zstd" },
	});
	const apiBody = await apiRes.text();
	check(
		apiRes.status === 200 &&
			apiBody.length > 512 &&
			apiRes.headers.get("content-encoding") === null,
		`/api over Caddy: ${apiRes.status}, ${apiBody.length} chars, encoding «${apiRes.headers.get("content-encoding")}».`,
	);
	console.log(
		`[check:docker] (4) /api through Caddy: not compressed (${apiBody.length} chars)`,
	);

	// The live socket over wss://.
	const WebSocket = serverRequire("ws");
	const hello = await new Promise((resolve, reject) => {
		const socket = new WebSocket(`wss://${DOMAIN}/api/v1/realtime`, {
			headers: { cookie, origin },
		});
		const timer = setTimeout(
			() => reject(new Error("No hello over wss.")),
			5000,
		);
		socket.on("message", (data) => {
			const message = JSON.parse(String(data));
			if (message.kind === "hello") {
				clearTimeout(timer);
				socket.close();
				resolve(message);
			}
		});
		socket.on("error", reject);
	});
	check(hello.kind === "hello", "No hello.");
	console.log("[check:docker] (4) wss://: hello received");

	// MCP with a token: initialize, tools/list, and an event on the GET stream in < 2 s.
	const token = (
		await api.call(
			"POST",
			`/workspaces/${ws.id}/tokens`,
			{
				workspaceId: ws.id,
				name: "check",
				scope: "write",
				projectIds: null,
				expiresInDays: null,
			},
			{ cookie, expect: 201 },
		)
	).body.token;
	const { Client } = serverRequire("@modelcontextprotocol/sdk/client/index.js");
	const { StreamableHTTPClientTransport } = serverRequire(
		"@modelcontextprotocol/sdk/client/streamableHttp.js",
	);
	const { ToolListChangedNotificationSchema } = serverRequire(
		"@modelcontextprotocol/sdk/types.js",
	);
	const client = new Client({ name: "check-docker", version: "1.0" });
	let notified = null;
	client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
		notified ??= Date.now();
	});
	await client.connect(
		new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
			requestInit: { headers: { authorization: `Bearer ${token}` } },
		}),
	);
	try {
		const { tools } = await client.listTools();
		check(tools.length > 0, "tools/list came back empty.");
		// The client opens its GET stream after `initialized`.
		await sleep(500);
		await api.call(
			"PATCH",
			`/workspaces/${ws.id}`,
			{ mcpAllowDelete: true },
			{ cookie },
		);
		const sent = Date.now();
		await client.listTools();
		while (notified === null && Date.now() - sent < EVENT_WITHIN_MS)
			await sleep(20);
		check(
			notified !== null,
			`No event on the MCP GET stream within ${EVENT_WITHIN_MS / 1000} s.`,
		);
		console.log(
			`[check:docker] (4) MCP: initialize, tools/list, event on the GET stream after ${notified - sent} ms`,
		);
	} finally {
		await client.close().catch(() => {});
	}

	// Webhooks from behind Caddy: the compose network and Ocicat itself are refused.
	const agent = (
		await api.call(
			"POST",
			`/workspaces/${ws.id}/agents`,
			{ name: "Hook" },
			{ cookie, expect: 201 },
		)
	).body;
	const refusal = async (url, who = cookie) => {
		const r = await api.call(
			"PUT",
			`/agents/${agent.id}/webhook`,
			{ url },
			{ cookie: who, expect: 422 },
		);
		return r.body.error.details?.reason;
	};
	const reasons = {
		caddyHttp: await refusal("http://caddy:2019/"),
		caddyHttps: await refusal("https://caddy:2019/"),
		self: await refusal(`${origin}/`),
	};
	check(
		reasons.caddyHttp === "http" &&
			reasons.caddyHttps === "private" &&
			reasons.self === "self",
		`Webhook refusals: ${JSON.stringify(reasons)}`,
	);
	// A workspace admin who does not run the installation learns nothing about the network (N1).
	const invite = await api.call(
		"POST",
		`/workspaces/${ws.slug}/invitations`,
		{ email: "wsadmin@example.com", role: "admin" },
		{ cookie, expect: 201 },
	);
	const accepted = await api.call(
		"POST",
		`/invitations/by-token/${invite.body.url.split("/").pop()}/accept`,
		{ name: "Admin", password: PASSWORD, locale: "es" },
	);
	reasons.wsAdmin = await refusal(
		"https://caddy:2019/",
		cookieOf(accepted.res),
	);
	check(
		reasons.wsAdmin === "refused",
		`Workspace admin saw ${reasons.wsAdmin}.`,
	);
	console.log(
		`[check:docker] (4) webhooks: http://caddy:2019 ${reasons.caddyHttp}, https://caddy:2019 ${reasons.caddyHttps}, ${origin}/ ${reasons.self}, workspace admin ${reasons.wsAdmin}`,
	);
	check(task.title === "Behind Caddy", "Task not created.");
}

function stepAmd64() {
	// Built and thrown away: nothing is loaded, tagged or pushed.
	return inherit("docker", [
		"buildx",
		"build",
		"--platform",
		"linux/amd64",
		"--build-arg",
		`OCICAT_VERSION=${imageVersion()}`,
		"--output",
		"type=cacheonly",
		".",
	]).then(() => say("(5) linux/amd64 build: OK (not loaded)"));
}

/** The temporary folder of the compose step, while it exists (the cleanup needs its env file). */
let tmp;

/** Removes everything the check made. Synchronous, so a signal handler can run it too. */
function cleanUp() {
	if (tmp) {
		for (const [file, database] of [
			["check.env", "sqlite"],
			["check-pg.env", "postgres"],
		]) {
			const envFile = join(tmp, file);
			if (!existsSync(envFile)) continue;
			docker(
				[...composeArgs(envFile, database), "down", "-v", "--remove-orphans"],
				{ allowFail: true, env: { OCICAT_CHECK_ENV_FILE: envFile } },
			);
		}
	}
	const ours = (args) =>
		docker(args, { allowFail: true })
			.out.split("\n")
			.map((n) => n.trim())
			.filter(isCheckName);
	const containers = ours(["ps", "-a", "--format", "{{.Names}}"]);
	if (containers.length > 0)
		docker(["rm", "-f", ...containers], { allowFail: true });
	const volumes = ours(["volume", "ls", "--format", "{{.Name}}"]);
	if (volumes.length > 0)
		docker(["volume", "rm", "-f", ...volumes], { allowFail: true });
	for (const network of ours(["network", "ls", "--format", "{{.Name}}"]))
		docker(["network", "rm", network], { allowFail: true });
	if (tmp) rmSync(tmp, { recursive: true, force: true });
	tmp = undefined;
}

async function main() {
	const allPlatforms = process.argv.includes("--all-platforms");
	const postgres = process.argv.includes("--postgres");
	// Ctrl-C or a CI cancel: leave nothing behind either.
	for (const [signal, code] of [
		["SIGINT", 130],
		["SIGTERM", 143],
	])
		process.once(signal, () => {
			console.error(`[check:docker] ${signal}: cleaning up…`);
			cleanUp();
			process.exit(code);
		});
	try {
		cleanUp();
		await stepImage();
		await stepContainer();
		await stepRootOwned();
		tmp = mkdtempSync(join(tmpdir(), "ocicat-check-docker-"));
		await stepCompose(tmp);
		await stepS3();
		if (postgres) await stepComposePostgres(tmp);
		if (allPlatforms) await stepAmd64();
		say("all good");
	} catch (error) {
		console.error(
			`[check:docker] ${error instanceof Error ? error.message : error}`,
		);
		process.exitCode = 1;
	} finally {
		cleanUp();
	}
}

const entry = process.argv[1] && pathToFileURL(process.argv[1]).href;
if (entry === import.meta.url) {
	if (process.argv.includes("--https-probe"))
		await httpsProbe().catch((error) => {
			console.error(
				`[check:docker] ${error instanceof Error ? error.message : error}`,
			);
			process.exitCode = 1;
		});
	else await main();
}
