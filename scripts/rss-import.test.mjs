import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import {
	importThroughApi,
	jiraCsv,
	slowRead,
	trelloJson,
} from "./rss-import.mjs";

/** RFC 4180 rows (quoted cells with commas, quotes and line breaks). */
function parseCsv(text) {
	const rows = [];
	let row = [];
	let cell = "";
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (quoted) {
			if (c === '"' && text[i + 1] === '"') {
				cell += '"';
				i++;
			} else if (c === '"') quoted = false;
			else cell += c;
		} else if (c === '"') quoted = true;
		else if (c === ",") {
			row.push(cell);
			cell = "";
		} else if (c === "\r" && text[i + 1] === "\n") {
			row.push(cell);
			rows.push(row);
			row = [];
			cell = "";
			i++;
		} else cell += c;
	}
	return rows;
}

test("jiraCsv writes one row per task with its comments in Jira's own shape", () => {
	const rows = parseCsv(
		jiraCsv({ tasks: 120, commentsPerTask: 3, key: "ABC" }),
	);
	const [header, ...tasks] = rows;
	assert.equal(tasks.length, 120);
	assert.equal(header.filter((h) => h === "Comment").length, 3);
	for (const row of tasks) assert.equal(row.length, header.length);
	const col = (name) => header.indexOf(name);
	const comments = tasks.flatMap((row) =>
		header.flatMap((h, i) => (h === "Comment" ? [row[i]] : [])),
	);
	assert.equal(comments.length, 360);
	for (const c of comments)
		assert.match(
			c,
			/^\d\d\/[A-Z][a-z]{2}\/\d\d (1[0-2]|[1-9]):\d\d (AM|PM);557058:rss-\d;Comentario /,
		);
	// The first task is an epic; the ones after it name it as their parent.
	assert.equal(tasks[0][col("Issue Type")], "Epic");
	assert.equal(tasks[0][col("Parent")], "");
	assert.equal(tasks[1][col("Parent")], "ABC-1");
	assert.equal(tasks[50][col("Issue Type")], "Epic");
	assert.equal(tasks[51][col("Parent")], "ABC-51");
	// Cells keep their commas, quotes and line breaks.
	assert.match(tasks[0][col("Description")], /"comillas"\.\nSegunda línea/);
	assert.equal(tasks[0][col("Created")], "01/Jan/24 9:01 AM");
});

test("jiraCsv writes noon and midnight on Jira's 12-hour clock", () => {
	// Task 180 is created at 12:00 (180 minutes after 9:00); its third comment 15 hours later.
	const [header, ...tasks] = parseCsv(
		jiraCsv({ tasks: 180, commentsPerTask: 15 }),
	);
	const row = tasks[179];
	assert.equal(row[header.indexOf("Created")], "01/Jan/24 12:00 PM");
	const comments = header.flatMap((h, i) => (h === "Comment" ? [row[i]] : []));
	assert.match(comments[11], /^02\/Jan\/24 12:00 AM;/);
});

test("trelloJson fills a board export up to the size asked, with lists, checklists and comments", () => {
	const bytes = 3_000_000;
	const text = trelloJson({ cards: 2000, bytes });
	const size = Buffer.byteLength(text);
	assert.ok(size <= bytes, `${size} > ${bytes}`);
	assert.ok(size > bytes * 0.97, `${size} is far below ${bytes}`);
	const board = JSON.parse(text);
	assert.equal(board.cards.length, 2000);
	assert.equal(new Set(board.cards.map((c) => c.id)).size, 2000);
	for (const card of board.cards) {
		assert.match(card.id, /^[0-9a-f]{24}$/);
		assert.ok(board.lists.some((l) => l.id === card.idList));
	}
	// Trello's export holds at most 1,000 actions: comments on the newest cards.
	const comments = board.actions.filter((a) => a.type === "commentCard");
	assert.equal(comments.length, 1000);
	assert.ok(
		comments.every((a) => board.cards.some((c) => c.id === a.data.card.id)),
	);
	assert.ok(board.checklists.length > 0);
	assert.ok(board.checklists.every((c) => c.checkItems.length > 0));
});

