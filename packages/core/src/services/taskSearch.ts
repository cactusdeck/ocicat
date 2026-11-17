import {
	type CountTasksInput,
	CountTasksInput as CountTasksInputSchema,
	type DueBucket,
	dueRange,
	type FilterCondition,
	type FilterField,
	isCustomFieldFilter,
	normalizeSearch,
	PRIORITIES,
	PulsoError,
	parseTaskRef,
	type SearchTasksDTO,
	type SearchTasksInput,
	SearchTasksInput as SearchTasksInputSchema,
	type SortField,
	STATUS_CATEGORIES,
	type TaskCountsDTO,
	type TaskFilter,
	type TaskSort,
	type TaskSummaryDTO,
	type WeekStart,
	withinLevels,
} from "@cactusdeck/pulso-shared";
import {
	type AnyColumn,
	and,
	asc,
	count,
	countDistinct,
	desc,
	eq,
	exists,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	lte,
	ne,
	not,
	notExists,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	customFields,
	cycles,
	milestones,
	projectKeys,
	projects,
	statuses,
	taskAssignees,
	taskFieldValues,
	taskLabels,
	tasks,
} from "../db/schema";
import type { DbOrTx } from "../db/types";
import { assertCan, can } from "../policy";
import { getWeekStartsOn } from "./appearance";
import { fromBase64Url, toBase64Url } from "./cursor";
import { canSeeMilestones } from "./milestoneAccess";
import {
	loadProjectFor,
	type ProjectRow,
	projectNotFound,
	readableProjects,
} from "./projects";
import { type TaskRow, toTaskSummaries } from "./taskReads";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

const LIKE_ESCAPE = "\\";
const escapeLike = (s: string) =>
	s.replace(/[\\%_]/g, (c) => `${LIKE_ESCAPE}${c}`);

/**
 * The one `case` expression allowed in services: priority as a number in the
 * order of `PRIORITIES` (urgent first). Same in SQLite and PostgreSQL.
 */
export const priorityOrder = sql<number>`case ${tasks.priority} ${sql.join(
	PRIORITIES.map((p, i) => sql`when ${p} then ${i}`),
	sql` `,
)} else ${PRIORITIES.length} end`;

export const priorityIndex = (p: string): number => {
	const i = PRIORITIES.indexOf(p as (typeof PRIORITIES)[number]);
	return i < 0 ? PRIORITIES.length : i;
};

interface Scope {
	workspaceId: string;
	projects: ProjectRow[];
}

/**
 * Where the search looks: one project the actor can read (archived too) or
 * every non-archived project of the workspace they can read. Anything outside
 * is simply not there for this call.
 */
async function resolveScope(
	ctx: Ctx,
	actor: Actor,
	workspaceRef: string,
	projectId: string | undefined,
): Promise<Scope> {
	const ws = await resolveWorkspace(ctx.db, workspaceRef);
	await assertCan(ctx, actor, "workspace.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	if (projectId !== undefined) {
		const project = await loadProjectFor(ctx, actor, projectId, "project.read");
		if (project.workspaceId !== ws.id) throw projectNotFound();
		return { workspaceId: ws.id, projects: [project] };
	}
	return {
		workspaceId: ws.id,
		projects: await readableProjects(ctx, actor, ws.id),
	};
}

/**
 * Milestones do not exist for whoever may not read them (guests): a filter,
 * a group or a drill-down on them is a `validation` error, like any field
 * the person does not have.
 */
async function assertMilestonesUsable(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	use: {
		filter?: TaskFilter;
		within?: SearchTasksInput["within"];
		groupBy?: CountTasksInput["groupBy"];
		thenBy?: CountTasksInput["thenBy"];
	},
): Promise<void> {
	const uses =
		use.filter?.conditions.some((c) => c.field === "milestone") === true ||
		withinLevels(use.within).some((w) => w.field === "milestone") ||
		use.groupBy === "milestone" ||
		use.thenBy === "milestone";
	if (!uses || (await canSeeMilestones(ctx, actor, workspaceId))) return;
	throw new PulsoError("validation", "Ese campo no está disponible", {
		field: "milestone",
	});
}

const inScope = (scope: Scope): SQL =>
	and(
		isNull(tasks.deletedAt),
		inArray(
			tasks.projectId,
			scope.projects.map((p) => p.id),
		),
	) as SQL;

// Every predicate below is never NULL (guards with isNotNull, exists), so
// `not(...)` for `is_not` also keeps the tasks where the field is empty.

