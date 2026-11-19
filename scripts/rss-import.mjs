// Import and export helpers for `check:rss` (and the import budget of `check:perf`): a Jira
// "Export Excel CSV (all fields)" of any size, the import of a file through the API the way the
// Import page does it (upload, review accepted as proposed, start, wait), and a slow reader for
// the export downloads.
import { setTimeout as sleep } from "node:timers/promises";

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const STATUSES = [
	{ name: "To Do", category: "To Do" },
	{ name: "In Progress", category: "In Progress" },
	{ name: "Done", category: "Done" },
];
const TYPES = ["Task", "Story", "Bug"];
const PRIORITIES = ["Highest", "High", "Medium", "Low", "Lowest"];
const PEOPLE = Array.from({ length: 5 }, (_, i) => ({
	name: `Persona ${i + 1}`,
	id: `557058:rss-${i + 1}`,
}));
/** One epic every this many tasks; the tasks after it name it as their parent. */
const EPIC_EVERY = 50;

/** A Jira date as its CSV writes it: `15/Jan/24 2:00 PM`. */
function jiraDate(ms) {
	const d = new Date(ms);
	const hour = d.getUTCHours();
	const h12 = hour % 12 === 0 ? 12 : hour % 12;
	const pad = (n) => String(n).padStart(2, "0");
	return `${pad(d.getUTCDate())}/${MONTHS[d.getUTCMonth()]}/${pad(d.getUTCFullYear() % 100)} ${h12}:${pad(d.getUTCMinutes())} ${hour < 12 ? "AM" : "PM"}`;
}

