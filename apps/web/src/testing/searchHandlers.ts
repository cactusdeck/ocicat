import {
	DUE_BUCKETS,
	dueRange,
	FILTER_FIELDS,
	GROUP_FIELDS,
	isCustomFieldFilter,
	normalizeSearch,
	PRIORITIES,
	parseTaskRef,
	SORT_FIELDS,
	STATUS_CATEGORIES,
	TASK_TYPES,
	type TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import { delay, HttpResponse, http } from "msw";
import { cycleStateOf } from "./cycleHandlers";
import type { FakeDb } from "./handlers";
import { served, type TaskHandlerHelpers } from "./taskHandlers";

const BASE = "/api/v1";

/** The fake of `POST /workspaces/:ws/tasks/search` and `/tasks/counts`, copied from `apps/server/src/http/routes/search.ts` and core's `taskSearch.ts`. */

type Condition = { field: string; op: "is" | "is_not"; values: string[] };
type Filter = { conditions: Condition[]; q?: string };
type Sort = { field: string; dir: "asc" | "desc" };
type Within = { field: string; key: string | null };

const CLOSED: Record<string, readonly string[]> = {
	statusCategory: STATUS_CATEGORIES,
	priority: PRIORITIES,
	due: DUE_BUCKETS,
	type: TASK_TYPES,
};

const plain = (s: string) =>
	s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const isRealDate = (s: unknown): s is string => {
	if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
	const d = new Date(`${s}T00:00:00Z`);
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/** The fields a count or a search can split by: a list's groups and `owner` (a person's lane). */
const isQueryGroupField = (field: unknown): field is string =>
	field === "owner" ||
	((GROUP_FIELDS as readonly unknown[]).includes(field) && field !== "none");

/** Fields whose "no value" group has a null key (the server's `NULLABLE_GROUPS`). */
const NULLABLE_GROUPS: readonly string[] = [
	"assignee",
	"owner",
	"label",
	"epic",
	"cycle",
	"milestone",
];

class Invalid extends Error {
	constructor(
		readonly path: (string | number)[],
		message: string,
	) {
		super(message);
	}
}

/** Checks the body like the shared zod schemas do (first issue wins); only the parts the web sends. */
function parseFilter(raw: unknown, path: (string | number)[]): Filter {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw))
		throw new Invalid(
			path,
			"Invalid input: expected object, received undefined",
		);
	const f = raw as { conditions?: unknown; q?: unknown };
	if (!Array.isArray(f.conditions))
		throw new Invalid([...path, "conditions"], "Invalid input: expected array");
	if (f.conditions.length > 10)
		throw new Invalid(
			[...path, "conditions"],
			"Too big: expected array to have <=10 items",
		);
	const seen = new Set<string>();
	const conditions = f.conditions.map((c: unknown, i: number): Condition => {
		const at = [...path, "conditions", i];
		const cond = (c ?? {}) as Record<string, unknown>;
		if (
			!(FILTER_FIELDS as readonly unknown[]).includes(cond.field) &&
			!(typeof cond.field === "string" && isCustomFieldFilter(cond.field))
		)
			throw new Invalid([...at, "field"], "Invalid option");
		if (cond.op !== "is" && cond.op !== "is_not")
			throw new Invalid([...at, "op"], "Invalid option");
		const values = cond.values;
		if (!Array.isArray(values) || values.length < 1 || values.length > 50)
			throw new Invalid([...at, "values"], "Invalid values");
		const closed = CLOSED[cond.field as string];
		const used = new Set<string>();
		values.forEach((v, j) => {
			if (typeof v !== "string" || v.length < 1 || v.length > 100)
				throw new Invalid([...at, "values", j], "Invalid value");
			if (used.has(v))
				throw new Invalid([...at, "values", j], "Repeated value");
			used.add(v);
			if (closed && !closed.includes(v))
				throw new Invalid([...at, "values", j], `Not a valid ${cond.field}`);
		});
		if (seen.has(cond.field as string))
			throw new Invalid([...at, "field"], "Each field can appear only once");
		seen.add(cond.field as string);
		return {
			field: cond.field as string,
			op: cond.op,
			values: values as string[],
		};
	});
	let q: string | undefined;
	if (f.q !== undefined) {
		q = typeof f.q === "string" ? f.q.trim() : "";
		if (q.length < 1 || q.length > 200)
			throw new Invalid([...path, "q"], "Invalid text");
	}
	return { conditions, ...(q !== undefined ? { q } : {}) };
}