function assigneeMatch(db: DbOrTx, ids: string[], none: boolean): SQL {
	const parts: SQL[] = [];
	if (ids.length > 0)
		parts.push(
			exists(
				db
					.select({ one: taskAssignees.taskId })
					.from(taskAssignees)
					.where(
						and(
							eq(taskAssignees.taskId, tasks.id),
							inArray(taskAssignees.userId, ids),
						),
					),
			),
		);
	if (none)
		parts.push(
			notExists(
				db
					.select({ one: taskAssignees.taskId })
					.from(taskAssignees)
					.where(eq(taskAssignees.taskId, tasks.id)),
			),
		);
	return (or(...parts) ?? inArray(tasks.id, [])) as SQL;
}

function labelMatch(db: DbOrTx, ids: string[], none: boolean): SQL {
	const parts: SQL[] = [];
	if (ids.length > 0)
		parts.push(
			exists(
				db
					.select({ one: taskLabels.taskId })
					.from(taskLabels)
					.where(
						and(
							eq(taskLabels.taskId, tasks.id),
							inArray(taskLabels.labelId, ids),
						),
					),
			),
		);
	if (none)
		parts.push(
			notExists(
				db
					.select({ one: taskLabels.taskId })
					.from(taskLabels)
					.where(eq(taskLabels.taskId, tasks.id)),
			),
		);
	return (or(...parts) ?? inArray(tasks.id, [])) as SQL;
}

const categoryMatch = (db: DbOrTx, categories: string[]): SQL =>
	inArray(
		tasks.statusId,
		db
			.select({ id: statuses.id })
			.from(statuses)
			.where(inArray(statuses.category, categories)),
	);

function dueMatch(
	buckets: string[],
	today: string,
	weekStartsOn: WeekStart,
): SQL {
	const parts: SQL[] = buckets.map((b) => {
		if (b === "none") return isNull(tasks.dueDate);
		if (b === "overdue")
			return and(
				isNotNull(tasks.dueDate),
				lt(tasks.dueDate, today),
				isNull(tasks.completedAt),
			) as SQL;
		const { from, to } = dueRange(
			b as Exclude<DueBucket, "overdue" | "none">,
			today,
			weekStartsOn,
		);
		return and(
			isNotNull(tasks.dueDate),
			gte(tasks.dueDate, from),
			to === null ? undefined : lte(tasks.dueDate, to),
		) as SQL;
	});
	return (or(...parts) ?? inArray(tasks.id, [])) as SQL;
}

/** Ids of the epics that are not in the trash. */
const liveEpicIds = (db: DbOrTx) =>
	db
		.select({ id: tasks.id })
		.from(tasks)
		.where(and(eq(tasks.type, "epic"), isNull(tasks.deletedAt)));

/** Tasks whose own epic is live and one of `ids` (any live epic when `ids` is null). */
const ownEpicIn = (db: DbOrTx, ids: string[] | null): SQL =>
	and(
		isNotNull(tasks.epicId),
		ids === null ? undefined : inArray(tasks.epicId, ids),
		inArray(tasks.epicId, liveEpicIds(db)),
	) as SQL;

/**
 * The epic a task shows: its own live epic or, without one, the live epic of
 * its live parent (never for an epic). `ids` null = any epic. Every part is
 * non-null, so `is_not` also keeps the tasks with no epic at all.
 */
function epicMatch(db: DbOrTx, values: string[]): SQL {
	const shows = (ids: string[] | null): SQL => {
		const parents = db
			.select({ id: tasks.id })
			.from(tasks)
			.where(and(isNull(tasks.deletedAt), ownEpicIn(db, ids)));
		const inherited = and(
			not(ownEpicIn(db, null)),
			ne(tasks.type, "epic"),
			isNotNull(tasks.parentId),
			inArray(tasks.parentId, parents),
		) as SQL;
		return or(ownEpicIn(db, ids), inherited) as SQL;
	};
	const ids = values.filter((v) => v !== "none");
	const parts: SQL[] = [];
	if (ids.length > 0) parts.push(shows(ids));
	if (values.includes("none")) parts.push(not(shows(null)));
	return (parts.length === 1 ? parts[0] : or(...parts)) as SQL;
}

/**
 * The cycle filter: ids, `none` (no cycle), `current` (the project's cycle
 * that is active on `today`, never a closed one) and `backlog` (no cycle, or
 * a cycle that has ended or been closed). Every part is non-null
 * (`isNotNull` guards the id lists), so `is_not` keeps the tasks without one.
 */