/** A CSV cell (RFC 4180): quoted when it holds a comma, a quote or a line break. */
const cell = (value) =>
	/[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

/**
 * A Jira CSV of one project with `tasks` issues, each with `commentsPerTask` comments (the
 * `Comment` column repeated, `date;account;text`). Cells carry commas, quotes and line breaks,
 * like a real export. Returns the whole file as a string.
 */
export function jiraCsv({
	tasks,
	commentsPerTask = 0,
	key = "BIG",
	name = "Proyecto grande",
}) {
	const header = [
		"Summary",
		"Issue key",
		"Issue id",
		"Issue Type",
		"Status",
		"Project key",
		"Project name",
		"Priority",
		"Assignee",
		"Assignee Id",
		"Reporter",
		"Reporter Id",
		"Created",
		"Resolved",
		"Labels",
		"Labels",
		"Description",
		"Custom field (Story Points)",
		"Parent",
		"Status Category",
		...Array.from({ length: commentsPerTask }, () => "Comment"),
	];
	const start = Date.UTC(2024, 0, 1, 9, 0);
	const lines = [header.join(",")];
	for (let n = 1; n <= tasks; n++) {
		const epic = n % EPIC_EVERY === 1;
		const status = STATUSES[n % STATUSES.length];
		const person = PEOPLE[n % PEOPLE.length];
		const reporter = PEOPLE[(n + 1) % PEOPLE.length];
		const created = start + n * 60_000;
		const parent = epic ? "" : `${key}-${n - ((n - 1) % EPIC_EVERY)}`;
		const comments = Array.from({ length: commentsPerTask }, (_, c) => {
			const by = PEOPLE[(n + c) % PEOPLE.length];
			return `${jiraDate(created + (c + 1) * 3_600_000)};${by.id};Comentario ${c + 1} de la tarea ${n}, con una coma y "comillas".`;
		});
		const row = [
			epic ? `Épica ${n}` : `Tarea ${n}: revisar el flujo de pago`,
			`${key}-${n}`,
			String(100_000 + n),
			epic ? "Epic" : TYPES[n % TYPES.length],
			status.name,
			key,
			name,
			PRIORITIES[n % PRIORITIES.length],
			person.name,
			person.id,
			reporter.name,
			reporter.id,
			jiraDate(created),
			status.name === "Done" ? jiraDate(created + 86_400_000) : "",
			n % 2 ? "frontend" : "backend",
			n % 3 ? "" : "pagos",
			`Descripción de la tarea ${n}, con "comillas".\nSegunda línea del texto, para que pese como una de verdad.`,
			String(n % 8),
			parent,
			status.category,
			...comments,
		];
		lines.push(row.map(cell).join(","));
	}
	return `${lines.join("\r\n")}\r\n`;
}

/**
 * A Trello board export (JSON) with `cards` cards, filled up to about `bytes` (never over) by
 * the cards' descriptions: five lists (one closed), members, labels, a checklist every tenth
 * card and, as Trello's export holds at most 1,000 actions, 1,000 comments on the newest cards.
 */
export function trelloJson({ cards, bytes, name = "Tablero grande" }) {
	const hex = (n, width = 24) => n.toString(16).padStart(width, "0");
	// An ObjectId: its first 8 hex digits are the creation time in seconds.
	const objectId = (seconds, n) => `${hex(seconds, 8)}${hex(n, 16)}`;
	const start = Date.UTC(2024, 0, 1) / 1000;
	const lists = ["Por hacer", "Haciendo", "Revisión", "Hecho", "Viejas"].map(
		(listName, i) => ({
			id: objectId(start, 0x100 + i),
			name: listName,
			closed: i === 4,
			pos: (i + 1) * 16384,
		}),
	);
	const members = PEOPLE.map((p, i) => ({
		id: objectId(start, 0x200 + i),
		fullName: p.name,
		username: `persona${i + 1}`,
	}));
	const labels = ["Diseño", "Backend", "Urgente"].map((labelName, i) => ({
		id: objectId(start, 0x300 + i),
		name: labelName,
		color: ["purple", "blue", "red"][i],
	}));
	const board = {
		id: objectId(start, 1),
		name,
		desc: "Tablero de prueba",
		closed: false,
		labels,
		lists,
		members,
		cards: [],
		checklists: [],
		actions: [],
	};
	for (let n = 1; n <= cards; n++) {
		const id = objectId(start + n * 60, 0x10000 + n);
		const label = labels[n % labels.length];
		board.cards.push({
			id,
			idShort: n,
			shortUrl: `https://trello.com/c/${hex(n, 8)}`,
			name: `Tarjeta ${n}: preparar la versión`,
			desc: "",
			closed: n % 50 === 0,
			idList: lists[n % lists.length].id,
			idMembers: [members[n % members.length].id],
			idLabels: [label.id],
			labels: [label],
			due: n % 7 ? null : new Date((start + n * 3600) * 1000).toISOString(),
			dateLastActivity: new Date((start + n * 120) * 1000).toISOString(),
		});
		if (n % 10 === 0)
			board.checklists.push({
				id: objectId(start + n * 60, 0x400000 + n),
				idCard: id,
				name: "Pasos",
				pos: 1,
				checkItems: ["Revisar", "Probar", "Publicar"].map((item, i) => ({
					id: objectId(start + n * 60, 0x800000 + n * 4 + i),
					name: item,
					state: i === 0 ? "complete" : "incomplete",
					pos: i + 1,
				})),
			});
	}
	const commented = board.cards.slice(-1000);
	commented.forEach((card, i) => {
		const by = members[i % members.length];
		board.actions.push({
			id: objectId(start + cards * 60 + i, 0xc00000 + i),
			type: "commentCard",
			date: new Date((start + cards * 60 + i * 60) * 1000).toISOString(),
			idMemberCreator: by.id,
			memberCreator: { id: by.id, fullName: by.fullName },
			data: {
				card: { id: card.id },
				text: `Comentario ${i + 1}, con "comillas".`,
			},
		});
	});
	// What is left of `bytes` goes to the descriptions, a share each (ASCII: one byte a character).
	const bare = Buffer.byteLength(JSON.stringify(board));
	const share = Math.max(0, Math.floor((bytes - bare) / cards));
	const filler = "Texto de la tarjeta, con detalles del trabajo. ";
	const desc = filler
		.repeat(Math.ceil(share / filler.length) + 1)
		.slice(0, share);
	for (const card of board.cards) card.desc = desc;
	return JSON.stringify(board);
}

/**
 * Imports `body` into the workspace through the API as an admin with a browser session does:
 * upload, wait for the review, start it with the projects, statuses and people as proposed,
 * and wait until it is done. Returns the job.
 */
export async function importThroughApi({
	origin,
	cookie,
	workspaceId,
	source,
	fileName,
	body,
	pollMs = 250,
	timeoutMs = 600_000,
}) {
	const api = async (path, init = {}) => {
		const res = await fetch(`${origin}/api/v1${path}`, {
			...init,
			headers: { origin, cookie, ...init.headers },
		});
		const text = await res.text();
		if (!res.ok) throw new Error(`${path} failed with ${res.status}: ${text}`);
		return JSON.parse(text);
	};
	const uploaded = await api(
		`/workspaces/${workspaceId}/imports?source=${source}&name=${encodeURIComponent(fileName)}`,
		{
			method: "POST",
			headers: { "content-type": "application/octet-stream" },
			body,
		},
	);
	const deadline = Date.now() + timeoutMs;
	const until = async (done) => {
		for (;;) {
			const job = await api(`/imports/${uploaded.id}`);
			if (job.state === "failed" || job.state === "cancelled")
				throw new Error(`The import ended ${job.state}: ${job.error ?? ""}`);
			if (done(job)) return job;
			if (Date.now() > deadline)
				throw new Error(
					`The import is still ${job.state} after ${timeoutMs} ms.`,
				);
			await sleep(pollMs);
		}
	};
	const ready = await until((job) => job.state === "ready");
	const preview = ready.preview;
	await api(`/imports/${uploaded.id}/start`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			projects: preview.projects.map((p) => ({
				externalId: p.externalId,
				key: p.key,
				name: p.name,
			})),
			statuses: preview.statuses.map((s) => ({
				projectExternalId: s.projectExternalId,
				externalId: s.externalId,
				category: s.category,
			})),
			people: preview.people.map((p) => ({
				externalId: p.externalId,
				memberId: p.memberId,
			})),
		}),
	});
	return until((job) => job.state === "done");
}

/**
 * Downloads `url` with the session `cookie`, pausing `pauseMs` after every chunk so the server
 * has to hold back. Returns the number of bytes and, with `keep`, the text.
 */
export async function slowRead(
	url,
	cookie,
	{ pauseMs = 10, keep = false } = {},
) {
	const res = await fetch(url, { headers: { cookie } });
	if (!res.ok) throw new Error(`Download failed with status ${res.status}.`);
	const decoder = new TextDecoder();
	let bytes = 0;
	let text = "";
	for await (const chunk of res.body) {
		bytes += chunk.byteLength;
		if (keep) text += decoder.decode(chunk, { stream: true });
		await sleep(pauseMs);
	}
	if (keep) text += decoder.decode();
	return { bytes, text };
}
