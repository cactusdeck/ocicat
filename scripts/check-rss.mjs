// Fails when the server uses more than 300 MB of resident memory with 200 realtime sockets
// open (20 people x 10 connections, the per-person limit), 20 MCP sessions after a few requests, and
// 40 slow simultaneous downloads of a 25 MB attachment while 4 uploads of 25 MB stream in at the
// same time (peak resident memory while they run). With all of that still open, it then imports a
// Jira CSV of 10,000 tasks and 30,000 comments and then a Trello board export of almost 25 MB
// (uploaded and imported through the API, peak while each runs), downloads the workspace as JSON
// and as CSV with a slow reader, and finally three exports of the 10,000 Jira tasks at once, all
// with slow readers (peak of each phase). The installation's sign-in image is set at its 2 MB
// maximum from the start, and after the downloads it is read 40 times at once with no session, as
// the sign-in screens of 40 visitors would (`/brand/<id>` holds the whole file for each request).
// One process, no restarts: what a phase leaves behind counts in the next.
//
// `pnpm check:rss` measures a local process: on Linux (CI) it is the budget; on macOS its figure
// is informative and does not fail (macOS keeps freed memory resident that Linux gives back).
// `pnpm check:rss --docker[=<image>]` measures the server in the project's Linux image
// (default `ocicat:check`, built with
// `docker build -t ocicat:check --build-arg OCICAT_VERSION=local .`) and fails over the limit.
// `--postgres` (with either) runs the server on PostgreSQL, with its pool open the whole time:
// locally on a database of OCICAT_TEST_PG_URL (or of a throwaway postgres:16 in Docker), and with
// --docker on a postgres:16 next to the image on a Docker network of their own. Containers,
// their volumes and the network are removed at the end.
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
	importThroughApi,
	jiraCsv,
	slowRead,
	trelloJson,
} from "./rss-import.mjs";
import { closeSessions, openSessions } from "./rss-mcp.mjs";
import {
	budgetVerdict,
	dockerServer,
	localServer,
	rssTarget,
} from "./rss-server.mjs";
import { closeAll, countOpen, openWatchers } from "./rss-sockets.mjs";
import {
	createDatabase,
	dropDatabase,
	postgresSource,
	startPostgres,
} from "./test-postgres.mjs";

const LIMIT_KB = 300 * 1024;
const PEOPLE = 20;
const CONNECTIONS_PER_PERSON = 10;
const MCP_TOKENS = 4;
const MCP_SESSIONS_PER_TOKEN = 5;
const SETTLE_MS = 10_000;
const DOWNLOADS = 40;
const ATTACHMENT_BYTES = 25 * 1000 * 1000;
// A slow reader: pauses after each chunk so the server must hold back (backpressure).
const READER_PAUSE_MS = 4;
// Uploads at once: the server's limit (MAX_CONCURRENT_UPLOADS). A person may hold 2 of them and a
// workspace 3 (MAX_UPLOADS_PER_USER, MAX_UPLOADS_PER_WORKSPACE), so they come from two people, each
// into a workspace of its own: the first person invited into the check's workspace, and the
// administrator into a second workspace.
const UPLOADS = 4;
// Upload bodies go out in chunks of this size, with this pause between them, and without
// Content-Length: the server has to take them as they come.
const UPLOAD_CHUNK_BYTES = 64 * 1024;
const WRITER_PAUSE_MS = 8;
// The import: one Jira project of 10,000 tasks with three comments each.
const IMPORT_TASKS = 10_000;
const COMMENTS_PER_TASK = 3;
// A Trello board export just under the 25 MB upload limit (IMPORT_MAX_BYTES), read whole by
// JSON.parse: 10,000 cards with long descriptions, checklists and 1,000 comments.
const TRELLO_CARDS = 10_000;
const TRELLO_BYTES = 25 * 1024 * 1024 - 64 * 1024;
// The exports read slower than the attachments: a pause after every chunk of the socket.
const EXPORT_PAUSE_MS = 10;
const EXPORTS_AT_ONCE = 3;
// The sign-in image: its largest size (LOGIN_IMAGE_MAX_BYTES), read by this many visitors at once.
const LOGIN_IMAGE_BYTES = 2 * 1024 * 1024;
const LOGIN_IMAGE_READS = 40;
// A PNG's signature and IHDR (2000 × 2000): a brand image's size is read from its header and
// capped, and one whose header says nothing is refused. Zeros after it make up the 2 MB.
const PNG_HEAD = [
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44,
	0x52, 0, 0, 0x07, 0xd0, 0, 0, 0x07, 0xd0, 8, 6, 0, 0, 0, 0, 0, 0, 0,
];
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