function cycleMatch(db: DbOrTx, values: string[], today: string): SQL {
	const ids = values.filter(
		(v) => v !== "none" && v !== "current" && v !== "backlog",
	);
	const parts: SQL[] = [];
	if (ids.length > 0)
		parts.push(
			and(isNotNull(tasks.cycleId), inArray(tasks.cycleId, ids)) as SQL,
		);
	if (values.includes("none")) parts.push(isNull(tasks.cycleId));
	if (values.includes("backlog"))
		parts.push(
			isNull(tasks.cycleId),
			and(
				isNotNull(tasks.cycleId),
				inArray(
					tasks.cycleId,
					db
						.select({ id: cycles.id })
						.from(cycles)
						.where(or(isNotNull(cycles.closedAt), lt(cycles.endDate, today))),
				),
			) as SQL,
		);
	if (values.includes("current"))
		parts.push(
			and(
				isNotNull(tasks.cycleId),
				inArray(
					tasks.cycleId,
					db
						.select({ id: cycles.id })
						.from(cycles)
						.where(
							and(
								isNull(cycles.closedAt),
								lte(cycles.startDate, today),
								gte(cycles.endDate, today),
							),
						),
				),
			) as SQL,
		);
	return (or(...parts) ?? inArray(tasks.id, [])) as SQL;
}

/** The milestone filter: ids and `none`. Every part is non-null, so `is_not` keeps the tasks without one. */
function milestoneMatch(values: string[]): SQL {
	const ids = values.filter((v) => v !== "none");
	const parts: SQL[] = [];
	if (ids.length > 0)
		parts.push(
			and(isNotNull(tasks.milestoneId), inArray(tasks.milestoneId, ids)) as SQL,
		);
	if (values.includes("none")) parts.push(isNull(tasks.milestoneId));
	return (or(...parts) ?? inArray(tasks.id, [])) as SQL;
}

/** One filter condition as SQL; `me` is the actor, ids that do not exist match nothing. */
function conditionSql(
	db: DbOrTx,
	actor: Actor,
	c: FilterCondition & { field: FilterField },
	today: string,
	weekStartsOn: WeekStart,
): SQL {
	const { values } = c;
	let match: SQL;
	switch (c.field) {
		case "status":
			match = inArray(tasks.statusId, values);
			break;
		case "statusCategory":
			match = categoryMatch(db, values);
			break;
		case "priority":
			match = inArray(tasks.priority, values);
			break;
		case "project":
			match = inArray(tasks.projectId, values);
			break;
		case "type":
			match = inArray(tasks.type, values);
			break;
		case "epic":
			match = epicMatch(db, values);
			break;
		case "cycle":
			match = cycleMatch(db, values, today);
			break;
		case "milestone":
			match = milestoneMatch(values);
			break;
		case "due":
			match = dueMatch(values, today, weekStartsOn);
			break;
		case "assignee":
		case "label": {
			const ids = values.flatMap((v) => {
				if (v === "none") return [];
				if (v === "me" && c.field === "assignee")
					return actor.kind === "user" ? [actor.userId] : [];
				return [v];
			});
			const none = values.includes("none");
			match =
				c.field === "assignee"
					? assigneeMatch(db, ids, none)
					: labelMatch(db, ids, none);
			break;
		}
	}
	return c.op === "is_not" ? not(match) : match;
}

/** `PUL-12` finds that task among the projects in scope that have the key; anything else is text. */
async function textSql(db: DbOrTx, scope: Scope, q: string): Promise<SQL> {
	const ref = parseTaskRef(q);
	if (ref) {
		const owners = await db
			.select({ projectId: projectKeys.projectId })
			.from(projectKeys)
			.where(
				and(
					eq(projectKeys.workspaceId, scope.workspaceId),
					eq(projectKeys.key, ref.key),
					inArray(
						projectKeys.projectId,
						scope.projects.map((p) => p.id),
					),
				),
			);
		if (owners.length > 0)
			return and(
				inArray(
					tasks.projectId,
					owners.map((o) => o.projectId),
				),
				eq(tasks.number, ref.number),
			) as SQL;
	}
	return sql`${tasks.searchText} like ${`%${escapeLike(normalizeSearch(q))}%`} escape ${LIKE_ESCAPE}`;
}

/**
 * A `cf:<fieldId>` condition. A field that no longer exists is ignored (null:
 * a saved view outlives its fields); one that exists but is not a select or
 * person field, or whose project is outside the search, is a `validation`
 * error. It only matches tasks of the field's own project; `is_not` keeps
 * the tasks without a value (and those of other projects, where the field
 * does not apply).
 */