function parseCommon(body: Record<string, unknown>) {
	const filter = parseFilter(body.filter, ["filter"]);
	if (!isRealDate(body.today)) throw new Invalid(["today"], "Not a real date");
	if (body.projectId !== undefined && typeof body.projectId !== "string")
		throw new Invalid(["projectId"], "Invalid input: expected string");
	return {
		filter,
		today: body.today,
		projectId: body.projectId as string | undefined,
	};
}

function parseSearch(body: Record<string, unknown>) {
	const common = parseCommon(body);
	const sort = (body.sort ?? {}) as Record<string, unknown>;
	if (!(SORT_FIELDS as readonly unknown[]).includes(sort.field))
		throw new Invalid(
			["sort", "field"],
			`Invalid option: expected one of ${SORT_FIELDS.map((s) => `"${s}"`).join("|")}`,
		);
	if (sort.dir !== "asc" && sort.dir !== "desc")
		throw new Invalid(["sort", "dir"], "Invalid option");
	// `within` is one group or a list of one or two levels (a lane, then a column).
	let within: Within[] | undefined;
	if (body.within !== undefined) {
		const list = Array.isArray(body.within);
		const raw = (list ? body.within : [body.within]) as unknown[];
		if (list && (raw.length < 1 || raw.length > 2))
			throw new Invalid(["within"], "Invalid input");
		within = raw.map((level, i) => {
			const at = list ? ["within", i] : ["within"];
			const w = (level ?? {}) as Record<string, unknown>;
			if (!isQueryGroupField(w.field))
				throw new Invalid([...at, "field"], "Invalid option");
			if (w.key !== null && (typeof w.key !== "string" || w.key === ""))
				throw new Invalid([...at, "key"], "Invalid key");
			if (w.key === null && !NULLABLE_GROUPS.includes(w.field))
				throw new Invalid(
					[...at, "key"],
					"Only assignee, label, epic, cycle and milestone groups can be empty",
				);
			return { field: w.field, key: w.key as string | null };
		});
	}
	// The due-date window (`CalendarDate.optional()` each): a day that does not exist is refused.
	for (const field of ["dueBefore", "dueAfter"] as const)
		if (body[field] !== undefined && !isRealDate(body[field]))
			throw new Invalid([field], "Not a real date");
	const limit = body.limit === undefined ? 50 : body.limit;
	if (
		typeof limit !== "number" ||
		!Number.isInteger(limit) ||
		limit < 1 ||
		limit > 200
	)
		throw new Invalid(
			["limit"],
			typeof limit === "number" && limit > 200
				? "Too big: expected number to be <=200"
				: "Invalid limit",
		);
	if (body.cursor !== undefined && typeof body.cursor !== "string")
		throw new Invalid(["cursor"], "Invalid input: expected string");
	const dueBefore = body.dueBefore as string | undefined;
	const dueAfter = body.dueAfter as string | undefined;
	// The schema's refinement, once every field is valid: a window that ends before it starts.
	if (dueAfter !== undefined && dueBefore !== undefined && dueAfter > dueBefore)
		throw new Invalid(
			["dueAfter"],
			"dueAfter must not be later than dueBefore",
		);
	return {
		...common,
		sort: { field: sort.field as string, dir: sort.dir } as Sort,
		within,
		dueBefore,
		dueAfter,
		limit,
		cursor: body.cursor as string | undefined,
	};
}

function parseCounts(body: Record<string, unknown>) {
	const common = parseCommon(body);
	const expected = `Invalid option: expected one of ${[
		...GROUP_FIELDS.filter((g) => g !== "none"),
		"owner",
	]
		.map((g) => `"${g}"`)
		.join("|")}`;
	if (!isQueryGroupField(body.groupBy))
		throw new Invalid(["groupBy"], expected);
	if (body.thenBy !== undefined && !isQueryGroupField(body.thenBy))
		throw new Invalid(["thenBy"], expected);
	if (body.thenBy !== undefined && body.thenBy === body.groupBy)
		throw new Invalid(["thenBy"], "thenBy must differ from groupBy");
	return {
		...common,
		groupBy: body.groupBy,
		thenBy: body.thenBy as string | undefined,
	};
}

