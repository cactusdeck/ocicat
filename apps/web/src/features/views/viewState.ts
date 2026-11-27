import {
	DUE_BUCKETS,
	FILTER_FIELDS,
	GROUP_FIELDS,
	type GroupField,
	isBuiltInLayout,
	isCustomFieldFilter,
	LANE_FIELDS,
	type Lanes,
	PRIORITIES,
	SORT_FIELDS,
	STATUS_CATEGORIES,
	type TaskFilter,
	type TaskSort,
	type ViewConfig,
	type ViewLayout,
} from "@cactusdeck/pulso-shared";
import { useCallback, useContext, useMemo, useRef } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { ShellContext } from "../shell/ShellContext";

/**
 * The state of a task view lives in the address:
 *   f=assignee:me,u2;priority!:low;due:overdue   (conditions; `!` before `:` is "is not")
 *   q=text · sort=dueDate.desc · group=assignee · lanes=assignee (boards only)
 * The layout is part of the route, not of the query, and `view` / `peek` belong to other code.
 */
const OWNED = ["f", "q", "sort", "group", "lanes"] as const;

/** Mirrors `MAX_FILTER_VALUES`, `MAX_FILTER_CONDITIONS` and the `q` limit of the shared schema. */
export const MAX_FILTER_VALUES = 50;
const MAX_CONDITIONS = 10;
const MAX_Q = 200;
const MAX_VALUE_LENGTH = 100;
const MAX_FIELD_LENGTH = 110;

type Condition = TaskFilter["conditions"][number];

const CLOSED: Record<string, readonly string[] | undefined> = {
	statusCategory: STATUS_CATEGORIES,
	priority: PRIORITIES,
	due: DUE_BUCKETS,
};

// Only the characters that separate things are escaped, so ids stay readable in the address.
const escapeValue = (v: string) =>
	v
		.replace(/%/g, "%25")
		.replace(/,/g, "%2C")
		.replace(/;/g, "%3B")
		.replace(/:/g, "%3A");
const unescapeValue = (v: string) =>
	v
		.replace(/%2C/g, ",")
		.replace(/%3B/g, ";")
		.replace(/%3A/g, ":")
		.replace(/%25/g, "%");

function parseConditions(text: string): Condition[] {
	const conditions: Condition[] = [];
	const seen = new Set<string>();
	for (const part of text.split(";")) {
		const colon = part.indexOf(":");
		if (colon < 1) continue;
		let name = part.slice(0, colon);
		const op = name.endsWith("!") ? "is_not" : "is";
		if (op === "is_not") name = name.slice(0, -1);
		// A custom field's name has a colon (`cf:<id>`), written escaped.
		name = unescapeValue(name);
		const field: string | undefined =
			FILTER_FIELDS.find((f) => f === name) ??
			(isCustomFieldFilter(name) && name.length <= MAX_FIELD_LENGTH
				? name
				: undefined);
		if (!field || seen.has(field)) continue;
		const closed = CLOSED[field];
		const values: string[] = [];
		for (const raw of part.slice(colon + 1).split(",")) {
			const value = unescapeValue(raw);
			if (value === "" || value.length > MAX_VALUE_LENGTH) continue;
			if (closed && !closed.includes(value)) continue;
			if (values.includes(value) || values.length >= MAX_FILTER_VALUES)
				continue;
			values.push(value);
		}
		if (values.length === 0) continue;
		seen.add(field);
		conditions.push({ field, op, values });
		if (conditions.length >= MAX_CONDITIONS) break;
	}
	return conditions;
}

const writeConditions = (conditions: readonly Condition[]) =>
	conditions
		.map(
			(c) =>
				`${escapeValue(c.field)}${c.op === "is_not" ? "!" : ""}:${c.values.map(escapeValue).join(",")}`,
		)
		.join(";");

function parseSort(text: string): TaskSort | null {
	const dot = text.lastIndexOf(".");
	const field = SORT_FIELDS.find((f) => f === text.slice(0, dot));
	const dir = text.slice(dot + 1);
	if (dot < 1 || !field || (dir !== "asc" && dir !== "desc")) return null;
	return { field, dir };
}

/**
 * Where a layout lives below a project: `board`, `list`, or an extension's page,
 * `view/ext:<id>.<name>`.
 */
export const layoutSegment = (layout: ViewLayout): string =>
	isBuiltInLayout(layout) ? layout : `view/${layout}`;

/**
 * The layout a saved view opens with on a project: its own, unless it is an extension's that
 * `brought` does not have here (no extension, or one without it); then the list.
 */