async function customFieldSql(
	ctx: Ctx,
	db: DbOrTx,
	actor: Actor,
	scope: Scope,
	c: FilterCondition,
): Promise<SQL | null> {
	const [field] = await db
		.select()
		.from(customFields)
		.where(eq(customFields.id, c.field.slice("cf:".length)))
		.limit(1);
	if (!field) return null;
	if (!scope.projects.some((p) => p.id === field.projectId)) {
		// A field of a project the viewer cannot read answers exactly like an id
		// that does not exist (permission before existence).
		const [owner] = await db
			.select({
				workspaceId: projects.workspaceId,
				archivedAt: projects.archivedAt,
			})
			.from(projects)
			.where(eq(projects.id, field.projectId))
			.limit(1);
		const readable =
			owner !== undefined &&
			(await can(
				ctx,
				actor,
				"project.read",
				{
					type: "project",
					workspaceId: owner.workspaceId,
					projectId: field.projectId,
				},
				db,
			));
		if (!readable) return null;
		// An archived project leaves the workspace search, and its fields with
		// it: a saved view filtering by one keeps working, without that part.
		if (owner.archivedAt !== null) return null;
		throw new PulsoError(
			"validation",
			"Ese campo no pertenece a este proyecto",
			{ field: c.field },
		);
	}
	if (field.kind !== "select" && field.kind !== "person")
		throw new PulsoError(
			"validation",
			"Solo se puede filtrar por campos de selección o de persona",
			{ field: c.field },
		);
	const ids = c.values.flatMap((v) => {
		if (v === "none") return [];
		if (v === "me" && field.kind === "person")
			return actor.kind === "user" ? [actor.userId] : [];
		return [v];
	});
	const column =
		field.kind === "select" ? taskFieldValues.optionId : taskFieldValues.userId;
	const ofTask = and(
		eq(taskFieldValues.taskId, tasks.id),
		eq(taskFieldValues.fieldId, field.id),
	);
	const parts: SQL[] = [];
	if (ids.length > 0)
		parts.push(
			exists(
				db
					.select({ one: taskFieldValues.taskId })
					.from(taskFieldValues)
					.where(and(ofTask, isNotNull(column), inArray(column, ids))),
			),
		);
	if (c.values.includes("none"))
		parts.push(
			notExists(
				db
					.select({ one: taskFieldValues.taskId })
					.from(taskFieldValues)
					.where(and(ofTask, isNotNull(column))),
			),
		);
	const match = and(
		eq(tasks.projectId, field.projectId),
		or(...parts) ?? inArray(tasks.id, []),
	) as SQL;
	return c.op === "is_not" ? not(match) : match;
}

interface FilterParts {
	where: SQL[];
	/** `cf:` conditions dropped because their field is gone. */
	ignored: string[];
}

async function filterSql(
	ctx: Ctx,
	db: DbOrTx,
	actor: Actor,
	scope: Scope,
	filter: TaskFilter,
	today: string,
): Promise<FilterParts> {
	// The installation's first day of the week, read only when a due filter needs it.
	const weekStartsOn = filter.conditions.some((c) => c.field === "due")
		? await getWeekStartsOn(ctx)
		: 1;
	const where: SQL[] = [];
	const ignored: string[] = [];
	for (const c of filter.conditions) {
		if (isCustomFieldFilter(c.field)) {
			const sqlFor = await customFieldSql(ctx, db, actor, scope, c);
			if (sqlFor) where.push(sqlFor);
			else ignored.push(c.field);
		} else
			where.push(
				conditionSql(
					db,
					actor,
					c as FilterCondition & { field: FilterField },
					today,
					weekStartsOn,
				),
			);
	}
	if (filter.q !== undefined) where.push(await textSql(db, scope, filter.q));
	return { where, ignored };
}

/**
 * The person lane of a task: its primary assignee or, without one, the person
 * assigned first (assignment order, then id). Null = nobody. One value per
 * task, unlike the list's "assignee" group.
 */
// Raw, qualified names: in a single-table select drizzle leaves column names
// bare, and a bare `epic_id` inside the subqueries would bind to their own table.
const ownerKey = sql<
	string | null
>`coalesce("tasks"."primary_assignee_id", (select ta.user_id from task_assignees as ta where ta.task_id = "tasks"."id" order by ta.created_at, ta.user_id limit 1))`;

/**
 * The epic a task shows (same rule as `epicMatch`): its own live epic, else the
 * live epic of its live parent (never for an epic); null = no epic.
 */
const epicKey = sql<
	string | null