const target = rssTarget(process.argv.slice(2));
let server;
/** The PostgreSQL of a --postgres run: `{ url, network?, stop() }`. */
let database;
let sockets = [];
let mcpClients = [];

// Forces a collection and waits until the resident size stops moving (two
// samples within 5 MB), for at most ~10 s.
async function settle() {
	let last = await server.rssKb();
	for (let i = 0; i < 20; i++) {
		await server.gc();
		await sleep(500);
		const now = await server.rssKb();
		if (Math.abs(now - last) <= 5 * 1024) return now;
		last = now;
	}
	return last;
}

async function slowDownload(url, cookie, expectedBytes) {
	const res = await fetch(url, { headers: { cookie } });
	if (!res.ok) throw new Error(`Download failed with status ${res.status}.`);
	let got = 0;
	for await (const chunk of res.body) {
		got += chunk.byteLength;
		await sleep(READER_PAUSE_MS);
	}
	if (got !== expectedBytes)
		throw new Error(`A download got ${got} of ${expectedBytes} bytes.`);
}

async function slowUpload(url, cookie, origin, totalBytes) {
	const chunk = new Uint8Array(UPLOAD_CHUNK_BYTES).fill(3);
	let sent = 0;
	const body = new ReadableStream({
		async pull(controller) {
			if (sent >= totalBytes) return controller.close();
			const n = Math.min(chunk.byteLength, totalBytes - sent);
			sent += n;
			controller.enqueue(chunk.slice(0, n));
			await sleep(WRITER_PAUSE_MS);
		},
	});
	const res = await fetch(url, {
		method: "POST",
		headers: { "content-type": "application/zip", origin, cookie },
		body,
		duplex: "half",
	});
	const text = await res.text();
	if (res.status !== 201)
		throw new Error(`A streamed upload failed with status ${res.status}.`);
	const { size } = JSON.parse(text);
	if (size !== totalBytes)
		throw new Error(`A streamed upload stored ${size} of ${totalBytes} bytes.`);
}

/**
 * Uploads a 2 MB PNG (by its bytes: the signature and IHDR, then zeros) as the installation's sign-in image
 * and saves it in the appearance. Returns its public address.
 */
async function setLoginImage(origin, cookie) {
	const bytes = new Uint8Array(LOGIN_IMAGE_BYTES);
	bytes.set(PNG_HEAD);
	const uploaded = await fetch(
		`${origin}/api/v1/admin/appearance/assets?purpose=login`,
		{
			method: "POST",
			headers: { "content-type": "image/png", origin, cookie },
			body: bytes,
		},
	);
	if (uploaded.status !== 201)
		throw new Error(
			`The sign-in image upload failed with status ${uploaded.status}.`,
		);
	const { id } = await uploaded.json();
	const saved = await fetch(`${origin}/api/v1/admin/appearance`, {
		method: "PATCH",
		headers: { "content-type": "application/json", origin, cookie },
		body: JSON.stringify({ loginImageId: id }),
	});
	await saved.arrayBuffer();
	if (!saved.ok)
		throw new Error(`Saving the sign-in image failed with ${saved.status}.`);
	return `${origin}/brand/${id}`;
}

/** A fresh PostgreSQL database for the measured server, local or on a Docker network. */
async function openDatabase() {
	if (target.kind === "docker") {
		const network = `ocicat-rss-net-${process.pid}`;
		const created = spawnSync("docker", ["network", "create", network], {
			stdio: "ignore",
		});
		if (created.status !== 0)
			throw new Error(`Could not create the Docker network ${network}.`);
		const removeNetwork = () =>
			spawnSync("docker", ["network", "rm", network], { stdio: "ignore" });
		try {
			const pg = await startPostgres({ label: "rss", network });
			return {
				url: pg.url,
				network,
				stop: async () => {
					pg.stop();
					removeNetwork();
				},
			};
		} catch (error) {
			removeNetwork();
			throw error;
		}
	}
	const source = await postgresSource({ label: "rss" });
	if (!source)
		throw new Error(
			"--postgres needs PostgreSQL: set OCICAT_TEST_PG_URL to a superuser URL, or start Docker.",
		);
	const name = `ocicat_rss_${process.pid}`;
	try {
		const url = await createDatabase(source.url, name);
		return {
			url,
			stop: async () => {
				await dropDatabase(source.url, name).catch(() => {});
				source.stop();
			},
		};
	} catch (error) {
		source.stop();
		throw error;
	}
}

