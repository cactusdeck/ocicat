import {
	attachmentUrl,
	CSV_COLUMNS,
	CSV_COLUMNS_EN,
	CSV_MILESTONE_COLUMN,
	csvRow,
	DEFAULT_LOCALE,
	type ExportMember,
	type ExportMilestone,
	type ExportPerson,
	type ExportProject,
	type ExportTask,
	type FieldValue,
	formatTaskRef,
	type Locale,
	PULSO_EXPORT_FORMAT,
	type PulsoExport,
	type TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import { and, asc, eq, gt, inArray, isNotNull, isNull, or } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	attachments,
	comments,
	customFields,
	cycles,
	labels,
	memberships,
	milestones,
	projects,
	statuses,
	taskFieldValues,
	taskLinks,
	taskRelations,
	tasks,
	teamMembers,
	teams,
	users,
	workspaces,
} from "../db/schema";
import { assertCan, assertNoToken } from "../policy";
import { loadFieldDTOs } from "./customFields";
import { parseCycleSummary } from "./cycleRules";
import { valueOfRow } from "./fieldValues";
import { canSeeMilestones } from "./milestoneAccess";
import {
	loadProjectFor,
	type ProjectRow,
	projectNotFound,
	readableProjectIds,
} from "./projects";
import { toTaskLinkDTO } from "./taskLinks";
import { type TaskRow, toTaskSummaries } from "./taskReads";
import { listTemplates } from "./templates";
import { resolveWorkspace } from "./workspaces";

/**
 * Integrations → Export. Every export streams: a first chunk once access
 * is checked (before any task is read), then one chunk per page of
 * `EXPORT_PAGE` tasks, read with a fixed number of queries per page, so
 * memory does not grow with the workspace. Only what the person reads; no
 * secrets, hashes or storage keys; tokens never export.
 */
export const EXPORT_PAGE = 500;

/**
 * A download can stay open for minutes: every this many pages the export
 * checks again that the person still has the access it started with, and
 * stops (the download is left incomplete) when it is gone.
 */
export const EXPORT_RECHECK_PAGES = 20;

/**
 * The JSON of a page leaves in pieces of about this many characters: a string
 * of 128 KB or more is a "large object" for V8, freed only by a full
 * collection, so whole pages read by a slow download would pile up in memory.
 */
const JSON_PIECE_CHARS = 32 * 1024;

export type ExportScope = { workspaceId: string } | { projectId: string };

type WorkspaceRow = typeof workspaces.$inferSelect;

/** What one export call knows about the person and the workspace. */
interface Reader {
	ctx: Ctx;
	actor: Actor;
	ws: WorkspaceRow;
	scope: "workspace" | "project";
	/** The projects exported, in order. */
	projects: ProjectRow[];
	showMilestones: boolean;
	/** Every project of the workspace the person reads (archived too). */
	readable: Set<string>;
	/** Key of every project of the workspace, for references. */
	keys: Map<string, string>;
	/** Pages of tasks read so far, across projects. */
	pages: number;
	/** Throws when the person lost the access the export needs for `project`. */
	recheck(project: ProjectRow): Promise<void>;
}

/** Appends to the list under `key`, creating it on first use. */
function push<T>(lists: Map<string, T[]>, key: string, item: T): void {
	const list = lists.get(key);
	if (list) list.push(item);
	else lists.set(key, [item]);
}

const chunked = <T>(items: T[], size = EXPORT_PAGE): T[][] => {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size)
		out.push(items.slice(i, i + size));
	return out;
};

// --- access ------------------------------------------------------------------