>`case when "tasks"."epic_id" is not null and exists (select 1 from tasks as own_epic where own_epic.id = "tasks"."epic_id" and own_epic.type = 'epic' and own_epic.deleted_at is null) then "tasks"."epic_id" when "tasks"."type" <> 'epic' and "tasks"."parent_id" is not null then (select parent_task.epic_id from tasks as parent_task where parent_task.id = "tasks"."parent_id" and parent_task.deleted_at is null and exists (select 1 from tasks as parent_epic where parent_epic.id = parent_task.epic_id and parent_epic.type = 'epic' and parent_epic.deleted_at is null)) else null end`;

/** One level of "only this group", added on top of the filter. */
function withinSql(
	db: DbOrTx,
	within: ReturnType<typeof withinLevels>[number],
): SQL {
	const { field, key } = within;
	switch (field) {
		case "owner":
			return (
				key === null ? sql`${ownerKey} is null` : sql`${ownerKey} = ${key}`
			) as SQL;
		case "epic":
			return key === null ? epicMatch(db, ["none"]) : epicMatch(db, [key]);
		case "assignee":
			return key === null
				? assigneeMatch(db, [], true)
				: assigneeMatch(db, [key], false);
		case "label":
			return key === null
				? labelMatch(db, [], true)
				: labelMatch(db, [key], false);
		case "statusCategory":
			return categoryMatch(db, [key ?? ""]);
		case "status":
			return eq(tasks.statusId, key ?? "");
		case "priority":
			return eq(tasks.priority, key ?? "");
		case "project":
			return eq(tasks.projectId, key ?? "");
		case "type":
			return eq(tasks.type, key ?? "");
		case "cycle":
			return key === null ? isNull(tasks.cycleId) : eq(tasks.cycleId, key);
		case "milestone":
			return key === null
				? isNull(tasks.milestoneId)
				: eq(tasks.milestoneId, key);
	}
}

// --- order and cursor -------------------------------------------------------

type CursorValue = string | number | null;
interface Cursor {
	f: SortField;
	d: "asc" | "desc";
	v: CursorValue;
	i: string;
}

const badCursor = () =>
	new PulsoError("validation", "El cursor no es válido", { field: "cursor" });

const encodeCursor = (c: Cursor): string => toBase64Url(JSON.stringify(c));

function decodeCursor(text: string, sort: TaskSort): Cursor {
	let parsed: unknown;
	try {
		parsed = JSON.parse(fromBase64Url(text));
	} catch {
		throw badCursor();
	}
	if (typeof parsed !== "object" || parsed === null) throw badCursor();
	const c = parsed as Partial<Cursor>;
	if (typeof c.i !== "string" || c.f !== sort.field || c.d !== sort.dir)
		throw badCursor();
	const expected = SORT_COLUMNS[sort.field].type;
	const v = c.v;
	const ok =
		v === null ? SORT_COLUMNS[sort.field].nullable : typeof v === expected;
	if (v === undefined || !ok) throw badCursor();
	return { f: c.f, d: c.d, v, i: c.i };
}

interface SortColumn {
	expr: SQL | AnyColumn;
	type: "string" | "number";
	nullable: boolean;
	valueOf(row: TaskRow): CursorValue;
}

const SORT_COLUMNS: Record<SortField, SortColumn> = {
	rank: {
		expr: tasks.rank,
		type: "string",
		nullable: false,
		valueOf: (r) => r.rank,
	},
	priority: {
		expr: priorityOrder,
		type: "number",
		nullable: false,
		valueOf: (r) => priorityIndex(r.priority),
	},
	dueDate: {
		expr: tasks.dueDate,
		type: "string",
		nullable: true,
		valueOf: (r) => r.dueDate,
	},
	createdAt: {
		expr: tasks.createdAt,
		type: "number",
		nullable: false,
		valueOf: (r) => r.createdAt,
	},
	updatedAt: {
		expr: tasks.updatedAt,
		type: "number",
		nullable: false,
		valueOf: (r) => r.updatedAt,
	},
	// `search_text` is the normalized title, so titles sort without case or accents.
	title: {
		expr: tasks.searchText,
		type: "string",
		nullable: false,
		valueOf: (r) => r.searchText,
	},
	number: {
		expr: tasks.number,
		type: "number",
		nullable: false,
		valueOf: (r) => r.number,
	},
};

/** Order by the field (empty values last either way), then by id. */
function orderBy(sort: TaskSort): SQL[] {
	const col = SORT_COLUMNS[sort.field];
	const dir = sort.dir === "asc" ? asc : desc;
	const out: SQL[] = [];
	if (col.nullable) out.push(asc(isNull(col.expr as AnyColumn)));
	out.push(dir(col.expr), asc(tasks.id));
	return out;
}