export const openableLayout = (
	layout: ViewLayout,
	brought: (layout: string) => boolean,
): ViewLayout => (isBuiltInLayout(layout) || brought(layout) ? layout : "list");

const sameConditions = (a: readonly Condition[], b: readonly Condition[]) =>
	writeConditions(a) === writeConditions(b);

/** The view the address describes; what it does not say comes from `defaults`. Never throws: what is invalid is ignored. */
export function parseView(
	params: URLSearchParams,
	defaults: ViewConfig,
): ViewConfig {
	const f = params.get("f");
	const q = params.get("q");
	const sort = params.get("sort");
	const group = params.get("group");
	// Only a present and empty `f=` clears the default filters; text that parses to nothing is ignored.
	const parsed = f === null || f === "" ? [] : parseConditions(f);
	const conditions =
		f === null || (f !== "" && parsed.length === 0)
			? defaults.filter.conditions
			: parsed;
	const text =
		q === null ? defaults.filter.q : q.slice(0, MAX_Q).trim() || undefined;
	const groupBy: GroupField =
		GROUP_FIELDS.find((g) => g === group) ?? defaults.groupBy;
	// Only a board has lanes; "none" is left out, as in a view saved before lanes existed.
	const lanesParam = params.get("lanes");
	const lanes: Lanes | undefined =
		defaults.layout !== "board"
			? undefined
			: lanesParam === "none"
				? undefined
				: (LANE_FIELDS.find((l) => l === lanesParam) ?? defaults.lanes);
	return {
		layout: defaults.layout,
		filter: { conditions, ...(text ? { q: text } : {}) },
		sort: (sort === null ? null : parseSort(sort)) ?? defaults.sort,
		groupBy,
		...(lanes && lanes !== "none" ? { lanes } : {}),
	};
}

/**
 * The query for `config`: only what differs from `defaults`. `keep` is the current query, whose
 * parameters this module does not own (`view`, `peek`) pass through. A filter that is empty where
 * the default has conditions or text is written as `f=` / `q=` (present and empty).
 */
export function writeView(
	config: ViewConfig,
	defaults: ViewConfig,
	keep?: URLSearchParams,
): URLSearchParams {
	const out = new URLSearchParams(keep);
	for (const key of OWNED) out.delete(key);
	const { conditions, q } = config.filter;
	if (!sameConditions(conditions, defaults.filter.conditions)) {
		out.set("f", writeConditions(conditions));
	}
	if (q !== defaults.filter.q) out.set("q", q ?? "");
	if (
		config.sort.field !== defaults.sort.field ||
		config.sort.dir !== defaults.sort.dir
	) {
		out.set("sort", `${config.sort.field}.${config.sort.dir}`);
	}
	if (config.groupBy !== defaults.groupBy) out.set("group", config.groupBy);
	if ((config.lanes ?? "none") !== (defaults.lanes ?? "none"))
		out.set("lanes", config.lanes ?? "none");
	return out;
}

/**
 * A guest does not see milestones: whatever an address, a shared link or a saved view says about
 * them is left out (no condition, no grouping), silently. The server refuses them anyway.
 */
export function withoutMilestones(config: ViewConfig): ViewConfig {
	return {
		...config,
		filter: {
			...config.filter,
			conditions: config.filter.conditions.filter(
				(c) => c.field !== "milestone",
			),
		},
		groupBy: config.groupBy === "milestone" ? "none" : config.groupBy,
	};
}

export interface ViewState {
	config: ViewConfig;
	/**
	 * Replaces the filter, or derives it from the current one (`(current) => next`; several calls in one
	 * tick chain). Only a change to the text `q` replaces the history entry; the rest adds one.
	 */
	setFilter(filter: TaskFilter | ((current: TaskFilter) => TaskFilter)): void;
	setSort(sort: TaskSort): void;
	setGroupBy(groupBy: GroupField): void;
	/** The swimlanes of a board ("none" takes them away). */
	setLanes(lanes: Lanes): void;
	/** Moves to the route of another layout (see `layoutPath`); without it there is nowhere to go. */
	setLayout(layout: ViewLayout): void;
	/** True when each layout has a route here (`layoutPath` was given). */
	routesLayouts: boolean;
	/** Takes every condition and the text off (the sort and the grouping stay). */
	clear(): void;
	/** The address says nothing of its own: this is the default view. */
	isDefault: boolean;
	/** The saved view this one started from (`?view=`), if the address names one. */
	viewId: string | null;
	/**
	 * Goes to `config` (a saved view's, say) and names `viewId` as where it came from. When the layout
	 * differs from this page's it moves to that layout's route (see `layoutPath`). Adds a history
	 * entry unless `replace`.
	 */
	open(
		config: ViewConfig,
		viewId: string | null,
		options?: { replace?: boolean },
	): void;
	/** Names (or, with null, forgets) the saved view the address started from; the rest stays. */
	setViewId(viewId: string | null): void;
}