async function workspaceReader(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
): Promise<Reader> {
	assertNoToken(actor);
	const ws = await resolveWorkspace(ctx.db, wsRef);
	await assertCan(ctx, actor, "workspace.manage", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const all = await ctx.db
		.select()
		.from(projects)
		.where(eq(projects.workspaceId, ws.id))
		.orderBy(asc(projects.name), asc(projects.id));
	const readable = new Set(await readableProjectIds(ctx, actor, ws.id));
	return {
		ctx,
		actor,
		ws,
		scope: "workspace",
		projects: all.filter((p) => readable.has(p.id)),
		showMilestones: await canSeeMilestones(ctx, actor, ws.id),
		readable,
		keys: new Map(all.map((p) => [p.id, p.key])),
		pages: 0,
		async recheck(project) {
			await assertCan(ctx, actor, "workspace.manage", {
				type: "workspace",
				workspaceId: ws.id,
			});
			await loadProjectFor(ctx, actor, project.id, "project.read");
		},
	};
}

async function projectReader(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
): Promise<Reader> {
	assertNoToken(actor);
	const project = await loadProjectFor(ctx, actor, projectId, "project.read");
	const [ws] = await ctx.db
		.select()
		.from(workspaces)
		.where(eq(workspaces.id, project.workspaceId))
		.limit(1);
	if (!ws) throw projectNotFound();
	const all = await ctx.db
		.select({ id: projects.id, key: projects.key })
		.from(projects)
		.where(eq(projects.workspaceId, ws.id));
	return {
		ctx,
		actor,
		ws,
		scope: "project",
		projects: [project],
		showMilestones: await canSeeMilestones(ctx, actor, ws.id),
		readable: new Set(await readableProjectIds(ctx, actor, ws.id)),
		keys: new Map(all.map((p) => [p.id, p.key])),
		pages: 0,
		async recheck(p) {
			await loadProjectFor(ctx, actor, p.id, "project.read");
		},
	};
}

const readerFor = (ctx: Ctx, actor: Actor, scope: ExportScope) =>
	"workspaceId" in scope
		? workspaceReader(ctx, actor, scope.workspaceId)
		: projectReader(ctx, actor, scope.projectId);

// --- pages of tasks ------------------------------------------------------------

/**
 * Live tasks of one project by number, a page at a time; access is checked
 * again before every `EXPORT_RECHECK_PAGES`th page of the export.
 */
async function* taskPages(r: Reader, project: ProjectRow) {
	let after = 0;
	for (;;) {
		if (r.pages > 0 && r.pages % EXPORT_RECHECK_PAGES === 0)
			await r.recheck(project);
		const rows = await r.ctx.db
			.select()
			.from(tasks)
			.where(
				and(
					eq(tasks.projectId, project.id),
					isNull(tasks.deletedAt),
					gt(tasks.number, after),
				),
			)
			.orderBy(asc(tasks.number))
			.limit(EXPORT_PAGE);
		if (rows.length === 0) return;
		r.pages++;
		yield rows;
		const last = rows.at(-1);
		if (rows.length < EXPORT_PAGE || !last) return;
		after = last.number;
	}
}

const taskUrl = (r: Reader, ref: string) =>
	`${r.ctx.publicUrl}/w/${encodeURIComponent(r.ws.slug)}/t/${encodeURIComponent(ref)}`;

/**
 * The live tasks among `ids` that the person reads, by id, with their
 * reference: one query per 500 ids.
 */
async function visibleRefs(
	r: Reader,
	ids: Iterable<string>,
): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	for (const part of chunked([...new Set(ids)])) {
		const rows = await r.ctx.db
			.select({
				id: tasks.id,
				number: tasks.number,
				projectId: tasks.projectId,
			})
			.from(tasks)
			.where(and(inArray(tasks.id, part), isNull(tasks.deletedAt)));
		for (const t of rows) {
			const key = r.keys.get(t.projectId);
			if (key !== undefined && r.readable.has(t.projectId))
				out.set(t.id, formatTaskRef(key, t.number));
		}
	}
	return out;
}

/** Assignees, labels and live epics of a page, as the rest of the API shows them. */
const summariesOf = (r: Reader, project: ProjectRow, rows: TaskRow[]) =>
	toTaskSummaries(r.ctx.db, rows, project, r.showMilestones);