/** Rows strictly after the cursor in `orderBy` order. */
function afterCursor(sort: TaskSort, c: Cursor): SQL {
	const col = SORT_COLUMNS[sort.field];
	const beyond = sort.dir === "asc" ? gt : lt;
	if (c.v === null)
		return and(isNull(col.expr as AnyColumn), gt(tasks.id, c.i)) as SQL;
	const next = or(
		beyond(col.expr as AnyColumn, c.v),
		and(eq(col.expr as AnyColumn, c.v), gt(tasks.id, c.i)),
	) as SQL;
	// Rows without a value come after every row with one.
	return col.nullable ? (or(next, isNull(col.expr as AnyColumn)) as SQL) : next;
}

// --- public services ----------------------------------------------------------

export async function searchTasks(
	ctx: Ctx,
	actor: Actor,
	input: SearchTasksInput,
): Promise<SearchTasksDTO> {
	const data = parseInput(SearchTasksInputSchema, input);
	const scope = await resolveScope(
		ctx,
		actor,
		data.workspaceId,
		data.projectId,
	);
	await assertMilestonesUsable(ctx, actor, scope.workspaceId, data);
	if (scope.projects.length === 0)
		return { items: [], total: 0, nextCursor: null, scopeTotal: 0 };
	const base = inScope(scope);
	const filtered = await filterSql(
		ctx,
		ctx.db,
		actor,
		scope,
		data.filter,
		data.today,
	);
	const matching = [
		base,
		...filtered.where,
		...withinLevels(data.within).map((level) => withinSql(ctx.db, level)),
		...(data.dueBefore
			? [
					and(
						isNotNull(tasks.dueDate),
						lte(tasks.dueDate, data.dueBefore),
					) as SQL,
				]
			: []),
	];
	const where = and(...matching);
	const [{ n: total } = { n: 0 }] = await ctx.db
		.select({ n: count() })
		.from(tasks)
		.where(where);
	const [{ n: scopeTotal } = { n: 0 }] = await ctx.db
		.select({ n: count() })
		.from(tasks)
		.where(base);
	const page = [where];
	if (data.cursor !== undefined)
		page.push(afterCursor(data.sort, decodeCursor(data.cursor, data.sort)));
	const rows = await ctx.db
		.select()
		.from(tasks)
		.where(and(...page))
		.orderBy(...orderBy(data.sort))
		.limit(data.limit + 1);
	const items = rows.slice(0, data.limit);
	const last = items.at(-1);

	const byProject = new Map<string, TaskRow[]>();
	for (const r of items)
		byProject.set(r.projectId, [...(byProject.get(r.projectId) ?? []), r]);
	const summaries = new Map<string, TaskSummaryDTO>();
	const showMilestone = await canSeeMilestones(ctx, actor, scope.workspaceId);
	for (const project of scope.projects) {
		const part = byProject.get(project.id);
		if (!part) continue;
		for (const s of await toTaskSummaries(ctx.db, part, project, showMilestone))
			summaries.set(s.id, s);
	}
	return {
		items: items.flatMap((r) => summaries.get(r.id) ?? []),
		total,
		scopeTotal,
		...(filtered.ignored.length > 0
			? { ignoredConditions: filtered.ignored }
			: {}),
		nextCursor:
			rows.length > data.limit && last
				? encodeCursor({
						f: data.sort.field,
						d: data.sort.dir,
						v: SORT_COLUMNS[data.sort.field].valueOf(last),
						i: last.id,
					})
				: null,
	};
}

export async function countTasks(
	ctx: Ctx,
	actor: Actor,
	input: CountTasksInput,
): Promise<TaskCountsDTO> {
	const data = parseInput(CountTasksInputSchema, input);
	const scope = await resolveScope(
		ctx,
		actor,
		data.workspaceId,
		data.projectId,
	);
	await assertMilestonesUsable(ctx, actor, scope.workspaceId, data);
	if (scope.projects.length === 0)
		return { total: 0, scopeTotal: 0, groups: [] };
	const base = inScope(scope);
	const where = and(
		base,
		...(await filterSql(ctx, ctx.db, actor, scope, data.filter, data.today))
			.where,
	);
	const [{ n: total } = { n: 0 }] = await ctx.db
		.select({ n: count() })
		.from(tasks)
		.where(where);
	const [{ n: scopeTotal } = { n: 0 }] = await ctx.db
		.select({ n: count() })
		.from(tasks)
		.where(base);
	const onlyProject =
		data.projectId === undefined ? undefined : scope.projects[0];
	const groups = await groupCounts(ctx.db, data.groupBy, where, onlyProject);
	if (data.thenBy === undefined) return { total, scopeTotal, groups };
	const pairs = await pairCounts(ctx.db, data.groupBy, data.thenBy, where);
	const subs = new Map<string | null, Group[]>();
	for (const p of pairs)
		subs.set(p.first, [
			...(subs.get(p.first) ?? []),
			{ key: p.second, count: p.n },
		]);
	return {
		total,
		scopeTotal,
		groups: await Promise.all(
			groups.map(async (g) => ({
				...g,
				sub: await sortSub(
					ctx.db,
					data.thenBy ?? "status",
					subs.get(g.key) ?? [],
				),
			})),
		),
	};
}