/** A fake of the import routes: upload → read → ready → start → running → done. */
async function fakeImports({ fail = false } = {}) {
	const seen = [];
	let polls = 0;
	let started = null;
	const preview = {
		projects: [{ externalId: "BIG", name: "Grande", key: "BIG", taskCount: 2 }],
		statuses: [
			{
				projectExternalId: "BIG",
				externalId: "To Do",
				name: "To Do",
				category: "unstarted",
			},
		],
		people: [{ externalId: "p1", name: "P", email: null, memberId: "u1" }],
		warnings: [],
	};
	const http = createServer(async (req, res) => {
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const body = Buffer.concat(chunks).toString();
		seen.push({ method: req.method, url: req.url, headers: req.headers, body });
		const send = (status, value) => {
			res.writeHead(status, { "content-type": "application/json" });
			res.end(JSON.stringify(value));
		};
		if (
			req.method === "POST" &&
			req.url.startsWith("/api/v1/workspaces/ws1/imports")
		)
			return send(201, { id: "imp1", state: "uploaded" });
		if (req.method === "POST" && req.url === "/api/v1/imports/imp1/start") {
			started = JSON.parse(body);
			return send(200, { id: "imp1", state: "queued" });
		}
		if (req.method === "GET" && req.url === "/api/v1/imports/imp1") {
			polls++;
			if (!started)
				return send(200, {
					id: "imp1",
					state: polls < 2 ? "uploaded" : "ready",
					preview,
				});
			if (fail) return send(200, { id: "imp1", state: "failed", error: "No" });
			return send(200, {
				id: "imp1",
				state: polls < 5 ? "running" : "done",
				result: { created: 2 },
			});
		}
		send(404, {});
	});
	await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
	return {
		origin: `http://127.0.0.1:${http.address().port}`,
		seen,
		started: () => started,
		close: () => new Promise((resolve) => http.close(resolve)),
	};
}

test("importThroughApi uploads, starts the review as proposed and waits until it is done", async () => {
	const fake = await fakeImports();
	try {
		const job = await importThroughApi({
			origin: fake.origin,
			cookie: "pulso_session=abc",
			workspaceId: "ws1",
			source: "jira",
			fileName: "big file.csv",
			body: "a,b\r\n",
			pollMs: 1,
		});
		assert.equal(job.state, "done");
		const upload = fake.seen[0];
		assert.equal(
			upload.url,
			"/api/v1/workspaces/ws1/imports?source=jira&name=big%20file.csv",
		);
		assert.equal(upload.body, "a,b\r\n");
		for (const r of fake.seen) {
			assert.equal(r.headers.cookie, "pulso_session=abc");
			assert.equal(r.headers.origin, fake.origin);
		}
		assert.deepEqual(fake.started(), {
			projects: [{ externalId: "BIG", key: "BIG", name: "Grande" }],
			statuses: [
				{
					projectExternalId: "BIG",
					externalId: "To Do",
					category: "unstarted",
				},
			],
			people: [{ externalId: "p1", memberId: "u1" }],
		});
	} finally {
		await fake.close();
	}
});

test("importThroughApi throws when the import fails", async () => {
	const fake = await fakeImports({ fail: true });
	try {
		await assert.rejects(
			importThroughApi({
				origin: fake.origin,
				cookie: "c=1",
				workspaceId: "ws1",
				source: "jira",
				fileName: "x.csv",
				body: "x",
				pollMs: 1,
			}),
			/ended failed: No/,
		);
	} finally {
		await fake.close();
	}
});

test("slowRead counts every byte and keeps the text when asked", async () => {
	const http = createServer((req, res) => {
		assert.equal(req.headers.cookie, "c=1");
		res.writeHead(200, { "content-type": "text/plain" });
		for (let i = 0; i < 50; i++) res.write("ñandú,".repeat(1000));
		res.end();
	});
	await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
	try {
		const url = `http://127.0.0.1:${http.address().port}/`;
		const { bytes, text } = await slowRead(url, "c=1", {
			pauseMs: 0,
			keep: true,
		});
		assert.equal(text, "ñandú,".repeat(50_000));
		assert.equal(bytes, Buffer.byteLength(text));
		assert.equal((await slowRead(url, "c=1", { pauseMs: 0 })).text, "");
	} finally {
		await new Promise((resolve) => http.close(resolve));
	}
});