/** Everything the JSON says about a page of tasks: a fixed number of queries. */
async function jsonPage(
	r: Reader,
	project: ProjectRow,
	rows: TaskRow[],
	people: Set<string>,
): Promise<ExportTask[]> {
	const db = r.ctx.db;
	const ids = rows.map((t) => t.id);
	const summaries = await summariesOf(r, project, rows);

	const fieldRows = await db
		.select({ row: taskFieldValues, kind: customFields.kind })
		.from(taskFieldValues)
		.innerJoin(customFields, eq(customFields.id, taskFieldValues.fieldId))
		.where(inArray(taskFieldValues.taskId, ids));
	const fields = new Map<string, Record<string, FieldValue>>();
	for (const { row, kind } of fieldRows) {
		const v = valueOfRow(kind, row);
		if (v === null) continue;
		if (kind === "person" && typeof v === "string") people.add(v);
		const own = fields.get(row.taskId) ?? {};
		own[row.fieldId] = v;
		fields.set(row.taskId, own);
	}

	const relationRows = await db
		.select()
		.from(taskRelations)
		.where(
			or(
				inArray(taskRelations.fromTaskId, ids),
				inArray(taskRelations.toTaskId, ids),
			),
		)
		.orderBy(asc(taskRelations.createdAt), asc(taskRelations.id));
	const refs = await visibleRefs(r, [
		...rows.flatMap((t) => (t.parentId === null ? [] : [t.parentId])),
		...relationRows.flatMap((x) => [x.fromTaskId, x.toTaskId]),
	]);
	const inPage = new Set(ids);
	const relations = new Map<string, ExportTask["relations"]>();
	for (const x of relationRows) {
		const sides = [
			[x.fromTaskId, x.toTaskId, "outgoing"],
			[x.toTaskId, x.fromTaskId, "incoming"],
		] as const;
		for (const [own, otherId, direction] of sides) {
			const ref = refs.get(otherId);
			if (!inPage.has(own) || ref === undefined) continue;
			push(relations, own, {
				id: x.id,
				type: x.type as ExportTask["relations"][number]["type"],
				direction,
				taskId: otherId,
				ref,
			});
		}
	}

	const links = new Map<string, ExportTask["links"]>();
	for (const l of await db
		.select()
		.from(taskLinks)
		.where(inArray(taskLinks.taskId, ids))
		.orderBy(asc(taskLinks.createdAt), asc(taskLinks.id)))
		push(links, l.taskId, toTaskLinkDTO(l));

	const notes = new Map<string, ExportTask["comments"]>();
	for (const c of await db
		.select()
		.from(comments)
		.where(inArray(comments.taskId, ids))
		.orderBy(asc(comments.createdAt), asc(comments.id))) {
		if (c.authorId !== null) people.add(c.authorId);
		push(notes, c.taskId, {
			id: c.id,
			authorId: c.authorId,
			body: c.body,
			createdAt: c.createdAt,
			editedAt: c.editedAt,
		});
	}

	const files = new Map<string, ExportTask["attachments"]>();
	for (const a of await db
		.select()
		.from(attachments)
		.where(inArray(attachments.taskId, ids))
		.orderBy(asc(attachments.createdAt), asc(attachments.id))) {
		if (a.uploadedBy !== null) people.add(a.uploadedBy);
		push(files, a.taskId, {
			id: a.id,
			name: a.name,
			contentType: a.contentType,
			size: a.size,
			uploadedBy: a.uploadedBy,
			createdAt: a.createdAt,
			url: `${r.ctx.publicUrl}${attachmentUrl(a.id)}`,
		});
	}

	return rows.flatMap((t, i) => {
		const s = summaries[i];
		if (!s || s.id !== t.id) return [];
		for (const id of s.assigneeIds) people.add(id);
		if (t.createdBy !== null) people.add(t.createdBy);
		return [
			{
				id: t.id,
				ref: s.ref,
				number: t.number,
				projectId: t.projectId,
				url: taskUrl(r, s.ref),
				type: s.type,
				title: t.title,
				description: t.description,
				statusId: t.statusId,
				priority: s.priority,
				estimate: t.estimate,
				startDate: t.startDate,
				dueDate: t.dueDate,
				parentId:
					t.parentId !== null && refs.has(t.parentId) ? t.parentId : null,
				epicId: s.epicId,
				cycleId: t.cycleId,
				...(r.showMilestones ? { milestoneId: t.milestoneId } : {}),
				primaryAssigneeId: t.primaryAssigneeId,
				assigneeIds: s.assigneeIds,
				labelIds: s.labelIds,
				fields: fields.get(t.id) ?? {},
				relations: relations.get(t.id) ?? [],
				links: links.get(t.id) ?? [],
				comments: notes.get(t.id) ?? [],
				attachments: files.get(t.id) ?? [],
				rank: t.rank,
				createdBy: t.createdBy,
				createdAt: t.createdAt,
				updatedAt: t.updatedAt,
				completedAt: t.completedAt,
			},
		];
	});
}

