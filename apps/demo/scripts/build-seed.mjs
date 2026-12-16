// `node apps/demo/scripts/build-seed.mjs [--out <dir>]`: the demo's two seeds,
// made by the real server (apps/server/dist/main.js, built first) and core in
// Node against a file SQLite, through the same HTTP API the app uses. Writes
// `<out>/seed/en.sqlite.gz`, `<out>/seed/es.sqlite.gz` (gzip: a host does not compress a binary
// file by itself; the worker inflates it) and `<out>/seed/seed.json`
// (when the seeds were made: the demo moves every date by the days since).
// Default <out>: apps/demo/dist. No password is hashed in the browser: the
// seed's people get theirs here, and the demo signs its owner in through core.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { PRODUCT } from "../../../scripts/product.mjs";
import { TEXT as EN } from "./seed-text.en.mjs";
import { TEXT as ES } from "./seed-text.es.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const serverEntry = join(root, "apps/server/dist/main.js");
const DAY = 24 * 60 * 60 * 1000;

const PEOPLE = {
	ana: { email: "ana@example.com" },
	bruno: { email: "bruno@example.com" },
};

/** Status index in a new project: 0 to do, 1 in progress, 2 in review, 3 done, 4 canceled. */
const TODO = 0;
const DOING = 1;
const REVIEW = 2;
const DONE = 3;

/**
 * [text key, status, priority, assignee, labels, due in days (or null), estimate, cycle, milestone].
 * The texts are in seed-text.<language>.mjs.
 */