/**
 * The view of the current page, read from and written to the address. Pass a stable `defaults`
 * (a module constant or a memo). `layoutPath` maps a layout to the path of its route (the query
 * travels along); the layout itself is `defaults.layout`.
 */
export function useViewState(
	defaults: ViewConfig,
	options: {
		layoutPath?: (layout: ViewLayout) => string;
		/**
		 * The defaults of another layout's page, when they differ from these (the workspace's list
		 * and board): a view opened there is written against them.
		 */
		defaultsOf?: (layout: ViewLayout) => ViewConfig;
	} = {},
): ViewState {
	const [params, setParams] = useSearchParams();
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const { layoutPath, defaultsOf } = options;
	// Read without throwing: a view state can live outside the shell (then nobody is a guest).
	const isGuest = useContext(ShellContext)?.isGuest === true;
	const read = useCallback(
		(query: URLSearchParams) => {
			const parsed = parseView(query, defaults);
			return isGuest ? withoutMilestones(parsed) : parsed;
		},
		[defaults, isGuest],
	);
	const config = useMemo(() => read(params), [params, read]);
	// What the address will be once the router commits: calls in one tick chain on it.
	const latest = useRef(params);
	latest.current = params;
	const update = useCallback(
		(
			change: (current: ViewConfig) => ViewConfig,
			replaceWhen?: (current: ViewConfig, next: ViewConfig) => boolean,
		) => {
			const current = read(latest.current);
			const next = change(current);
			const query = writeView(next, defaults, latest.current);
			latest.current = query;
			setParams(query, { replace: replaceWhen?.(current, next) ?? false });
		},
		[setParams, defaults, read],
	);
	const setFilter = useCallback(
		(filter: TaskFilter | ((current: TaskFilter) => TaskFilter)) =>
			update(
				(current) => ({
					...current,
					filter:
						typeof filter === "function" ? filter(current.filter) : filter,
				}),
				(current, next) =>
					sameConditions(next.filter.conditions, current.filter.conditions),
			),
		[update],
	);
	const setSort = useCallback(
		(sort: TaskSort) => update((current) => ({ ...current, sort })),
		[update],
	);
	const setGroupBy = useCallback(
		(groupBy: GroupField) => update((current) => ({ ...current, groupBy })),
		[update],
	);
	const setLanes = useCallback(
		(lanes: Lanes) =>
			update(({ lanes: _old, ...current }) =>
				lanes === "none" ? current : { ...current, lanes },
			),
		[update],
	);
	const setLayout = useCallback(
		(layout: ViewLayout) => {
			if (!layoutPath) return;
			navigate({ pathname: layoutPath(layout), search: params.toString() });
		},
		[layoutPath, navigate, params],
	);
	const clear = useCallback(
		() => update((current) => ({ ...current, filter: { conditions: [] } })),
		[update],
	);
	const isDefault = useMemo(
		() => OWNED.every((key) => !params.has(key)),
		[params],
	);
	const viewId = params.get("view") || null;
	const open = useCallback(
		(
			target: ViewConfig,
			id: string | null,
			opts: { replace?: boolean } = {},
		) => {
			const keep = new URLSearchParams();
			if (id) keep.set("view", id);
			const elsewhere = layoutPath && target.layout !== defaults.layout;
			const query = writeView(
				isGuest ? withoutMilestones(target) : target,
				elsewhere && defaultsOf ? defaultsOf(target.layout) : defaults,
				keep,
			);
			latest.current = query;
			const to = elsewhere ? layoutPath(target.layout) : pathname;
			const search = query.toString();
			navigate(
				{ pathname: to, search: search ? `?${search}` : "" },
				{ replace: opts.replace === true },
			);
		},
		[defaults, defaultsOf, isGuest, layoutPath, navigate, pathname],
	);
	const setViewId = useCallback(
		(id: string | null) => {
			const query = new URLSearchParams(latest.current);
			if (id) query.set("view", id);
			else query.delete("view");
			latest.current = query;
			setParams(query, { replace: true });
		},
		[setParams],
	);
	return {
		config,
		setFilter,
		setSort,
		setGroupBy,
		setLanes,
		setLayout,
		routesLayouts: layoutPath !== undefined,
		clear,
		isDefault,
		viewId,
		open,
		setViewId,
	};
}