// --- JSON ----------------------------------------------------------------------

async function membersOf(r: Reader): Promise<ExportMember[]> {
	const rows = await r.ctx.db
		.select({ m: memberships, u: users })
		.from(memberships)
		.innerJoin(users, eq(users.id, memberships.userId))
		.where(eq(memberships.workspaceId, r.ws.id))
		.orderBy(asc(users.name), asc(users.id));
	const links = await r.ctx.db
		.select({ teamId: teamMembers.teamId, userId: teamMembers.userId })
		.from(teamMembers)
		.innerJoin(teams, eq(teams.id, teamMembers.teamId))
		.where(eq(teams.workspaceId, r.ws.id))
		.orderBy(asc(teams.name), asc(teams.id));
	return rows.map(({ m, u }) => ({
		userId: u.id,
		name: u.name,
		kind: u.kind,
		email: u.email,
		role: m.role as ExportMember["role"],
		teamIds: links.filter((l) => l.userId === u.id).map((l) => l.teamId),
		joinedAt: m.createdAt,
		disabled: u.disabledAt !== null,
	}));
}

async function teamsOf(r: Reader): Promise<NonNullable<PulsoExport["teams"]>> {
	const rows = await r.ctx.db
		.select()
		.from(teams)
		.where(eq(teams.workspaceId, r.ws.id))
		.orderBy(asc(teams.name), asc(teams.id));
	const links = await r.ctx.db
		.select({ teamId: teamMembers.teamId, userId: teamMembers.userId })
		.from(teamMembers)
		.innerJoin(teams, eq(teams.id, teamMembers.teamId))
		.where(eq(teams.workspaceId, r.ws.id))
		.orderBy(asc(teamMembers.userId));
	return rows.map((t) => ({
		id: t.id,
		name: t.name,
		memberIds: links.filter((l) => l.teamId === t.id).map((l) => l.userId),
	}));
}

const toExportMilestone = (
	m: typeof milestones.$inferSelect,
): ExportMilestone => ({
	id: m.id,
	name: m.name,
	description: m.description,
	targetDate: m.targetDate,
	closedAt: m.closedAt,
	createdAt: m.createdAt,
});

/**
 * Milestones for whoever sees them: all of the workspace in a workspace
 * export, only those its live tasks use in a project export. `null` = none
 * at all (guests: the key is left out).
 */