type Group = TaskCountsDTO["groups"][number];

const byKey = (a: Group, b: Group): number =>
	a.key === b.key
		? 0
		: a.key === null
			? 1
			: b.key === null
				? -1
				: a.key < b.key
					? -1
					: 1;

/** Cycle groups in start-date order (then by id), the group without a cycle last. */
async function sortByCycleStart(db: DbOrTx, groups: Group[]): Promise<Group[]> {
	const ids = groups.flatMap((g) => (g.key === null ? [] : [g.key]));
	const starts = new Map<string, string>();
	if (ids.length > 0) {
		const rows = await db
			.select({ id: cycles.id, startDate: cycles.startDate })
			.from(cycles)
			.where(inArray(cycles.id, ids));
		for (const r of rows) starts.set(r.id, r.startDate);
	}
	const start = (g: Group) =>
		g.key === null ? "\uffff" : (starts.get(g.key) ?? "");
	return [...groups].sort((a, b) => {
		const [sa, sb] = [start(a), start(b)];
		return sa === sb ? byKey(a, b) : sa < sb ? -1 : 1;
	});
}

/** Milestone groups by target date (those without one after), then name; the group without a milestone last. */
async function sortByMilestoneTarget(
	db: DbOrTx,
	groups: Group[],
): Promise<Group[]> {
	const ids = groups.flatMap((g) => (g.key === null ? [] : [g.key]));
	const info = new Map<string, string>();
	if (ids.length > 0) {
		const rows = await db
			.select({
				id: milestones.id,
				targetDate: milestones.targetDate,
				nameKey: milestones.nameKey,
			})
			.from(milestones)
			.where(inArray(milestones.id, ids));
		// A date sorts before "\uffff" (no date); the name breaks ties.
		for (const r of rows)
			info.set(r.id, `${r.targetDate ?? "\uffff"}\u0000${r.nameKey}`);
	}
	const rank = (g: Group) =>
		g.key === null ? "\uffff\uffff" : (info.get(g.key) ?? "");
	return [...groups].sort((a, b) => {
		const [ra, rb] = [rank(a), rank(b)];
		return ra === rb ? byKey(a, b) : ra < rb ? -1 : 1;
	});
}

async function groupCounts(
	db: DbOrTx,
	field: CountTasksInput["groupBy"],
	where: SQL | undefined,
	onlyProject: ProjectRow | undefined,
): Promise<Group[]> {
	let rows: { key: string | null; n: number }[];
	switch (field) {
		case "status":
		case "priority":
		case "type":
		case "project": {
			const col =
				field === "status"
					? tasks.statusId
					: field === "priority"
						? tasks.priority
						: field === "type"
							? tasks.type
							: tasks.projectId;
			rows = await db
				.select({ key: col, n: count() })
				.from(tasks)
				.where(where)
				.groupBy(col);
			break;
		}
		case "cycle":
			rows = await db
				.select({ key: tasks.cycleId, n: count() })
				.from(tasks)
				.where(where)
				.groupBy(tasks.cycleId);
			break;
		case "milestone":
			rows = await db
				.select({ key: tasks.milestoneId, n: count() })
				.from(tasks)
				.where(where)
				.groupBy(tasks.milestoneId);
			break;
		case "statusCategory":
			rows = await db
				.select({ key: statuses.category, n: count() })
				.from(tasks)
				.innerJoin(statuses, eq(statuses.id, tasks.statusId))
				.where(where)
				.groupBy(statuses.category);
			break;
		case "owner":
		case "epic": {
			const key = field === "owner" ? ownerKey : epicKey;
			rows = await db
				.select({ key, n: count() })
				.from(tasks)
				.where(where)
				.groupBy(key);
			break;
		}
		case "assignee":
			rows = await db
				.select({ key: taskAssignees.userId, n: countDistinct(tasks.id) })
				.from(tasks)
				.leftJoin(taskAssignees, eq(taskAssignees.taskId, tasks.id))
				.where(where)
				.groupBy(taskAssignees.userId);
			break;
		case "label":
			rows = await db
				.select({ key: taskLabels.labelId, n: countDistinct(tasks.id) })
				.from(tasks)
				.leftJoin(taskLabels, eq(taskLabels.taskId, tasks.id))
				.where(where)
				.groupBy(taskLabels.labelId);
			break;
	}
	const counted = new Map(rows.filter((r) => r.n > 0).map((r) => [r.key, r.n]));
	if (field === "status" && onlyProject) {
		// A project's board shows every column, empty ones too, in order.
		const all = await db
			.select({ id: statuses.id })
			.from(statuses)
			.where(eq(statuses.projectId, onlyProject.id))
			.orderBy(asc(statuses.position), asc(statuses.id));
		return all.map((s) => ({ key: s.id, count: counted.get(s.id) ?? 0 }));
	}
	const groups = [...counted].map(([key, n]) => ({ key, count: n }));
	if (field === "cycle") return sortByCycleStart(db, groups);
	if (field === "milestone") return sortByMilestoneTarget(db, groups);
	if (field === "priority")
		return groups.sort(
			(a, b) => priorityIndex(a.key ?? "") - priorityIndex(b.key ?? ""),
		);
	return groups.sort(byKey);
}

