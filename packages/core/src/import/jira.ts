import {
	DEFAULT_LOCALE,
	type Locale,
	type StatusCategory,
	type TaskType,
} from "@cactusdeck/pulso-shared";
import { CsvHeader, parseCsv } from "./csv";
import {
	assignProjectKeys,
	categoryFromName,
	DateReader,
	type ImportBundle,
	type ImportComment,
	type ImportTask,
	ImportWarnings,
	jiraColumnsNotEnglish,
	keyPrefix,
	mostHinted,
	normalizeKey,
	noTasks,
	notFromSource,
	oldestFirst,
	PeopleBook,
	ProjectDraft,
	parseEstimate,
	parseInstant,
	priorityFromName,
	statusIdOf,
	TaskLimit,
	withAttachments,
} from "./model";

/**
 * Jira Cloud's "Export Excel CSV (all fields)". Columns are matched by their
 * English names without case; a value with several entries repeats its column
 * (`Labels`, `Comment`, `Sprint`, `Attachment`, `Watchers`). A comment cell is
 * `date;author;text` and an attachment `date;author;name;url`. The parent is
 * the first of `Parent id`, `Parent`, `Parent key` and the old `Epic Link`,
 * as an issue id or key. People carry no email in this export.
 * What the import itself writes (a status for tasks with none, the heading of
 * the attachment links) is in `locale`.
 */
export async function readJira(
	text: AsyncIterable<string>,
	locale: Locale = DEFAULT_LOCALE,
): Promise<ImportBundle> {
	const warnings = new ImportWarnings();
	const dates = new DateReader(warnings);
	const limit = new TaskLimit();
	const drafts = new Map<string, ProjectDraft>();
	const taskIds = new Set<string>();
	const idByKey = new Map<string, string>();
	const parentRefs = new Map<ImportTask, string>();
	/** Display names by account id, from every name/id column pair. */
	const names = new Map<string, string>();
	/** Assignees and comment authors, in the order they appear. */
	const mentioned: { id: string; name: string | null }[] = [];

	let header: CsvHeader | null = null;
	for await (const row of parseCsv(text)) {
		if (!header) {
			header = new CsvHeader(row);
			if (!isJiraHeader(header)) throw notJira(row, header);
			continue;
		}
		const h = header;
		const key = h.get(row, "Issue key");
		const externalId = h.get(row, "Issue id") || key;
		if (!externalId) continue;
		if (taskIds.has(externalId)) {
			warnings.add("duplicate_task");
			continue;
		}
		taskIds.add(externalId);
		if (!limit.take()) continue;
		if (key) idByKey.set(normalizeKey(key), externalId);

		for (const [nameCol, idCol] of PERSON_COLUMNS) {
			const ids = h.cells(row, idCol);
			h.cells(row, nameCol).forEach((name, i) => {
				const id = ids[i];
				if (id && name && !names.has(id)) names.set(id, name);
			});
		}

		const projectKey = h.get(row, "Project key") || keyPrefix(key);
		const projectId = projectKey || "jira";
		let draft = drafts.get(projectId);
		if (!draft) {
			draft = new ProjectDraft(
				projectId,
				h.get(row, "Project name") || projectKey || "Jira",
				projectKey || null,
			);
			drafts.set(projectId, draft);
		}

		const assigneeName = h.get(row, "Assignee");
		const assigneeId = h.get(row, "Assignee Id") || assigneeName;
		if (assigneeId) mentioned.push({ id: assigneeId, name: assigneeName });

		const comments = oldestFirst(h.all(row, "Comment").map(readComment));
		for (const c of comments)
			if (c.authorExternalId)
				mentioned.push({ id: c.authorExternalId, name: null });

		const attachments = h.all(row, "Attachment").map(readAttachment);
		if (attachments.length > 0) warnings.add("attachments_as_links");
		if (h.all(row, "Sprint").length > 0) warnings.add("sprints_skipped");

		const task: ImportTask = {
			externalId,
			externalRef: key || null,
			title: h.get(row, "Summary"),
			description: withAttachments(
				h.get(row, "Description"),
				attachments,
				locale,
			),
			type: taskType(h.get(row, "Issue Type")),
			priority: priorityFromName(h.get(row, "Priority")),
			statusExternalId: statusIdOf(
				draft,
				h.get(row, "Status"),
				jiraCategory(h.get(row, "Status Category")),
				locale,
			),
			labels: h.all(row, "Labels"),
			assigneeExternalId: assigneeId || null,
			parentExternalId: null,
			dueDate: dates.day(h.get(row, "Due Date")),
			estimate: parseEstimate(h.get(row, POINTS_COLUMNS)),
			createdAt: dates.instant(h.get(row, "Created")),
			completedAt: dates.instant(h.get(row, "Resolved")),
			comments,
		};
		const parentRef = h.get(row, PARENT_COLUMNS);
		if (parentRef) parentRefs.set(task, parentRef);
		draft.tasks.push(task);
	}

	if (!header) throw notFromSource("jira");
	limit.check();
	if (drafts.size === 0) throw noTasks();

	for (const [task, ref] of parentRefs) {
		const parent = taskIds.has(ref) ? ref : idByKey.get(normalizeKey(ref));
		if (parent && parent !== task.externalId) task.parentExternalId = parent;
		else warnings.add("missing_parent");
	}

	const people = new PeopleBook();
	for (const { id, name } of mentioned)
		people.note(id, name ?? names.get(id) ?? null);
	for (const draft of drafts.values())
		for (const task of draft.tasks)
			for (const c of task.comments)
				if (c.authorExternalId)
					c.authorName = people.nameOf(c.authorExternalId);

	const list = [...drafts.values()];
	const keys = assignProjectKeys(
		list.map((d) => ({ name: d.name, preferred: d.preferredKey })),
	);
	return {
		source: "jira",
		projects: list.map((d, i) => d.build(keys[i] ?? "", categorize)),
		people: people.list(),
		warnings: warnings.list(),
	};
}

