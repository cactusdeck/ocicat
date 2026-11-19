import type { StatusCategory } from "@cactusdeck/pulso-shared";
import {
	assignProjectKeys,
	categoryFromName,
	DateReader,
	type ImportBundle,
	type ImportComment,
	type ImportStatus,
	type ImportTask,
	ImportWarnings,
	notFromSource,
	oldestFirst,
	PeopleBook,
	TaskLimit,
	withAttachments,
} from "./model";

/** The status that takes archived cards and the cards of archived lists. */
export const TRELLO_ARCHIVED_STATUS = "trello:archived";
/** Trello's board export holds at most this many actions (the newest). */
const TRELLO_ACTIONS_CAP = 1000;

/**
 * A Trello board's JSON export (Menu → Print, export and share → Export as
 * JSON). Open lists become statuses in board order; a closed card or a card of
 * a closed list goes to an "Archivadas" status suggested as canceled.
 * Checklists are appended to the description; `commentCard` actions become
 * comments. Members carry no email. Fields of an unexpected type are ignored.
 */
export async function readTrello(json: string): Promise<ImportBundle> {
	let board: unknown;
	try {
		board = JSON.parse(json);
	} catch {
		throw notFromSource("trello");
	}
	if (
		!isRecord(board) ||
		!Array.isArray(board.cards) ||
		!Array.isArray(board.lists)
	)
		throw notFromSource("trello");

	const warnings = new ImportWarnings();
	const dates = new DateReader(warnings);
	const limit = new TaskLimit();
	for (const _ of board.cards) limit.take();
	limit.check();

	const people = new PeopleBook();
	for (const m of records(board.members))
		if (str(m.id)) people.note(str(m.id), str(m.fullName) || str(m.username));

	// Lists: open ones are statuses in board order; closed ones send their cards to "Archivadas".
	const lists = records(board.lists)
		.filter((l) => str(l.id))
		.map((l, i) => ({ l, i }))
		.sort((a, b) => num(a.l.pos, a.i) - num(b.l.pos, b.i) || a.i - b.i)
		.map(({ l }) => l);
	const openLists = new Map<string, ImportStatus>();
	const closedLists = new Set<string>();
	for (const l of lists) {
		const id = str(l.id);
		if (l.closed === true) closedLists.add(id);
		else {
			const name = str(l.name) || id;
			openLists.set(id, {
				externalId: id,
				name,
				suggestedCategory: categoryFromName(name) ?? "unstarted",
			});
		}
	}

	const checklists = new Map<string, Record<string, unknown>[]>();
	for (const c of records(board.checklists)) {
		const card = str(c.idCard);
		if (!card) continue;
		const list = checklists.get(card) ?? [];
		list.push(c);
		checklists.set(card, list);
	}

	const actions = Array.isArray(board.actions) ? board.actions : [];
	if (actions.length >= TRELLO_ACTIONS_CAP)
		warnings.add("comments_may_be_missing");
	const comments = new Map<string, ImportComment[]>();
	for (const a of records(actions)) {
		if (a.type !== "commentCard" || !isRecord(a.data)) continue;
		const card = isRecord(a.data.card) ? str(a.data.card.id) : "";
		if (!card) continue;
		const author = str(a.idMemberCreator) || null;
		const creator = isRecord(a.memberCreator) ? a.memberCreator : {};
		if (author)
			people.note(author, str(creator.fullName) || str(creator.username));
		const list = comments.get(card) ?? [];
		list.push({
			authorExternalId: author,
			authorName: null,
			createdAt: dates.instant(str(a.date)),
			body: str(a.data.text),
		});
		comments.set(card, list);
	}

	let archivedUsed = false;
	const tasks: ImportTask[] = [];
	const seen = new Set<string>();
	for (const card of records(board.cards)) {
		const id = str(card.id);
		if (!id) continue;
		if (seen.has(id)) {
			warnings.add("duplicate_task");
			continue;
		}
		seen.add(id);
		const listId = str(card.idList);
		const list = openLists.get(listId);
		if (!list && !closedLists.has(listId)) {
			warnings.add("orphan_card");
			continue;
		}
		const archived = card.closed === true || !list;
		if (archived) archivedUsed = true;
		const status = archived ? null : list;

		const members = strings(card.idMembers);
		if (members.length > 1) warnings.add("extra_assignees");
		const assignee = members[0] ?? null;
		if (assignee) people.note(assignee, null);

		const attachments = records(card.attachments)
			.filter((a) => str(a.url))
			.map((a) => ({ name: str(a.name) || str(a.url), url: str(a.url) }));
		if (attachments.length > 0) warnings.add("attachments_as_links");

		const lastActivity = dates.instant(str(card.dateLastActivity));
		const finished = archived || status?.suggestedCategory === "done";
		tasks.push({
			externalId: id,
			externalRef: str(card.shortUrl) || str(card.url) || null,
			title: str(card.name),
			description: withAttachments(
				withChecklists(str(card.desc), checklists.get(id) ?? []),
				attachments,
			),
			type: "task",
			priority: "none",
			statusExternalId: status ? status.externalId : TRELLO_ARCHIVED_STATUS,
			labels: records(card.labels)
				.map((l) => str(l.name) || str(l.color))
				.filter((l) => l !== ""),
			assigneeExternalId: assignee,
			parentExternalId: null,
			dueDate: dates.day(str(card.due)),
			estimate: null,
			createdAt: objectIdTime(id),
			completedAt: finished ? lastActivity : null,
			comments: oldestFirst(comments.get(id) ?? []),
		});
	}

	for (const task of tasks)
		for (const c of task.comments)
			if (c.authorExternalId) c.authorName = people.nameOf(c.authorExternalId);

	const statuses = [...openLists.values()];
	if (archivedUsed)
		statuses.push({
			externalId: TRELLO_ARCHIVED_STATUS,
			name: "Archivadas",
			suggestedCategory: "canceled" satisfies StatusCategory,
		});
	const name = str(board.name) || "Trello";
	const [key = ""] = assignProjectKeys([{ name, preferred: null }]);
	return {
		source: "trello",
		projects: [
			{
				externalId: str(board.id) || "trello",
				name,
				suggestedKey: key,
				statuses,
				tasks,
			},
		],
		people: people.list(),
		warnings: warnings.list(),
	};
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

function records(v: unknown): Record<string, unknown>[] {
	return Array.isArray(v) ? v.filter(isRecord) : [];
}

function str(v: unknown): string {
	return typeof v === "string" ? v.trim() : "";
}

function strings(v: unknown): string[] {
	return Array.isArray(v)
		? v.filter((x): x is string => typeof x === "string" && x.trim() !== "")
		: [];
}

function num(v: unknown, fallback: number): number {
	return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/** A Trello id is a MongoDB ObjectId: its first 8 hex digits are the creation time in seconds. */
function objectIdTime(id: string): string | null {
	if (!/^[0-9a-f]{24}$/i.test(id)) return null;
	return new Date(Number.parseInt(id.slice(0, 8), 16) * 1000).toISOString();
}

/** The card's description followed by each checklist as a Markdown task list. */
function withChecklists(
	desc: string,
	checklists: Record<string, unknown>[],
): string | null {
	const ordered = [...checklists].sort((a, b) => num(a.pos, 0) - num(b.pos, 0));
	const blocks = ordered.map((c) => {
		const items = records(c.checkItems)
			.sort((a, b) => num(a.pos, 0) - num(b.pos, 0))
			.map((i) => `- [${i.state === "complete" ? "x" : " "}] ${str(i.name)}`);
		return [`**${str(c.name) || "Checklist"}**`, ...items].join("\n");
	});
	const parts = [desc, ...blocks].filter((p) => p !== "");
	return parts.length > 0 ? parts.join("\n\n") : null;
}