/** The group key of a task for the fields that give it one value; the joins the others need. */
function keyOf(field: CountTasksInput["groupBy"]): {
	expr: SQL | AnyColumn;
	join?: "assignee" | "label";
} {
	switch (field) {
		case "status":
			return { expr: tasks.statusId };
		case "priority":
			return { expr: tasks.priority };
		case "type":
			return { expr: tasks.type };
		case "project":
			return { expr: tasks.projectId };
		case "cycle":
			return { expr: tasks.cycleId };
		case "milestone":
			return { expr: tasks.milestoneId };
		case "owner":
			return { expr: ownerKey };
		case "epic":
			return { expr: epicKey };
		case "statusCategory":
			return {
				expr: sql`(select st.category from statuses as st where st.id = "tasks"."status_id")`,
			};
		case "assignee":
			return { expr: taskAssignees.userId, join: "assignee" };
		case "label":
			return { expr: taskLabels.labelId, join: "label" };
	}
}

/** Tasks counted by two fields at once (distinct tasks: a multi-valued field repeats a row per value). */
async function pairCounts(
	db: DbOrTx,
	first: CountTasksInput["groupBy"],
	second: CountTasksInput["groupBy"],
	where: SQL | undefined,
): Promise<{ first: string | null; second: string | null; n: number }[]> {
	const [a, b] = [keyOf(first), keyOf(second)];
	const joins = new Set([a.join, b.join]);
	let query = db
		.select({
			first: sql<string | null>`${a.expr}`.as("first_key"),
			second: sql<string | null>`${b.expr}`.as("second_key"),
			n: countDistinct(tasks.id),
		})
		.from(tasks)
		.$dynamic();
	if (joins.has("assignee"))
		query = query.leftJoin(taskAssignees, eq(taskAssignees.taskId, tasks.id));
	if (joins.has("label"))
		query = query.leftJoin(taskLabels, eq(taskLabels.taskId, tasks.id));
	const rows = await query
		.where(where)
		.groupBy(sql`first_key`, sql`second_key`);
	return rows.filter((r) => r.n > 0);
}

/** The second level of a count: columns by position, categories in flow order, the rest as the first level. */
async function sortSub(
	db: DbOrTx,
	field: CountTasksInput["groupBy"],
	groups: Group[],
): Promise<Group[]> {
	switch (field) {
		case "status": {
			const ids = groups.flatMap((g) => (g.key === null ? [] : [g.key]));
			const positions = new Map<string, string>();
			if (ids.length > 0)
				for (const r of await db
					.select({ id: statuses.id, position: statuses.position })
					.from(statuses)
					.where(inArray(statuses.id, ids)))
					positions.set(r.id, r.position);
			const at = (g: Group) => positions.get(g.key ?? "") ?? "";
			return [...groups].sort((x, y) =>
				at(x) === at(y) ? byKey(x, y) : at(x) < at(y) ? -1 : 1,
			);
		}
		case "statusCategory":
			return [...groups].sort(
				(x, y) =>
					STATUS_CATEGORIES.indexOf(x.key as never) -
					STATUS_CATEGORIES.indexOf(y.key as never),
			);
		case "cycle":
			return sortByCycleStart(db, groups);
		case "milestone":
			return sortByMilestoneTarget(db, groups);
		case "priority":
			return [...groups].sort(
				(x, y) => priorityIndex(x.key ?? "") - priorityIndex(y.key ?? ""),
			);
		default:
			return [...groups].sort(byKey);
	}
}