async function milestonesOf(r: Reader): Promise<ExportMilestone[] | null> {
	if (!r.showMilestones) return null;
	const db = r.ctx.db;
	const used =
		r.scope === "workspace"
			? undefined
			: inArray(
					milestones.id,
					db
						.selectDistinct({ id: tasks.milestoneId })
						.from(tasks)
						.where(
							and(
								inArray(
									tasks.projectId,
									r.projects.map((p) => p.id),
								),
								isNull(tasks.deletedAt),
								isNotNull(tasks.milestoneId),
							),
						),
				);
	const rows = await db
		.select()
		.from(milestones)
		.where(and(eq(milestones.workspaceId, r.ws.id), used))
		.orderBy(asc(milestones.nameKey), asc(milestones.id));
	return rows.map(toExportMilestone);
}

async function projectOf(
	r: Reader,
	p: ProjectRow,
	people: Set<string>,
): Promise<ExportProject> {
	const db = r.ctx.db;
	const statusRows = await db
		.select()
		.from(statuses)
		.where(eq(statuses.projectId, p.id))
		.orderBy(asc(statuses.position));
	const cycleRows = await db
		.select()
		.from(cycles)
		.where(eq(cycles.projectId, p.id))
		.orderBy(asc(cycles.startDate), asc(cycles.number));
	const templates = await listTemplates(r.ctx, r.actor, p.id);
	for (const t of templates) {
		if (t.createdBy !== null) people.add(t.createdBy);
		for (const id of t.body.assigneeIds) people.add(id);
	}
	return {
		id: p.id,
		key: p.key,
		name: p.name,
		color: p.color as ExportProject["color"],
		icon: p.icon as ExportProject["icon"],
		description: p.description,
		visibility: p.visibility as ExportProject["visibility"],
		archivedAt: p.archivedAt,
		createdAt: p.createdAt,
		cyclesEnabled: p.cyclesEnabled,
		cycleWeeks: p.cycleWeeks,
		statuses: statusRows.map((s) => ({
			id: s.id,
			name: s.name,
			category: s.category as ExportProject["statuses"][number]["category"],
			color: s.color as ExportProject["statuses"][number]["color"],
			position: s.position,
			wipLimit: s.wipLimit,
		})),
		fields: (await loadFieldDTOs(db, p.id)).map(({ projectId: _, ...f }) => f),
		templates: templates.map((t) => ({
			id: t.id,
			name: t.name,
			body: t.body,
			createdBy: t.createdBy,
			updatedAt: t.updatedAt,
		})),
		cycles: cycleRows.map((c) => ({
			id: c.id,
			number: c.number,
			name: c.name,
			startDate: c.startDate,
			endDate: c.endDate,
			closedAt: c.closedAt,
			summary: parseCycleSummary(c.summary),
		})),
	};
}

async function peopleOf(r: Reader, ids: Set<string>): Promise<ExportPerson[]> {
	const out: ExportPerson[] = [];
	for (const part of chunked([...ids]))
		out.push(
			...(await r.ctx.db
				.select({ id: users.id, name: users.name, kind: users.kind })
				.from(users)
				.where(inArray(users.id, part))),
		);
	return out.sort(
		(a, b) =>
			a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
	);
}

async function* jsonDocument(r: Reader): AsyncGenerator<string> {
	const people = new Set<string>();
	const labelRows = await r.ctx.db
		.select()
		.from(labels)
		.where(eq(labels.workspaceId, r.ws.id))
		.orderBy(asc(labels.name), asc(labels.id));
	const milestoneList = await milestonesOf(r);
	const projectList: ExportProject[] = [];
	for (const p of r.projects) projectList.push(await projectOf(r, p, people));
	const head = {
		format: "ocicat-export",
		version: PULSO_EXPORT_FORMAT,
		scope: r.scope,
		generatedAt: r.ctx.now(),
		workspace: {
			id: r.ws.id,
			slug: r.ws.slug,
			name: r.ws.name,
			createdAt: r.ws.createdAt,
		},
		...(r.scope === "workspace"
			? { members: await membersOf(r), teams: await teamsOf(r) }
			: {}),
		labels: labelRows.map((l) => ({
			id: l.id,
			name: l.name,
			color: l.color as PulsoExport["labels"][number]["color"],
		})),
		...(milestoneList === null ? {} : { milestones: milestoneList }),
		projects: projectList,
	};
	// `{…}` without its closing brace, then the task array, page by page.
	yield `${JSON.stringify(head).slice(0, -1)},"tasks":[`;
	let first = true;
	for (const project of r.projects)
		for await (const rows of taskPages(r, project)) {
			const items = await jsonPage(r, project, rows, people);
			// A page goes out in pieces of about JSON_PIECE_CHARS (the same text as one).
			let piece: string[] = [];
			let size = 0;
			for (let i = 0; i < items.length; i++) {
				const text = JSON.stringify(items[i]);
				piece.push(text);
				size += text.length;
				if (size >= JSON_PIECE_CHARS || i === items.length - 1) {
					yield `${first ? "\n" : ",\n"}${piece.join(",\n")}`;
					first = false;
					piece = [];
					size = 0;
				}
			}
		}
	yield `\n],"people":${JSON.stringify(await peopleOf(r, people))}}\n`;
}