const PROJECTS = [
	{
		key: "WEB",
		text: "web",
		color: "blue",
		icon: "code",
		cycles: true,
		tasks: [
			["t1", DOING, "high", "ana", ["design"], 3, 5, "now", "launch"],
			["t2", REVIEW, "medium", "bruno", ["content"], 2, 3, "now", "launch"],
			[
				"t3",
				TODO,
				"urgent",
				"bruno",
				["bug", "frontend"],
				1,
				2,
				"now",
				"launch",
			],
			["t4", TODO, "high", "agent", ["frontend"], 5, 3, "now", "launch"],
			["t5", DONE, "low", "agent", ["frontend"], null, 1, "before", null],
			["t6", DOING, "high", "bruno", ["frontend"], 4, 5, "now", "launch"],
			["t7", DONE, "medium", "ana", ["design"], null, 2, "before", null],
			["t8", TODO, "medium", "ana", ["design"], 9, 5, "next", "launch"],
			["t9", TODO, "medium", null, ["design", "research"], 8, 2, "next", null],
			["t10", REVIEW, "high", "ana", ["content"], 2, 2, "now", "launch"],
			["t11", TODO, "low", "agent", ["frontend"], null, 2, null, null],
			["t12", TODO, "medium", "bruno", ["research"], 10, 3, "next", null],
			[
				"t13",
				DOING,
				"medium",
				"bruno",
				["frontend", "content"],
				6,
				8,
				"now",
				"launch",
			],
			["t14", TODO, "low", null, ["frontend"], null, 1, null, null],
			[
				"t15",
				DONE,
				"low",
				"ana",
				["design", "content"],
				null,
				1,
				"before",
				null,
			],
			["t16", TODO, "medium", "agent", ["content"], 7, 2, "next", "launch"],
			["t17", DONE, "medium", "bruno", ["bug"], null, 1, "before", null],
			["t18", TODO, "low", "ana", ["content"], 14, 3, null, null],
			["t19", TODO, "medium", "agent", ["research"], 12, 2, "next", null],
			["t20", DONE, "low", "bruno", ["frontend"], null, 1, "before", null],
			["t21", TODO, "none", null, ["design"], null, null, null, null],
			["t22", TODO, "low", "ana", ["design"], 20, 2, null, null],
			["t23", REVIEW, "low", "bruno", ["content"], 1, 1, "now", null],
			["t24", TODO, "high", "ana", [], 12, 2, "next", "launch"],
		],
	},
	{
		key: "MKT",
		text: "mkt",
		color: "pink",
		icon: "megaphone",
		cycles: false,
		tasks: [
			["t1", DOING, "high", "bruno", ["content"], 4, null, null, "campaign"],
			["t2", TODO, "medium", "agent", ["content"], 6, null, null, "campaign"],
			["t3", REVIEW, "medium", "ana", ["content"], 3, null, null, null],
			["t4", DONE, "low", "ana", ["design"], null, null, null, "campaign"],
			[
				"t5",
				TODO,
				"high",
				"bruno",
				["design", "frontend"],
				8,
				null,
				null,
				"campaign",
			],
			["t6", DOING, "medium", "ana", ["research"], 5, null, null, null],
			["t7", TODO, "low", null, ["content"], null, null, null, null],
			["t8", TODO, "medium", "agent", ["content"], 9, null, null, "campaign"],
			["t9", DONE, "low", "agent", ["research"], null, null, null, null],
			["t10", TODO, "medium", "ana", ["content"], 15, null, null, null],
			["t11", TODO, "low", "bruno", ["content"], null, null, null, null],
			["t12", TODO, "medium", "agent", ["content"], 7, null, null, "campaign"],
			["t13", DONE, "none", "bruno", [], null, null, null, null],
			["t14", TODO, "none", null, ["research"], null, null, null, null],
			["t15", DOING, "high", "ana", ["design"], 3, null, null, "campaign"],
			["t16", TODO, "medium", "ana", ["content"], 18, null, null, null],
			["t17", DONE, "low", "agent", [], null, null, null, null],
			["t18", TODO, "medium", "bruno", ["content"], 13, null, null, "launch"],
		],
	},
	{
		key: "OPS",
		text: "ops",
		color: "teal",
		icon: "box",
		cycles: false,
		tasks: [
			["t1", TODO, "urgent", "ana", [], 2, null, null, null],
			["t2", DONE, "high", "ana", [], null, null, null, null],
			["t3", DOING, "medium", "agent", [], 1, null, null, null],
			["t4", TODO, "low", "bruno", [], null, null, null, null],
			["t5", REVIEW, "medium", "bruno", ["content"], 4, null, null, null],
			["t6", TODO, "medium", "agent", ["research"], 6, null, null, null],
			["t7", TODO, "low", "ana", [], 25, null, null, null],
			["t8", DONE, "medium", "ana", ["content"], null, null, null, null],
			["t9", TODO, "medium", "bruno", [], 3, null, null, null],
			["t10", TODO, "low", "agent", [], null, null, null, null],
			["t11", TODO, "none", null, [], null, null, null, null],
			["t12", DOING, "high", "ana", ["research"], 9, null, null, null],
			["t13", TODO, "medium", "bruno", [], 5, null, null, null],
			["t14", TODO, "high", "agent", [], 7, null, null, null],
			["t15", TODO, "low", null, [], null, null, null, null],
			["t16", DONE, "low", "bruno", [], null, null, null, null],
			["t17", TODO, "none", "ana", [], 11, null, null, null],
			["t18", TODO, "medium", "agent", ["content"], 8, null, null, null],
		],
	},
];

const LABELS = [
	["design", "violet"],
	["frontend", "blue"],
	["content", "amber"],
	["bug", "red"],
	["research", "teal"],
];

const MILESTONES = [
	["launch", 14],
	["campaign", 21],
];

/** [project, task, author, comment text]. */
const COMMENTS = [
	["WEB", "t1", "ana", "comment.1"],
	["WEB", "t1", "bruno", "comment.2"],
	["WEB", "t4", "bruno", "comment.3"],
	["MKT", "t1", "bruno", "comment.4"],
	["OPS", "t2", "ana", "comment.5"],
];

/** `YYYY-MM-DD`, `offset` days from `base` (UTC). */
const day = (base, offset) =>
	new Date(base + offset * DAY).toISOString().slice(0, 10);

function freePort() {
	return new Promise((ok, fail) => {
		const server = createServer();
		server.on("error", fail);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			server.close(() => ok(port));
		});
	});
}