const PRIORITY_INDEX = new Map(PRIORITIES.map((p, i) => [p as string, i]));

export function searchHandlers(db: FakeDb, h: TaskHandlerHelpers) {
	const { err } = h;

	const invalid = (e: Invalid) => {
		const field = e.path.join(".");
		return err(
			422,
			"validation",
			`Valor no válido en «${field}»: ${e.message}`,
			{ field, issues: [{ field, path: e.path, message: e.message }] },
		);
	};

	/** The projects the request reads, or the error the server answers (workspace, then project). */
	const scopeOf = (
		wsRef: string | readonly string[] | undefined,
		projectId: string | undefined,
	) => {
		const workspace = h.ws(wsRef);
		if (!workspace || !h.roleIn(workspace.id))
			return {
				reply: err(404, "not_found", "No encontramos ese espacio de trabajo"),
			};
		if (projectId !== undefined) {
			const project = db.projects.find(
				(p) => p.id === projectId && p.workspaceId === workspace.id,
			);
			if (!project || !h.canRead(project))
				return { reply: err(404, "not_found", "No encontramos ese proyecto") };
			return { workspace, projects: [project] };
		}
		return {
			workspace,
			projects: db.projects.filter(
				(p) =>
					p.workspaceId === workspace.id &&
					p.archivedAt === null &&
					h.canRead(p),
			),
		};
	};

	/** The server's `assertMilestonesUsable`: a guest has no milestone to filter, group or drill into. */
	const milestoneBlocked = (
		workspaceId: string,
		use: {
			filter: { conditions: { field: string }[] };
			within?: { field: string }[] | undefined;
			groupBy?: string;
			thenBy?: string | undefined;
		},
	) =>
		h.roleIn(workspaceId) === "guest" &&
		(use.filter.conditions.some((c) => c.field === "milestone") ||
			use.within?.some((w) => w.field === "milestone") ||
			use.groupBy === "milestone" ||
			use.thenBy === "milestone")
			? err(422, "validation", "Ese campo no está disponible", {
					field: "milestone",
				})
			: null;

	const categoryOf = (task: TaskSummaryDTO) =>
		db.statuses.find((s) => s.id === task.statusId)?.category;

	const matchesCondition = (
		task: TaskSummaryDTO,
		c: Condition,
		today: string,
	): boolean => {
		const has = (id: string) => c.values.includes(id);
		let match: boolean;
		if (isCustomFieldFilter(c.field)) {
			const field = db.customFields.find(
				(f) => f.id === c.field.slice("cf:".length),
			);
			// A field that no longer exists is left out of the search.
			if (!field) return true;
			const value = db.fieldValues[task.id]?.[field.id];
			match =
				(value !== undefined && has(String(value))) ||
				(value === undefined && has("none"));
			return c.op === "is_not" ? !match : match;
		}
		switch (c.field) {
			case "status":
				match = has(task.statusId);
				break;
			case "statusCategory":
				match = has(categoryOf(task) ?? "");
				break;
			case "priority":
				match = has(task.priority);
				break;
			case "project":
				match = has(task.projectId);
				break;
			case "type":
				match = has(task.type);
				break;
			case "epic": {
				// The epic the task shows: its own live one, else its parent's.
				const shown = served(db, task);
				const epic = shown.epicId ?? shown.parentEpicId;
				match =
					c.values.some((v) => v !== "none" && epic === v) ||
					(has("none") && epic === null);
				break;
			}
			case "cycle": {
				// The server's `cycleMatch`: ids, `none`, `current` (an open cycle that holds `today`) and
				// `backlog` (no cycle, or one that has ended or been closed).
				const held = db.cycles.find((cycle) => cycle.id === task.cycleId);
				const current = held && cycleStateOf(held, today) === "active";
				const over =
					held &&
					(cycleStateOf(held, today) === "ended" ||
						cycleStateOf(held, today) === "closed");
				match =
					c.values.some(
						(v) =>
							v !== "none" &&
							v !== "current" &&
							v !== "backlog" &&
							task.cycleId === v,
					) ||
					(has("none") && task.cycleId === null) ||
					(has("current") && current === true) ||
					(has("backlog") && (task.cycleId === null || over === true));
				break;
			}
			case "milestone":
				// The server's `milestoneMatch`: ids and `none`.
				match =
					c.values.some((v) => v !== "none" && task.milestoneId === v) ||
					(has("none") && task.milestoneId === null);
				break;
			case "assignee":
			case "label": {
				const owned = c.field === "assignee" ? task.assigneeIds : task.labelIds;
				const ids = c.values.flatMap((v) => {
					if (v === "none") return [];
					if (v === "me" && c.field === "assignee")
						return db.session ? [db.session] : [];
					return [v];
				});
				match =
					owned.some((id) => ids.includes(id)) ||
					(has("none") && owned.length === 0);
				break;
			}
			case "due":
				match = c.values.some((b) => {
					if (b === "none") return task.dueDate === null;
					if (b === "overdue")
						return (
							task.dueDate !== null &&
							task.dueDate < today &&
							task.completedAt === null
						);
					const { from, to } = dueRange(
						b as "today" | "this_week" | "next_week" | "later",
						today,
						db.theme.weekStartsOn,
					);
					return (
						task.dueDate !== null &&
						task.dueDate >= from &&
						(to === null || task.dueDate <= to)
					);
				});
				break;
			default:
				match = false;
		}
		return c.op === "is_not" ? !match : match;
	};

	const matchesText = (
		task: TaskSummaryDTO,
		q: string,
		projects: { id: string; key: string }[],
	) => {
		const ref = parseTaskRef(q);
		if (ref) {
			const owners = projects
				.filter((p) => p.key === ref.key || db.oldKeys[ref.key] === p.id)
				.map((p) => p.id);
			if (owners.length > 0)
				return owners.includes(task.projectId) && task.number === ref.number;
		}
		return plain(task.title).includes(plain(q));
	};

	/** The server's lane keys: a person's lane (primary, else first assigned) and the epic shown. */
	const ownerOf = (task: TaskSummaryDTO) =>
		task.primaryAssigneeId ?? task.assigneeIds[0] ?? null;
	const epicOf = (task: TaskSummaryDTO) => {
		const shown = served(db, task);
		return shown.epicId ?? shown.parentEpicId;
	};

	const matchesWithin = (task: TaskSummaryDTO, w: Within) => {
		switch (w.field) {
			case "owner":
				return ownerOf(task) === w.key;
			case "epic":
				return epicOf(task) === w.key;
			case "assignee":
				return w.key === null
					? task.assigneeIds.length === 0
					: task.assigneeIds.includes(w.key);
			case "label":
				return w.key === null
					? task.labelIds.length === 0
					: task.labelIds.includes(w.key);
			case "statusCategory":
				return categoryOf(task) === w.key;
			case "status":
				return task.statusId === w.key;
			case "priority":
				return task.priority === w.key;
			case "project":
				return task.projectId === w.key;
			case "type":
				return task.type === w.key;
			case "cycle":
				return task.cycleId === w.key;
			case "milestone":
				return task.milestoneId === w.key;
			default:
				return false;
		}
	};

	const inScope = (projects: { id: string }[]) => {
		const ids = new Set(projects.map((p) => p.id));
		return db.tasks.filter((x) => ids.has(x.projectId));
	};

	const matching = (
		projects: { id: string; key: string }[],
		filter: Filter,
		today: string,
		within: Within[] = [],
	) =>
		inScope(projects).filter(
			(task) =>
				filter.conditions.every((c) => matchesCondition(task, c, today)) &&
				(filter.q === undefined || matchesText(task, filter.q, projects)) &&
				within.every((level) => matchesWithin(task, level)),
		);

	const sortValue = (
		task: TaskSummaryDTO,
		field: string,
	): string | number | null => {
		switch (field) {
			case "rank":
				return task.rank;
			case "priority":
				return PRIORITY_INDEX.get(task.priority) ?? 99;
			case "dueDate":
				return task.dueDate;
			case "createdAt":
				return task.createdAt;
			case "updatedAt":
				return task.updatedAt;
			case "title":
				return plain(task.title);
			default:
				return task.number;
		}
	};
	/** Empty values last in both directions, then by id ascending. */
	const compare = (a: TaskSummaryDTO, b: TaskSummaryDTO, sort: Sort) => {
		const x = sortValue(a, sort.field);
		const y = sortValue(b, sort.field);
		if (x === null || y === null) {
			if (x !== y) return x === null ? 1 : -1;
		} else if (x !== y) {
			return (x < y ? -1 : 1) * (sort.dir === "asc" ? 1 : -1);
		}
		return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
	};

	const encodeCursor = (task: TaskSummaryDTO, sort: Sort) =>
		btoa(
			JSON.stringify({
				f: sort.field,
				d: sort.dir,
				v: sortValue(task, sort.field),
				i: task.id,
			}),
		);
	const decodeCursor = (text: string, sort: Sort) => {
		try {
			const c = JSON.parse(atob(text)) as {
				f: string;
				d: string;
				v: string | number | null;
				i: string;
			};
			if (c.f === sort.field && c.d === sort.dir && typeof c.i === "string")
				return c;
		} catch {
			// falls through to the same error
		}
		return null;
	};

	const countsByGroup = (
		tasks: TaskSummaryDTO[],
		field: string,
		onlyProjectId: string | undefined,
	) => {
		const tally = new Map<string | null, number>();
		const add = (key: string | null) =>
			tally.set(key, (tally.get(key) ?? 0) + 1);
		for (const task of tasks) {
			switch (field) {
				case "status":
					add(task.statusId);
					break;
				case "owner":
					add(ownerOf(task));
					break;
				case "epic":
					add(epicOf(task));
					break;
				case "statusCategory":
					add(categoryOf(task) ?? null);
					break;
				case "priority":
					add(task.priority);
					break;
				case "project":
					add(task.projectId);
					break;
				case "type":
					add(task.type);
					break;
				case "cycle":
					add(task.cycleId);
					break;
				case "milestone":
					add(task.milestoneId);
					break;
				case "assignee":
					if (task.assigneeIds.length === 0) add(null);
					for (const id of task.assigneeIds) add(id);
					break;
				case "label":
					if (task.labelIds.length === 0) add(null);
					for (const id of task.labelIds) add(id);
					break;
			}
		}
		if (field === "status" && onlyProjectId !== undefined) {
			return db.statuses
				.filter((s) => s.projectId === onlyProjectId)
				.sort((a, b) => (a.position < b.position ? -1 : 1))
				.map((s) => ({
					key: s.id as string | null,
					count: tally.get(s.id) ?? 0,
				}));
		}
		const groups = [...tally].map(([key, count]) => ({ key, count }));
		if (field === "priority")
			return groups.sort(
				(a, b) =>
					(PRIORITY_INDEX.get(a.key ?? "") ?? 99) -
					(PRIORITY_INDEX.get(b.key ?? "") ?? 99),
			);
		// Cycles in start-date order, the group without a cycle last.
		if (field === "cycle") {
			const start = (key: string | null) =>
				key === null
					? "\uffff"
					: (db.cycles.find((c) => c.id === key)?.startDate ?? "");
			return groups.sort((a, b) =>
				start(a.key) < start(b.key) ? -1 : start(a.key) > start(b.key) ? 1 : 0,
			);
		}
		// Milestones by target date (those without one after), then name; the group without one last.
		if (field === "milestone") {
			const order = (key: string | null) => {
				const m = db.milestones.find((x) => x.id === key);
				return key === null
					? "\uffff\uffff"
					: `${m?.targetDate ?? "\uffff"}\u0000${normalizeSearch(m?.name ?? "")}`;
			};
			return groups.sort((a, b) =>
				order(a.key) < order(b.key) ? -1 : order(a.key) > order(b.key) ? 1 : 0,
			);
		}
		return groups.sort((a, b) =>
			a.key === b.key
				? 0
				: a.key === null
					? 1
					: b.key === null
						? -1
						: a.key < b.key
							? -1
							: 1,
		);
	};

	/** The server's `sortSub`: columns by position, categories in flow order, the rest as counted. */
	const sortSub = (
		groups: { key: string | null; count: number }[],
		field: string,
	) => {
		if (field === "status") {
			const at = (key: string | null) =>
				db.statuses.find((s) => s.id === key)?.position ?? "";
			return [...groups].sort((a, b) =>
				at(a.key) < at(b.key) ? -1 : at(a.key) > at(b.key) ? 1 : 0,
			);
		}
		if (field === "statusCategory")
			return [...groups].sort(
				(a, b) =>
					STATUS_CATEGORIES.indexOf(a.key as never) -
					STATUS_CATEGORIES.indexOf(b.key as never),
			);
		return groups;
	};

	const readBody = async (request: Request) => {
		const body = await h.rec("POST", request);
		return (
			body && typeof body === "object" && !Array.isArray(body) ? body : {}
		) as Record<string, unknown>;
	};

	return [
		http.post(
			`${BASE}/workspaces/:ws/tasks/search`,
			async ({ request, params }) => {
				const body = await readBody(request);
				if (!h.me()) return h.unauth();
				let input: ReturnType<typeof parseSearch>;
				try {
					input = parseSearch(body);
				} catch (e) {
					if (e instanceof Invalid) return invalid(e);
					throw e;
				}
				const scope = scopeOf(params.ws, input.projectId);
				if ("reply" in scope) return scope.reply;
				const blocked = milestoneBlocked(scope.workspace.id, input);
				if (blocked) return blocked;
				const bad = h.failure("POST", `/workspaces/${params.ws}/tasks/search`);
				if (bad) return bad;
				if (db.searchLatency) await delay(db.searchLatency);
				const cursor =
					input.cursor === undefined
						? undefined
						: decodeCursor(input.cursor, input.sort);
				if (input.cursor !== undefined && cursor === null)
					return err(422, "validation", "El cursor no es válido", {
						field: "cursor",
					});
				const scopeTotal = inScope(scope.projects).length;
				const all = matching(
					scope.projects,
					input.filter,
					input.today,
					input.within,
				)
					// Core's `dueBefore`/`dueAfter`: only tasks with a due date inside the window.
					.filter(
						(x) =>
							(input.dueBefore === undefined ||
								(x.dueDate !== null && x.dueDate <= input.dueBefore)) &&
							(input.dueAfter === undefined ||
								(x.dueDate !== null && x.dueDate >= input.dueAfter)),
					)
					.sort((a, b) => compare(a, b, input.sort));
				let start = 0;
				if (cursor) {
					start = all.findIndex((x) => {
						const v = sortValue(x, input.sort.field);
						if (cursor.v === null) {
							return v === null && x.id > cursor.i;
						}
						if (v === null) return true;
						const dir = input.sort.dir === "asc" ? 1 : -1;
						if (v !== cursor.v) return (v > cursor.v ? 1 : -1) * dir > 0;
						return x.id > cursor.i;
					});
					if (start === -1) start = all.length;
				}
				const items = all.slice(start, start + input.limit);
				const last = items[items.length - 1];
				const ignored = input.filter.conditions
					.filter(
						(c) =>
							isCustomFieldFilter(c.field) &&
							!db.customFields.some((f) => `cf:${f.id}` === c.field),
					)
					.map((c) => c.field);
				return HttpResponse.json({
					...(ignored.length > 0 ? { ignoredConditions: ignored } : {}),
					items: items.map((x) => served(db, x)),
					total: all.length,
					nextCursor:
						start + input.limit < all.length && last
							? encodeCursor(last, input.sort)
							: null,
					scopeTotal,
				});
			},
		),

		http.post(
			`${BASE}/workspaces/:ws/tasks/counts`,
			async ({ request, params }) => {
				const body = await readBody(request);
				if (!h.me()) return h.unauth();
				let input: ReturnType<typeof parseCounts>;
				try {
					input = parseCounts(body);
				} catch (e) {
					if (e instanceof Invalid) return invalid(e);
					throw e;
				}
				const scope = scopeOf(params.ws, input.projectId);
				if ("reply" in scope) return scope.reply;
				const blocked = milestoneBlocked(scope.workspace.id, input);
				if (blocked) return blocked;
				const bad = h.failure("POST", `/workspaces/${params.ws}/tasks/counts`);
				if (bad) return bad;
				if (db.latency > 0) await delay(db.latency);
				const tasks = matching(scope.projects, input.filter, input.today);
				const groups = countsByGroup(tasks, input.groupBy, input.projectId);
				const { thenBy } = input;
				return HttpResponse.json({
					total: tasks.length,
					scopeTotal: inScope(scope.projects).length,
					// With `thenBy`, each group's tasks split again (only the pairs that have tasks).
					groups: thenBy
						? groups.map((g) => ({
								...g,
								sub: sortSub(
									countsByGroup(
										tasks.filter((task) =>
											matchesWithin(task, { field: input.groupBy, key: g.key }),
										),
										thenBy,
										undefined,
									).filter((s) => s.count > 0),
									thenBy,
								),
							}))
						: groups,
				});
			},
		),
	];
}