/** The workspace as one `ocicat-export` document: its admin only, never a token. */
export async function* exportWorkspaceJson(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
): AsyncGenerator<string> {
	yield* jsonDocument(await workspaceReader(ctx, actor, wsRef));
}

/**
 * One project as an `ocicat-export` document, for anyone who reads it (not a
 * token): no members' e-mails, and no milestones for guests.
 */
export async function* exportProjectJson(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
): AsyncGenerator<string> {
	yield* jsonDocument(await projectReader(ctx, actor, projectId));
}

// --- CSV -----------------------------------------------------------------------

const WORDS = {
	es: {
		type: { task: "Tarea", story: "Historia", bug: "Bug", epic: "Épica" },
		category: {
			unstarted: "Sin empezar",
			started: "En curso",
			done: "Hecho",
			canceled: "Cancelado",
		},
		priority: {
			urgent: "Urgente",
			high: "Alta",
			medium: "Media",
			low: "Baja",
			none: "Sin prioridad",
		},
		cycle: (n: number) => `Ciclo ${n}`,
	},
	en: {
		type: { task: "Task", story: "Story", bug: "Bug", epic: "Epic" },
		category: {
			unstarted: "Not started",
			started: "In progress",
			done: "Done",
			canceled: "Canceled",
		},
		priority: {
			urgent: "Urgent",
			high: "High",
			medium: "Medium",
			low: "Low",
			none: "No priority",
		},
		cycle: (n: number) => `Cycle ${n}`,
	},
} as const;

const word = (table: Readonly<Record<string, string>>, key: string) =>
	table[key] ?? key;

async function localeOf(ctx: Ctx, actor: Actor): Promise<Locale> {
	if (actor.kind !== "user") return DEFAULT_LOCALE;
	const [row] = await ctx.db
		.select({ locale: users.locale })
		.from(users)
		.where(eq(users.id, actor.userId))
		.limit(1);
	return row?.locale === "es" || row?.locale === "en"
		? row.locale
		: DEFAULT_LOCALE;
}

const instant = (ms: number | null) =>
	ms === null ? "" : new Date(ms).toISOString();

/** Names of people by id, filled a page at a time (one query when someone new appears). */
async function namesFor(
	r: Reader,
	names: Map<string, string>,
	ids: Iterable<string>,
): Promise<void> {
	const missing = [...new Set(ids)].filter((id) => !names.has(id));
	for (const part of chunked(missing))
		for (const u of await r.ctx.db
			.select({ id: users.id, name: users.name })
			.from(users)
			.where(inArray(users.id, part)))
			names.set(u.id, u.name);
}

/**
 * Tasks as CSV (RFC 4180, UTF-8 with BOM, CRLF), one row per task with a
 * project column, headers in the person's language. The workspace needs its
 * admin; a project, anyone who reads it. Never a token.
 */
