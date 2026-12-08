import {
	DEFAULT_LOCALE,
	type Locale,
	type Priority,
	type StatusCategory,
} from "@cactusdeck/pulso-shared";
import { CsvHeader, parseCsv } from "./csv";
import {
	assignProjectKeys,
	categoryFromName,
	DateReader,
	type ImportBundle,
	type ImportTask,
	ImportWarnings,
	keyPrefix,
	looksLikeEmail,
	mostHinted,
	normalizeKey,
	noTasks,
	notFromSource,
	PeopleBook,
	ProjectDraft,
	parseEstimate,
	priorityFromName,
	statusIdOf,
	TaskLimit,
} from "./model";

/**
 * Linear's workspace CSV export (Settings → Import/Export → Export CSV):
 * `ID, Team, Title, Description, Status, Estimate, Priority, Creator,
 * Assignee, Labels, Cycle…, Created, Updated, Started, Completed, Canceled,
 * Due Date, Parent issue, …`. Columns are matched without case and unknown
 * ones ignored. Labels share one cell, separated by commas. One project per
 * team. Linear has no issue types and its CSV carries no comments. A task
 * with no status goes to one the import names in `locale`.
 */
export async function readLinear(
	text: AsyncIterable<string>,
	locale: Locale = DEFAULT_LOCALE,
): Promise<ImportBundle> {
	const warnings = new ImportWarnings();
	const dates = new DateReader(warnings);
	const limit = new TaskLimit();
	const drafts = new Map<string, ProjectDraft>();
	const people = new PeopleBook();
	const taskIds = new Map<string, string>();
	const parentRefs = new Map<ImportTask, string>();

	let header: CsvHeader | null = null;
	for await (const row of parseCsv(text)) {
		if (!header) {
			header = new CsvHeader(row);
			if (!isLinearHeader(header)) throw notFromSource("linear");
			continue;
		}
		const h = header;
		const externalId = h.get(row, "ID");
		if (!externalId) continue;
		if (taskIds.has(normalizeKey(externalId))) {
			warnings.add("duplicate_task");
			continue;
		}
		taskIds.set(normalizeKey(externalId), externalId);
		if (!limit.take()) continue;

		const prefix = keyPrefix(externalId);
		const team = h.get(row, "Team") || prefix || "Linear";
		let draft = drafts.get(team);
		if (!draft) {
			draft = new ProjectDraft(team, team, prefix || null);
			drafts.set(team, draft);
		}

		const assignee = h.get(row, "Assignee");
		if (assignee)
			people.note(
				assignee,
				assignee,
				looksLikeEmail(assignee) ? assignee : null,
			);

		const completed = h.get(row, "Completed");
		const canceled = h.get(row, "Canceled");
		const hint: StatusCategory | null = canceled
			? "canceled"
			: completed
				? "done"
				: h.get(row, "Started")
					? "started"
					: null;
		if (h.get(row, ["Cycle Number", "Cycle Name"]))
			warnings.add("sprints_skipped");

		const task: ImportTask = {
			externalId,
			externalRef: externalId,
			title: h.get(row, "Title"),
			description: h.get(row, "Description") || null,
			type: "task",
			priority: linearPriority(h.get(row, "Priority")),
			statusExternalId: statusIdOf(draft, h.get(row, "Status"), hint, locale),
			labels: h
				.get(row, "Labels")
				.split(",")
				.map((l) => l.trim())
				.filter((l) => l !== ""),
			assigneeExternalId: assignee || null,
			parentExternalId: null,
			dueDate: dates.day(h.get(row, "Due Date")),
			estimate: parseEstimate(h.get(row, "Estimate")),
			createdAt: dates.instant(h.get(row, "Created")),
			completedAt: dates.instant(completed || canceled),
			comments: [],
		};
		const parentRef = h.get(row, ["Parent issue", "Parent"]);
		if (parentRef) parentRefs.set(task, parentRef);
		draft.tasks.push(task);
	}

	if (!header) throw notFromSource("linear");
	limit.check();
	if (drafts.size === 0) throw noTasks();

	for (const [task, ref] of parentRefs) {
		const parent = taskIds.get(normalizeKey(ref));
		if (parent && parent !== task.externalId) task.parentExternalId = parent;
		else warnings.add("missing_parent");
	}
	warnings.add("no_comments");

	const list = [...drafts.values()];
	const keys = assignProjectKeys(
		list.map((d) => ({ name: d.name, preferred: d.preferredKey })),
	);
	return {
		source: "linear",
		projects: list.map((d, i) => d.build(keys[i] ?? "", categorize)),
		people: people.list(),
		warnings: warnings.list(),
	};
}

function isLinearHeader(h: CsvHeader): boolean {
	return h.has("ID") && h.has("Title") && h.has("Status");
}

/** Linear writes the name ("Urgent", "No priority"); its API uses 0–4. */
function linearPriority(raw: string): Priority {
	const numeric: Record<string, Priority> = {
		"0": "none",
		"1": "urgent",
		"2": "high",
		"3": "medium",
		"4": "low",
	};
	return numeric[raw.trim()] ?? priorityFromName(raw);
}

/** The name if it says; else what most of its issues' dates say; else not started. */
function categorize(name: string, hints: StatusCategory[]): StatusCategory {
	return categoryFromName(name) ?? mostHinted(hints) ?? "unstarted";
}