const PERSON_COLUMNS = [
	["Assignee", "Assignee Id"],
	["Reporter", "Reporter Id"],
	["Creator", "Creator Id"],
	["Watchers", "Watchers Id"],
] as const;

const POINTS_COLUMNS = [
	"Custom field (Story Points)",
	"Custom field (Story point estimate)",
	"Story Points",
	"Story point estimate",
];

const PARENT_COLUMNS = [
	"Parent id",
	"Parent",
	"Parent key",
	"Custom field (Epic Link)",
	"Custom field (Parent Link)",
];

/**
 * Why a first row is not Jira's: a CSV with several columns that are not
 * another source's gets the advice to export again with English columns (Jira
 * translates them to the profile language); anything else is not Jira at all.
 */
function notJira(row: readonly string[], h: CsvHeader) {
	const first = row[0]?.trim() ?? "";
	const json = first.startsWith("{") || first.startsWith("[");
	const linear = h.has("ID") && h.has("Title") && h.has("Status");
	if (row.length < 2 || json || linear) return notFromSource("jira");
	return jiraColumnsNotEnglish();
}

function isJiraHeader(h: CsvHeader): boolean {
	return (
		h.has("Summary") &&
		h.has("Status") &&
		(h.has("Issue key") || h.has("Issue id"))
	);
}

function taskType(name: string): TaskType {
	const n = name.trim().toLowerCase();
	if (n === "bug" || n === "error" || n === "defect" || n === "defecto")
		return "bug";
	if (n === "story" || n === "historia" || n === "user story") return "story";
	if (n === "epic" || n === "épica" || n === "epica") return "epic";
	return "task";
}

/** Jira's own status category ("To Do", "In Progress", "Done"), if present. */
function jiraCategory(name: string): StatusCategory | null {
	const n = name.trim().toLowerCase();
	if (n === "to do" || n === "new" || n === "por hacer") return "unstarted";
	if (n === "in progress" || n === "indeterminate" || n === "en curso")
		return "started";
	if (n === "done" || n === "listo" || n === "hecho") return "done";
	return null;
}

/** A "won't do" name wins; then Jira's category; then the name; else not started. */
function categorize(name: string, hints: StatusCategory[]): StatusCategory {
	const byName = categoryFromName(name);
	if (byName === "canceled") return byName;
	return mostHinted(hints) ?? byName ?? "unstarted";
}

/** `01/Feb/24 10:30 AM;557058:abc;texto con ; dentro`; anything else is all text. */
function readComment(cell: string): ImportComment {
	const first = cell.indexOf(";");
	const second = first < 0 ? -1 : cell.indexOf(";", first + 1);
	if (second > 0) {
		const createdAt = parseInstant(cell.slice(0, first));
		if (createdAt)
			return {
				authorExternalId: cell.slice(first + 1, second).trim() || null,
				authorName: null,
				createdAt,
				body: cell.slice(second + 1),
			};
	}
	return {
		authorExternalId: null,
		authorName: null,
		createdAt: null,
		body: cell,
	};
}

/** `date;author;name;url` (the name may hold ";"), or a bare URL. */
function readAttachment(cell: string): { name: string; url: string } {
	const parts = cell.split(";");
	const url = (parts.at(-1) ?? "").trim();
	const name =
		parts.length >= 4
			? parts.slice(2, -1).join(";").trim()
			: (url.split("/").at(-1) ?? url);
	return { name: name || url, url };
}