export async function* exportTasksCsv(
	ctx: Ctx,
	actor: Actor,
	scope: ExportScope,
): AsyncGenerator<string> {
	const r = await readerFor(ctx, actor, scope);
	const locale = await localeOf(ctx, actor);
	const words = WORDS[locale];
	const keep = (cells: readonly string[]) =>
		r.showMilestones
			? cells
			: cells.filter((_, i) => i !== CSV_MILESTONE_COLUMN);
	const labelNames = new Map(
		(
			await ctx.db
				.select({ id: labels.id, name: labels.name })
				.from(labels)
				.where(eq(labels.workspaceId, r.ws.id))
		).map((l) => [l.id, l.name]),
	);
	const milestoneNames = new Map(
		r.showMilestones
			? (
					await ctx.db
						.select({ id: milestones.id, name: milestones.name })
						.from(milestones)
						.where(eq(milestones.workspaceId, r.ws.id))
				).map((m) => [m.id, m.name])
			: [],
	);
	// Members up front, so most pages need no query for names.
	const names = new Map(
		(
			await ctx.db
				.select({ id: users.id, name: users.name })
				.from(memberships)
				.innerJoin(users, eq(users.id, memberships.userId))
				.where(eq(memberships.workspaceId, r.ws.id))
		).map((u) => [u.id, u.name]),
	);
	const nameOf = (id: string | null) =>
		id === null ? "" : (names.get(id) ?? "");

	const projectIds = r.projects.map((p) => p.id);
	const statusRows = new Map(
		(
			await ctx.db
				.select()
				.from(statuses)
				.where(inArray(statuses.projectId, projectIds))
		).map((s) => [s.id, s]),
	);
	const cycleNames = new Map(
		(
			await ctx.db
				.select()
				.from(cycles)
				.where(inArray(cycles.projectId, projectIds))
		).map((c) => [c.id, c.name ?? words.cycle(c.number)]),
	);
	// Everything above is read before the header goes out; then only pages.
	yield `\uFEFF${csvRow(keep(locale === "en" ? CSV_COLUMNS_EN : CSV_COLUMNS))}`;

	for (const project of r.projects) {
		for await (const rows of taskPages(r, project)) {
			const summaries = await summariesOf(r, project, rows);
			const refs = await visibleRefs(
				r,
				summaries.flatMap((s) => [
					...(s.parentId === null ? [] : [s.parentId]),
					...(s.epicId === null ? [] : [s.epicId]),
				]),
			);
			await namesFor(
				r,
				names,
				rows.flatMap((t, i) => [
					...(summaries[i]?.assigneeIds ?? []),
					...(t.createdBy === null ? [] : [t.createdBy]),
				]),
			);
			let out = "";
			rows.forEach((t, i) => {
				const s: TaskSummaryDTO | undefined = summaries[i];
				if (!s) return;
				const status = statusRows.get(t.statusId);
				const ref = (id: string | null) =>
					id === null ? "" : (refs.get(id) ?? "");
				out += csvRow(
					keep([
						project.name,
						s.ref,
						t.title,
						word(words.type, s.type),
						status?.name ?? "",
						status ? word(words.category, status.category) : "",
						word(words.priority, s.priority),
						s.assigneeIds.map(nameOf).join(", "),
						nameOf(t.primaryAssigneeId),
						s.labelIds.map((id) => labelNames.get(id) ?? "").join(", "),
						ref(s.epicId),
						ref(s.parentId),
						t.cycleId === null ? "" : (cycleNames.get(t.cycleId) ?? ""),
						t.milestoneId === null
							? ""
							: (milestoneNames.get(t.milestoneId) ?? ""),
						t.startDate ?? "",
						t.dueDate ?? "",
						t.estimate === null ? "" : String(t.estimate),
						instant(t.createdAt),
						instant(t.updatedAt),
						instant(t.completedAt),
						nameOf(t.createdBy),
						taskUrl(r, s.ref),
					]),
				);
			});
			yield out;
		}
	}
}
