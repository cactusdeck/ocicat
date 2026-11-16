// Fails when the server uses more than 300 MB of resident memory with 200 realtime sockets
// open (20 people x 10 connections, the per-person limit), 20 MCP sessions after a few requests, and
// 40 slow simultaneous downloads of a 25 MB attachment while 4 uploads of 25 MB stream in at the
// same time (peak resident memory while they run).
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { closeSessions, openSessions } from "./rss-mcp.mjs";
import { closeAll, countOpen, openWatchers } from "./rss-sockets.mjs";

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
// Uploads at once: the server's limit (MAX_CONCURRENT_UPLOADS).
const UPLOADS = 4;
// Upload bodies go out in chunks of this size, with this pause between them, and without
// Content-Length: the server has to take them as they come.
const UPLOAD_CHUNK_BYTES = 64 * 1024;
const WRITER_PAUSE_MS = 8;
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
let sockets = [];
let mcpClients = [];

const rssKbOf = (pid) => {
	const ps = spawnSync("ps", ["-o", "rss=", "-p", String(pid)], {
		encoding: "utf8",
	});
	const kb = Number.parseInt(ps.stdout.trim(), 10);
	if (!Number.isFinite(kb))
		throw new Error("Could not read the process memory.");
	return kb;
};

// Forces a collection and waits until the resident size stops moving (two
// samples within 5 MB), for at most ~10 s.
async function settle(pid) {
	let last = rssKbOf(pid);
	for (let i = 0; i < 20; i++) {
		process.kill(pid, "SIGUSR2");
		await sleep(500);
		const now = rssKbOf(pid);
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

async function run() {
	const port = await freePort();
	const origin = `http://localhost:${port}`;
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
				PORT: String(port),
				PULSO_PUBLIC_URL: origin,
				PULSO_DATA_DIR: dataDir,
				PULSO_WEB_DIR: join(root, "apps/web/dist"),
			},
		},
	);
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

	const idleKb = rssKbOf(child.pid);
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
	const afterUploadKb = await settle(child.pid);
	let peakKb = afterUploadKb;
	let downloading = true;
	const sampler = (async () => {
		while (downloading) {
			peakKb = Math.max(peakKb, rssKbOf(child.pid));
			await sleep(100);
		}
	})();
	const uploadUrl = `${origin}/api/v1/tasks/${task.id}/attachments?name=more.bin`;
	try {
		await Promise.all([
			...Array.from({ length: DOWNLOADS }, () =>
				slowDownload(url, cookie, ATTACHMENT_BYTES),
			),
			...Array.from({ length: UPLOADS }, () =>
				slowUpload(uploadUrl, cookie, origin, ATTACHMENT_BYTES),
			),
		]);
	} finally {
		downloading = false;
		await sampler;
	}
	const rssKb = Math.max(peakKb, rssKbOf(child.pid));

	console.log(
		`Resident memory with ${open} open sockets and ${mcpClients.length} MCP sessions: ${mb(idleKb)}; after the upload and a forced GC: ${mb(afterUploadKb)}; peak during ${DOWNLOADS} simultaneous downloads of a ${(ATTACHMENT_BYTES / 1e6).toFixed(0)} MB attachment and ${UPLOADS} streamed uploads of the same size: ${mb(rssKb)} (limit ${mb(LIMIT_KB)})`,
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
	closeAll(sockets);
	await closeSessions(mcpClients);
	if (child && !exited) child.kill("SIGKILL");
	rmSync(dataDir, { recursive: true, force: true });
}