async function run() {
	const port = await freePort();
	if (target.postgres) database = await openDatabase();
	server =
		target.kind === "docker"
			? dockerServer({
					root,
					port,
					image: target.image,
					network: database?.network,
					databaseUrl: database?.url,
				})
			: localServer({ root, port, databaseUrl: database?.url ?? "" });
	const origin = server.origin;
	console.log(`Measuring ${server.label}.`);
	await server.start();

	let ready = false;
	for (let i = 0; i < 150 && !server.exited(); i++) {
		try {
			if ((await fetch(`${origin}/api/v1/health`)).ok) {
				ready = true;
				break;
			}
		} catch {}
		await sleep(200);
	}
	if (!ready)
		throw new Error("The server did not answer /api/v1/health in 30 s.");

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

	const api = async (path, init, cookieHeader) => {
		const res = await fetch(`${origin}/api/v1${path}`, {
			...init,
			headers: {
				"content-type": "application/json",
				origin,
				...(cookieHeader ? { cookie: cookieHeader } : {}),
			},
		});
		if (!res.ok) throw new Error(`${path} failed with ${res.status}.`);
		return res;
	};
	const workspace = (await (await api("/workspaces", {}, cookie)).json())[0];
	const loginImageUrl = await setLoginImage(origin, cookie);

	// Twenty people, each through an invitation, because one person may hold ten sockets.
	const cookies = [];
	for (let i = 0; i < PEOPLE; i++) {
		const invite = await api(
			`/workspaces/${workspace.slug}/invitations`,
			{
				method: "POST",
				body: JSON.stringify({
					email: `person${i}@example.com`,
					role: "member",
				}),
			},
			cookie,
		);
		const token = (await invite.json()).url.split("/").pop();
		const accepted = await api(`/invitations/by-token/${token}/accept`, {
			method: "POST",
			body: JSON.stringify({
				name: `Person ${i}`,
				password: "correct horse battery",
				locale: "en",
			}),
		});
		await accepted.arrayBuffer();
		cookies.push(
			(accepted.headers.getSetCookie?.() ?? [])
				.map((c) => c.split(";")[0])
				.join("; "),
		);
	}

	sockets = await openWatchers({
		url: `ws://127.0.0.1:${port}/api/v1/realtime`,
		origin,
		workspaceId: workspace.id,
		cookies,
		perPerson: CONNECTIONS_PER_PERSON,
	});
	// Twenty agent sessions: four personal tokens with five sessions each (a token may hold ten).
	const tokens = [];
	for (let i = 0; i < MCP_TOKENS; i++) {
		const created = await api(
			`/workspaces/${workspace.id}/tokens`,
			{
				method: "POST",
				body: JSON.stringify({
					workspaceId: workspace.id,
					name: `rss ${i}`,
					scope: "write",
					projectIds: null,
					expiresInDays: null,
				}),
			},
			cookie,
		);
		tokens.push((await created.json()).token);
	}
	mcpClients = await openSessions({
		url: `http://127.0.0.1:${port}/mcp`,
		tokens,
		perToken: MCP_SESSIONS_PER_TOKEN,
	});
	await sleep(SETTLE_MS);
	const open = countOpen(sockets);
	const expected = PEOPLE * CONNECTIONS_PER_PERSON;
	if (open !== expected)
		throw new Error(`${open} of ${expected} sockets are still open.`);

	const idleKb = await server.rssKb();
	const mb = (kb) => `${(kb / 1024).toFixed(1)} MB`;

	// One 25 MB attachment, uploaded once through the API, then read 40 times at once.
	const project = await (
		await api(
			`/workspaces/${workspace.id}/projects`,
			{ method: "POST", body: JSON.stringify({ name: "Files", key: "FIL" }) },
			cookie,
		)
	).json();
	const task = await (
		await api(
			"/tasks",
			{
				method: "POST",
				body: JSON.stringify({ projectId: project.id, title: "Big file" }),
			},
			cookie,
		)
	).json();
	const uploaded = await fetch(
		`${origin}/api/v1/tasks/${task.id}/attachments?name=big.bin`,
		{
			method: "POST",
			headers: { "content-type": "application/zip", origin, cookie },
			body: new Uint8Array(ATTACHMENT_BYTES).fill(7),
		},
	);
	if (uploaded.status !== 201)
		throw new Error(`The upload failed with status ${uploaded.status}.`);
	const url = `${origin}${(await uploaded.json()).url}`;
	const afterUploadKb = await settle();
	let peakKb = afterUploadKb;
	let downloading = true;
	const sampler = (async () => {
		while (downloading) {
			peakKb = Math.max(peakKb, await server.rssKb());
			await sleep(100);
		}
	})();
	// The second workspace, with a task of its own, for the administrator's uploads.
	const otherWorkspace = await (
		await api(
			"/workspaces",
			{ method: "POST", body: JSON.stringify({ name: "RSS uploads" }) },
			cookie,
		)
	).json();
	const otherProject = await (
		await api(
			`/workspaces/${otherWorkspace.id}/projects`,
			{ method: "POST", body: JSON.stringify({ name: "Files", key: "FIL" }) },
			cookie,
		)
	).json();
	const otherTask = await (
		await api(
			"/tasks",
			{
				method: "POST",
				body: JSON.stringify({
					projectId: otherProject.id,
					title: "More files",
				}),
			},
			cookie,
		)
	).json();
	// Two uploads each: within a person's share and a workspace's.
	const uploaders = [
		{ taskId: task.id, cookie: cookies[0] },
		{ taskId: otherTask.id, cookie },
	];
	const uploadTo = (i) => {
		const who = uploaders[i % uploaders.length];
		return slowUpload(
			`${origin}/api/v1/tasks/${who.taskId}/attachments?name=more.bin`,
			who.cookie,
			origin,
			ATTACHMENT_BYTES,
		);
	};
	try {
		await Promise.all([
			...Array.from({ length: DOWNLOADS }, () =>
				slowDownload(url, cookie, ATTACHMENT_BYTES),
			),
			...Array.from({ length: UPLOADS }, (_, i) => uploadTo(i)),
		]);
	} finally {
		downloading = false;
		await sampler;
	}
	const rssKb = Math.max(peakKb, await server.rssKb());

	console.log(
		`Resident memory with ${open} open sockets and ${mcpClients.length} MCP sessions: ${mb(idleKb)}; after the upload and a forced GC: ${mb(afterUploadKb)}; peak during ${DOWNLOADS} simultaneous downloads of a ${(ATTACHMENT_BYTES / 1e6).toFixed(0)} MB attachment and ${UPLOADS} streamed uploads of the same size: ${mb(rssKb)} (limit ${mb(LIMIT_KB)})`,
	);

	// The peak resident memory while `work` runs, sampled every 100 ms.
	async function peakDuring(work) {
		let peak = await server.rssKb();
		let running = true;
		const sampler = (async () => {
			while (running) {
				peak = Math.max(peak, await server.rssKb());
				await sleep(100);
			}
		})();
		let result;
		try {
			result = await work();
		} finally {
			running = false;
			await sampler;
		}
		return { peakKb: Math.max(peak, await server.rssKb()), result };
	}

	// The 2 MB sign-in image, read slowly by 40 visitors at once (no session).
	const beforeBrandKb = await settle();
	const brand = await peakDuring(() =>
		Promise.all(
			Array.from({ length: LOGIN_IMAGE_READS }, () =>
				slowDownload(loginImageUrl, "", LOGIN_IMAGE_BYTES),
			),
		),
	);
	console.log(
		`${LOGIN_IMAGE_READS} simultaneous slow reads of the ${(LOGIN_IMAGE_BYTES / 1024 / 1024).toFixed(0)} MB sign-in image: before ${mb(beforeBrandKb)}, peak ${mb(brand.peakKb)}`,
	);

	// 10,000 tasks and 30,000 comments from a Jira CSV, uploaded and imported as the page does.
	const file = jiraCsv({
		tasks: IMPORT_TASKS,
		commentsPerTask: COMMENTS_PER_TASK,
		key: "BIG",
		name: "Large import",
	});
	const fileBytes = Buffer.byteLength(file);
	const beforeImportKb = await settle();
	const imported = await peakDuring(() =>
		importThroughApi({
			origin,
			cookie,
			workspaceId: workspace.id,
			source: "jira",
			fileName: "jira-10000.csv",
			body: file,
		}),
	);
	const result = imported.result.result;
	if (
		result.created !== IMPORT_TASKS ||
		result.comments !== IMPORT_TASKS * COMMENTS_PER_TASK
	)
		throw new Error(
			`The import wrote ${result.created} tasks and ${result.comments} comments.`,
		);
	console.log(
		`Import of a Jira CSV of ${(fileBytes / 1e6).toFixed(1)} MB (${IMPORT_TASKS} tasks, ${IMPORT_TASKS * COMMENTS_PER_TASK} comments): before ${mb(beforeImportKb)}, peak while it ran ${mb(imported.peakKb)}`,
	);

	// A Trello board of almost 25 MB, imported the same way.
	const board = trelloJson({ cards: TRELLO_CARDS, bytes: TRELLO_BYTES });
	const boardBytes = Buffer.byteLength(board);
	const beforeTrelloKb = await settle();
	const trello = await peakDuring(() =>
		importThroughApi({
			origin,
			cookie,
			workspaceId: workspace.id,
			source: "trello",
			fileName: "trello-25mb.json",
			body: board,
		}),
	);
	if (trello.result.result.created !== TRELLO_CARDS)
		throw new Error(
			`The Trello import wrote ${trello.result.result.created} tasks.`,
		);
	console.log(
		`Import of a Trello board of ${(boardBytes / 1e6).toFixed(1)} MB (${TRELLO_CARDS} cards): before ${mb(beforeTrelloKb)}, peak while it ran ${mb(trello.peakKb)}`,
	);

	// The workspace as JSON and as CSV, read slowly; the JSON holds every task and comment.
	const exportUrl = (format) =>
		`${origin}/api/v1/workspaces/${workspace.id}/export.${format}`;
	const beforeExportKb = await settle();
	const json = await peakDuring(() =>
		slowRead(exportUrl("json"), cookie, {
			pauseMs: EXPORT_PAUSE_MS,
			keep: true,
		}),
	);
	const doc = JSON.parse(json.result.text);
	const bigTasks = doc.tasks.filter((t) => t.ref.startsWith("BIG-"));
	const bigComments = bigTasks.reduce((n, t) => n + t.comments.length, 0);
	if (
		bigTasks.length !== IMPORT_TASKS ||
		bigComments !== IMPORT_TASKS * COMMENTS_PER_TASK
	)
		throw new Error(
			`The JSON export holds ${bigTasks.length} imported tasks and ${bigComments} comments.`,
		);
	const csv = await peakDuring(() =>
		slowRead(exportUrl("csv"), cookie, { pauseMs: EXPORT_PAUSE_MS }),
	);
	console.log(
		`Slow downloads of the workspace: JSON ${(json.result.bytes / 1e6).toFixed(1)} MB, peak ${mb(json.peakKb)}; CSV ${(csv.result.bytes / 1e6).toFixed(1)} MB, peak ${mb(csv.peakKb)} (before ${mb(beforeExportKb)})`,
	);

	// Three exports of the imported 10,000 tasks at once, each read slowly: two by the admin
	// and one by a member (a person may hold only EXPORTS_PER_PERSON downloads at once).
	const big = doc.projects.find((p) => p.key === "BIG");
	if (!big) throw new Error("The JSON export has no BIG project.");
	const beforeAtOnceKb = await settle();
	const formats = Array.from({ length: EXPORTS_AT_ONCE }, (_, i) =>
		i % 2 ? "csv" : "json",
	);
	const atOnce = await peakDuring(() =>
		Promise.all(
			formats.map((format, i) =>
				slowRead(
					`${origin}/api/v1/projects/${big.id}/export.${format}`,
					i < 2 ? cookie : cookies[0],
					{ pauseMs: EXPORT_PAUSE_MS },
				),
			),
		),
	);
	console.log(
		`${EXPORTS_AT_ONCE} simultaneous slow exports of the ${IMPORT_TASKS}-task project (${formats.join(", ")}; ${atOnce.result.map((r) => `${(r.bytes / 1e6).toFixed(1)} MB`).join(", ")}): before ${mb(beforeAtOnceKb)}, peak ${mb(atOnce.peakKb)}`,
	);

	const worstKb = Math.max(
		rssKb,
		brand.peakKb,
		imported.peakKb,
		trello.peakKb,
		json.peakKb,
		csv.peakKb,
		atOnce.peakKb,
	);
	console.log(
		`Highest peak: ${mb(worstKb)} (limit ${mb(LIMIT_KB)}), ${server.label}`,
	);
	const verdict = budgetVerdict({
		peakKb: worstKb,
		limitKb: LIMIT_KB,
		platform: process.platform,
		kind: target.kind,
	});
	if (verdict.note) console.log(verdict.note);
	if (verdict.fails) {
		console.error("The server is over the memory budget.");
		process.exitCode = 1;
	}
}

// Ctrl-C or a stop from outside: the server (and its container and volume) goes too.
for (const signal of ["SIGINT", "SIGTERM"])
	process.once(signal, async () => {
		closeAll(sockets);
		await server?.stop();
		await database?.stop();
		process.exit(130);
	});

try {
	await run();
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
} finally {
	closeAll(sockets);
	await closeSessions(mcpClients);
	await server?.stop();
	await database?.stop();
}