/** One person's calls to the API, with their own session cookie. */
function client(base) {
	let cookie = "";
	async function call(method, path, body) {
		const res = await fetch(`${base}/api/v1${path}`, {
			method,
			headers: {
				origin: base,
				...(cookie ? { cookie } : {}),
				...(body === undefined ? {} : { "content-type": "application/json" }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		const set = res.headers.getSetCookie().map((c) => c.split(";")[0]);
		if (set.length > 0) cookie = set.join("; ");
		const text = await res.text();
		// The message only: a response may carry an invitation's token.
		if (!res.ok)
			throw new Error(
				`${method} ${path.replace(/by-token\/[^/]+/, "by-token/…")}: ${res.status} ${JSON.parse(text || "{}").error?.message ?? ""}`,
			);
		return text ? JSON.parse(text) : undefined;
	}
	return {
		get: (path) => call("GET", path),
		post: (path, body) => call("POST", path, body ?? {}),
		patch: (path, body) => call("PATCH", path, body),
	};
}

async function startServer(dataDir) {
	const port = await freePort();
	const base = `http://localhost:${port}`;
	const child = spawn(process.execPath, [serverEntry], {
		stdio: ["ignore", "ignore", "inherit"],
		env: {
			PATH: process.env.PATH ?? "",
			PORT: String(port),
			OCICAT_PUBLIC_URL: base,
			OCICAT_DATA_DIR: dataDir,
			OCICAT_DATABASE_URL: "",
			NODE_ENV: "production",
		},
	});
	const exited = new Promise((ok) => child.once("exit", ok));
	for (let i = 0; i < 200; i++) {
		try {
			const res = await fetch(`${base}/api/v1/health`);
			if (res.ok)
				return {
					base,
					stop: async () => {
						child.kill("SIGTERM");
						await exited;
					},
				};
		} catch {
			// not listening yet
		}
		if (child.exitCode !== null)
			throw new Error("the server stopped while starting");
		await new Promise((ok) => setTimeout(ok, 100));
	}
	child.kill("SIGKILL");
	throw new Error("the server did not start");
}

async function seedOne(language, T, base, now) {
	const password = randomBytes(18).toString("base64url");
	const ana = client(base);
	const { workspace } = await ana.post("/setup", {
		instanceName: PRODUCT.name,
		workspaceName: T.workspace,
		name: T.ana,
		email: PEOPLE.ana.email,
		password,
		locale: language,
	});
	const ws = workspace.slug;

	const invited = await ana.post(`/workspaces/${ws}/invitations`, {
		email: PEOPLE.bruno.email,
		role: "member",
	});
	// The demo server has no mail: the link comes back (a mailed one would not).
	if (!invited.url) throw new Error("the invitation was mailed: no link");
	const bruno = client(base);
	await bruno.post(
		`/invitations/by-token/${invited.url.split("/").pop()}/accept`,
		{
			name: T.bruno,
			password: randomBytes(18).toString("base64url"),
			locale: language,
		},
	);
	const brunoId = (await bruno.get("/auth/me")).user.id;
	const anaId = (await ana.get("/auth/me")).user.id;

	const labels = {};
	for (const [key, color] of LABELS)
		labels[key] = (
			await ana.post(`/workspaces/${ws}/labels`, {
				name: T[`label.${key}`],
				color,
			})
		).id;
	const milestones = {};
	for (const [key, offset] of MILESTONES)
		milestones[key] = (
			await ana.post(`/workspaces/${ws}/milestones`, {
				name: T[`milestone.${key}`],
				description: T[`milestone.${key}.description`],
				targetDate: day(now, offset),
			})
		).id;

	const projects = {};
	for (const project of PROJECTS) {
		const made = await ana.post(`/workspaces/${ws}/projects`, {
			name: T[`${project.text}.name`],
			key: project.key,
			color: project.color,
			icon: project.icon,
			description: T[`${project.text}.description`],
		});
		projects[project.key] = {
			id: made.id,
			statusIds: made.statuses.map((s) => s.id),
			tasks: {},
		};
	}
	// The agent works on every project; it is created once they exist.
	const agent = await ana.post(`/workspaces/${ws}/agents`, {
		name: T.agent,
		avatarColor: "indigo",
		projectIds: Object.values(projects).map((p) => p.id),
	});
	const who = { ana: anaId, bruno: brunoId, agent: agent.id };

	for (const project of PROJECTS) {
		const { id, statusIds, tasks } = projects[project.key];
		const cycles = {};
		if (project.cycles) {
			await ana.patch(`/projects/${id}`, {
				cyclesEnabled: true,
				cycleWeeks: 2,
			});
			for (const [key, from, to] of [
				["before", -21, -8],
				["now", -7, 6],
				["next", 7, 20],
			])
				cycles[key] = (
					await ana.post(`/projects/${id}/cycles`, {
						startDate: day(now, from),
						endDate: day(now, to),
					})
				).id;
		}
		for (const [
			key,
			status,
			priority,
			assignee,
			labelKeys,
			due,
			estimate,
			cycle,
			milestone,
		] of project.tasks) {
			const textKey = `${project.text}.${key}`;
			const made = await ana.post("/tasks", {
				projectId: id,
				title: T[textKey],
				description: T[`${textKey}.description`] ?? "",
				statusId: statusIds[status],
				priority,
				assigneeIds: assignee ? [who[assignee]] : [],
				labelIds: labelKeys.map((k) => labels[k]),
				...(due === null ? {} : { dueDate: day(now, due) }),
				...(estimate === null ? {} : { estimate }),
				...(cycle ? { cycleId: cycles[cycle] } : {}),
				...(milestone ? { milestoneId: milestones[milestone] } : {}),
			});
			tasks[key] = made.id;
		}
	}
	for (const [projectKey, taskKey, author, textKey] of COMMENTS) {
		const as = author === "ana" ? ana : bruno;
		await as.post(`/tasks/${projects[projectKey].tasks[taskKey]}/comments`, {
			body: T[textKey],
		});
	}
	// The seed carries no session: the demo signs its owner in when it opens.
	await ana.post("/auth/logout");
	await bruno.post("/auth/logout");
}

/** A compact copy of the database file, in rollback-journal mode, without the WAL. */
async function compactCopy(from, to) {
	// node:sqlite announces itself as experimental on stderr; nothing else is said there.
	process.removeAllListeners("warning");
	const { DatabaseSync } = await import("node:sqlite");
	const db = new DatabaseSync(from);
	try {
		// The seed's server sends no mail, so nobody could verify an address; a
		// studio in use has verified ones, and only those are mailed a notice.
		db.exec(
			"UPDATE users SET email_verified_at = created_at WHERE kind = 'person'",
		);
		db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
		db.exec(`VACUUM INTO '${to.replaceAll("'", "''")}'`);
	} finally {
		db.close();
	}
	const copy = new DatabaseSync(to);
	try {
		copy.exec("PRAGMA journal_mode = DELETE");
	} finally {
		copy.close();
	}
}

export async function buildSeeds(outDir) {
	if (!existsSync(serverEntry))
		throw new Error(
			`${serverEntry} is missing: build the server first (pnpm --filter @ocicat/server build).`,
		);
	const seedDir = join(outDir, "seed");
	mkdirSync(seedDir, { recursive: true });
	// Whole days: the demo moves the seed by whole days since this instant.
	const now = Date.now();
	for (const [language, T] of [
		["en", EN],
		["es", ES],
	]) {
		const work = mkdtempSync(join(tmpdir(), `${PRODUCT.slug}-demo-seed-`));
		try {
			const server = await startServer(work);
			try {
				await seedOne(language, T, server.base, now);
			} finally {
				await server.stop();
			}
			const plain = join(work, "seed.sqlite");
			await compactCopy(join(work, "ocicat.db"), plain);
			writeFileSync(
				join(seedDir, `${language}.sqlite.gz`),
				gzipSync(readFileSync(plain), { level: 9 }),
			);
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	}
	writeFileSync(
		join(seedDir, "seed.json"),
		`${JSON.stringify({ builtAt: now })}\n`,
	);
	return seedDir;
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	const at = process.argv.indexOf("--out");
	const out = at >= 0 ? resolve(process.argv[at + 1]) : join(here, "../dist");
	const dir = await buildSeeds(out);
	for (const file of ["en.sqlite.gz", "es.sqlite.gz"])
		console.log(
			`${join(dir, file)}: ${readFileSync(join(dir, file)).byteLength} bytes`,
		);
}
