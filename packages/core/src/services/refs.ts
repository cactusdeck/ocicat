import {
	CalendarDate,
	type CycleDTO,
	FIELD_NUMBER_ABS_MAX,
	FIELD_TEXT_MAX,
	type FieldValue,
	type FieldValuesInput,
	MAX_FIELD_VALUES_PER_CALL,
	normalizeSearch,
	OcicatError,
	type Text,
} from "@ocicat/shared";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	labels,
	memberships,
	milestones,
	projectKeys,
	tasks,
	users,
} from "../db/schema";
import { assertCan, can } from "../policy";
import { loadFieldDTOs } from "./customFields";
import { listCycles } from "./cycles";
import { assertMilestoneAccess } from "./milestoneAccess";
import {
	loadProjectFor,
	loadStatusDTOs,
	type ProjectRow,
	readableProjects,
} from "./projects";
import { maskEmail, REF_VALID_MAX, type RefOption } from "./refOptions";
import { loadTaskFor, resolveTask, type TaskRow } from "./taskReads";
import { resolveWorkspace } from "./workspaces";

export { maskEmail, REF_VALID_MAX, type RefOption } from "./refOptions";

export interface HumanRefs {
	/** `PUL-12` (current or old key, any case) or a task id. */
	task?: string;
	/** Project key, name or id. */
	project?: string;
	/** Status name (or id) inside the task's project, or the given project. */
	status?: string;
	/** `me`/`yo`, e-mail, name or id. */
	people?: string[];
	/** Label name or id. */
	labels?: string[];
	/** `KEY-N` of an epic (or its id); `none` clears the epic. */
	epic?: string;
	/**
	 * A cycle of the project: `current`, `next`, `previous`, its number or its
	 * name; `none` and `backlog` mean no cycle (and filter differently).
	 */
	cycle?: string;
	/** A milestone name (or id); `none` clears it. Not for guests: `not_found`. */
	milestone?: string;
	/**
	 * Custom field values by field name (needs a project or task): text,
	 * number, `YYYY-MM-DD`, an option name or a person as in `people`; null clears.
	 */
	fields?: Record<string, unknown>;
}

export interface Resolved {
	workspaceId: string;
	task?: TaskRow;
	/** The given project, else the task's. */
	project?: ProjectRow;
	statusId?: string;
	people?: string[];
	labels?: string[];
	/** The epic's task id; null for `none`. */
	epicId?: string | null;
	/**
	 * The cycle's id for a write; null for `none` and `backlog`. Undefined when
	 * it cannot be known (`current` as a filter without a project).
	 */
	cycleId?: string | null;
	/** The value of a `cycle` filter condition: an id, `current`, `none` or `backlog`. */
	cycleFilter?: string;
	/** The milestone's id; null for `none`. */
	milestoneId?: string | null;
	/** Field id -> value, ready for `fields` of a task input. */
	fields?: FieldValuesInput;
}

type RefField = keyof HumanRefs;

interface Candidate extends RefOption {
	/** Extra exact-match keys (already normalized), tried after id and before name. */
	keys?: string[];
}

const PERSON = { es: "a la persona", en: "the person" };

function fail(
	field: string,
	message: Text,
	options: Candidate[],
	needle: string,
): OcicatError {
	const n = normalizeSearch(needle);
	const sorted = [...options].sort((a, b) => {
		const ai = normalizeSearch(a.name).includes(n) ? 0 : 1;
		const bi = normalizeSearch(b.name).includes(n) ? 0 : 1;
		return ai - bi || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
	});
	return new OcicatError("validation", message, {
		field,
		valid: sorted
			.slice(0, REF_VALID_MAX)
			.map(({ id, name, hint }) => ({ id, name, hint })),
	});
}

/**
 * Picks the one candidate a reference means: id first, then exact keys
 * (e-mail, project key), then the normalized name. Nothing or several
 * matches is a `validation` error listing options.
 */
function pick(
	field: string,
	label: Text,
	ref: string,
	options: Candidate[],
	matchPool: Candidate[] = options,
): Candidate {
	const raw = ref.trim();
	const norm = normalizeSearch(raw);
	const tiers: Candidate[][] = [
		matchPool.filter((c) => c.id === raw),
		matchPool.filter((c) => norm !== "" && c.keys?.includes(norm)),
		matchPool.filter((c) => norm !== "" && normalizeSearch(c.name) === norm),
	];
	const found = tiers.find((t) => t.length > 0) ?? [];
	if (found.length === 1 && found[0]) return found[0];
	if (found.length > 1)
		throw fail(
			field,
			{
				es: `«${raw}» coincide con varias opciones (${label.es}); indica el id o un dato más preciso`,
				en: `“${raw}” matches several options (${label.en}); give the id or something more precise`,
			},
			found,
			raw,
		);
	throw fail(
		field,
		{
			es: `No encontramos ${label.es} «${raw}»`,
			en: `We could not find ${label.en} “${raw}”`,
		},
		options,
		raw,
	);
}

async function resolveProjectRef(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	ref: string,
	field: string,
): Promise<ProjectRow> {
	const [live, archived] = await Promise.all([
		readableProjects(ctx, actor, workspaceId),
		readableProjects(ctx, actor, workspaceId, ctx.db, { archived: true }),
	]);
	const readable = [...live, ...archived];
	const oldKeys = await ctx.db
		.select({ key: projectKeys.key, projectId: projectKeys.projectId })
		.from(projectKeys)
		.where(eq(projectKeys.workspaceId, workspaceId));
	const candidates: (Candidate & { row: ProjectRow })[] = readable.map((p) => ({
		id: p.id,
		name: p.name,
		hint: p.key,
		row: p,
		keys: [
			normalizeSearch(p.key),
			...oldKeys
				.filter((k) => k.projectId === p.id)
				.map((k) => normalizeSearch(k.key)),
		],
	}));
	const hit = pick(
		field,
		{ es: "el proyecto", en: "the project" },
		ref,
		candidates,
	);
	const found = candidates.find((c) => c.id === hit.id);
	if (!found) throw new Error("unreachable");
	return found.row;
}

async function resolveStatusRef(
	ctx: Ctx,
	project: ProjectRow,
	ref: string,
	field: string,
): Promise<string> {
	const rows = await loadStatusDTOs(ctx.db, project.id);
	const hit = pick(
		field,
		{
			es: `el estado en el proyecto ${project.key}`,
			en: `the status in project ${project.key}`,
		},
		ref,
		rows.map((s) => ({ id: s.id, name: s.name, hint: s.category })),
	);
	return hit.id;
}

async function personCandidates(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
): Promise<Candidate[]> {
	const rows = await ctx.db
		.select({
			id: users.id,
			name: users.name,
			email: users.email,
			disabledAt: users.disabledAt,
		})
		.from(memberships)
		.innerJoin(users, eq(users.id, memberships.userId))
		.where(eq(memberships.workspaceId, workspaceId));
	const sees = await can(ctx, actor, "member.read", {
		type: "workspace",
		workspaceId,
	});
	return rows
		.filter(
			(r) =>
				r.disabledAt === null &&
				(sees || (actor.kind === "user" && r.id === actor.userId)),
		)
		.map((r) => ({
			id: r.id,
			name: r.name,
			hint: maskEmail(r.email),
			keys: r.email === null ? [] : [normalizeSearch(r.email)],
		}));
}

/**
 * Turns the human references an agent writes into ids, with the rights of
 * `actor` (a token's workspace and project list included): nothing outside
 * what the actor reads is resolved, and none of it shows up in `details.valid`.
 * Nothing found or several found: `validation` with `details.field` and
 * `details.valid` (up to 20 `{ id, name, hint }`; e-mails masked).
 * `opts.fields` renames the field reported in errors (e.g. `people` -> `assignees`).
 */
export async function resolveRefs(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
	refs: HumanRefs,
	opts: {
		fields?: Partial<Record<RefField, string>>;
		/** The caller's day (`YYYY-MM-DD`) for `current`, `next` and `previous`; the UTC day of the clock by default. */
		today?: string;
		/** `filter`: `current` needs no project. Default `write`. */
		cycleFor?: "write" | "filter";
	} = {},
): Promise<Resolved> {
	const ws = await resolveWorkspace(ctx.db, workspace);
	await assertCan(ctx, actor, "workspace.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const f = (k: RefField): string => opts.fields?.[k] ?? k;
	const out: Resolved = { workspaceId: ws.id };

	if (refs.task !== undefined) {
		try {
			const row = await resolveTask(ctx.db, ws.id, refs.task);
			out.task = (
				await loadTaskFor(ctx, actor, row.id, "project.read", ctx.db)
			).task;
		} catch (e) {
			if (e instanceof OcicatError && e.code === "not_found")
				throw new OcicatError(
					"validation",
					{
						es: `No encontramos la tarea «${refs.task.trim()}»`,
						en: `We could not find the task “${refs.task.trim()}”`,
					},
					{ field: f("task"), valid: [] },
				);
			throw e;
		}
	}

	if (refs.project !== undefined) {
		out.project = await resolveProjectRef(
			ctx,
			actor,
			ws.id,
			refs.project,
			f("project"),
		);
		if (out.task && out.task.projectId !== out.project.id)
			throw new OcicatError(
				"validation",
				{
					es: `La tarea ${refs.task?.trim()} no es del proyecto ${out.project.key}`,
					en: `Task ${refs.task?.trim()} is not in project ${out.project.key}`,
				},
				{ field: f("project"), valid: [] },
			);
	} else if (out.task) {
		out.project = await loadProjectFor(
			ctx,
			actor,
			out.task.projectId,
			"project.read",
		);
	}

	if (refs.status !== undefined) {
		if (!out.project)
			throw new OcicatError(
				"validation",
				{
					es: "Para resolver un estado indica el proyecto o la tarea",
					en: "To resolve a status, give the project or the task",
				},
				{ field: f("status"), valid: [] },
			);
		out.statusId = await resolveStatusRef(
			ctx,
			out.project,
			refs.status,
			f("status"),
		);
	}

	if (refs.people !== undefined) {
		const candidates = await personCandidates(ctx, actor, ws.id);
		const ids: string[] = [];
		for (const ref of refs.people) {
			const wanted = normalizeSearch(ref);
			const id =
				(wanted === "me" || wanted === "yo") && actor.kind === "user"
					? actor.userId
					: null;
			const hit =
				id !== null
					? pick(f("people"), PERSON, id, candidates)
					: pick(f("people"), PERSON, ref, candidates);
			if (!ids.includes(hit.id)) ids.push(hit.id);
		}
		out.people = ids;
	}

	if (refs.labels !== undefined) {
		const rows = await ctx.db
			.select({ id: labels.id, name: labels.name, color: labels.color })
			.from(labels)
			.where(and(eq(labels.workspaceId, ws.id)));
		const candidates = rows.map((l) => ({
			id: l.id,
			name: l.name,
			hint: l.color,
		}));
		const ids: string[] = [];
		for (const ref of refs.labels) {
			const hit = pick(
				f("labels"),
				{ es: "la etiqueta", en: "the label" },
				ref,
				candidates,
			);
			if (!ids.includes(hit.id)) ids.push(hit.id);
		}
		out.labels = ids;
	}
	if (refs.epic !== undefined)
		out.epicId = await resolveEpicRef(
			ctx,
			actor,
			ws.id,
			out.project,
			refs.epic,
			f("epic"),
		);

	if (refs.cycle !== undefined) {
		const cycle = await resolveCycleRef(
			ctx,
			actor,
			out.project,
			refs.cycle,
			f("cycle"),
			opts.today ?? new Date(ctx.now()).toISOString().slice(0, 10),
			opts.cycleFor ?? "write",
		);
		out.cycleFilter = cycle.filter;
		if (cycle.id !== undefined) out.cycleId = cycle.id;
	}
	if (refs.milestone !== undefined)
		out.milestoneId = await resolveMilestoneRef(
			ctx,
			actor,
			ws.id,
			refs.milestone,
			f("milestone"),
		);

	if (refs.fields !== undefined) {
		if (!out.project)
			throw new OcicatError(
				"validation",
				{
					es: "Para resolver campos indica el proyecto o la tarea",
					en: "To resolve fields, give the project or the task",
				},
				{ field: f("fields"), valid: [] },
			);
		out.fields = await resolveFieldValues(
			ctx,
			actor,
			ws.id,
			out.project,
			refs.fields,
			f("fields"),
		);
	}
	return out;
}

const CYCLE_NUMBER = /^(?:ciclo|cycle|#)\s*(\d+)$/;

/** How a cycle shows up in `details.valid`: `#3 active 2026-03-02..2026-03-15`. */
const cycleHint = (c: CycleDTO) =>
	`#${c.number} ${c.state} ${c.startDate}..${c.endDate}`;

/**
 * The cycle a reference means. `none` and `backlog` are no cycle (null) but
 * filter differently. `current` is the cycle active today, `next` the first
 * one that has not started, `previous` the latest one that ended or closed;
 * anything else is a number or a name of the project's cycles.
 */
async function resolveCycleRef(
	ctx: Ctx,
	actor: Actor,
	project: ProjectRow | undefined,
	ref: string,
	field: string,
	today: string,
	mode: "write" | "filter",
): Promise<{ id: string | null | undefined; filter: string }> {
	const key = normalizeSearch(ref);
	if (key === "none" || key === "backlog") return { id: null, filter: key };
	if (key === "current" && mode === "filter")
		return { id: undefined, filter: "current" };
	if (!project)
		throw new OcicatError(
			"validation",
			{
				es: `Para resolver el ciclo «${ref.trim()}» indica el proyecto o la tarea`,
				en: `To resolve the cycle “${ref.trim()}”, give the project or the task`,
			},
			{
				field,
				valid: mode === "filter" ? ["current", "none", "backlog"] : [],
			},
		);
	const all = await listCycles(ctx, actor, project.id, {
		today,
		include: "all",
	});
	const open = all.filter((c) => c.state !== "closed");
	const options: Candidate[] = open.map((c) => ({
		id: c.id,
		name: c.name ?? String(c.number),
		hint: cycleHint(c),
		keys: [String(c.number)],
	}));
	const reject = (message: Text) =>
		new OcicatError("validation", message, {
			field,
			valid: options
				.slice(0, REF_VALID_MAX)
				.map(({ id, name, hint }) => ({ id, name, hint })),
		});
	const relative: Record<string, CycleDTO | undefined> = {
		current: all.find((c) => c.state === "active"),
		next: all.find((c) => c.state === "upcoming"),
		previous: [...all]
			.reverse()
			.find((c) => c.state === "ended" || c.state === "closed"),
	};
	if (key in relative) {
		const hit = relative[key];
		if (hit) return { id: hit.id, filter: hit.id };
		throw reject(
			key === "next"
				? {
						es: `El proyecto ${project.key} no tiene un ciclo siguiente: créalo con create_cycle`,
						en: `Project ${project.key} has no next cycle: create it with create_cycle`,
					}
				: {
						es: `El proyecto ${project.key} no tiene un ciclo «${key}»`,
						en: `Project ${project.key} has no “${key}” cycle`,
					},
		);
	}
	const byNumber = CYCLE_NUMBER.exec(key)?.[1];
	const candidates: Candidate[] = all.map((c) => ({
		id: c.id,
		name: c.name ?? String(c.number),
		hint: cycleHint(c),
		keys: [String(c.number)],
	}));
	const hit = pick(
		field,
		{
			es: `el ciclo en el proyecto ${project.key}`,
			en: `the cycle in project ${project.key}`,
		},
		byNumber ?? ref,
		options,
		candidates,
	);
	return { id: hit.id, filter: hit.id };
}

/** The milestone a reference means (`none` is null). Whoever may not read milestones gets `not_found`. */
async function resolveMilestoneRef(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	ref: string,
	field: string,
): Promise<string | null> {
	await assertMilestoneAccess(ctx, actor, workspaceId, "milestone.read");
	if (normalizeSearch(ref) === "none") return null;
	const rows = await ctx.db
		.select({
			id: milestones.id,
			name: milestones.name,
			targetDate: milestones.targetDate,
			closedAt: milestones.closedAt,
		})
		.from(milestones)
		.where(eq(milestones.workspaceId, workspaceId))
		.orderBy(asc(milestones.nameKey));
	const toCandidate = (m: (typeof rows)[number]): Candidate => ({
		id: m.id,
		name: m.name,
		hint: m.targetDate ?? "",
	});
	return pick(
		field,
		{ es: "el hito", en: "the milestone" },
		ref,
		rows.filter((m) => m.closedAt === null).map(toCandidate),
		rows.map(toCandidate),
	).id;
}

/** The epic a reference means (`none` is null); it must be a live epic of the project when one is given. */
async function resolveEpicRef(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	project: ProjectRow | undefined,
	ref: string,
	field: string,
): Promise<string | null> {
	if (normalizeSearch(ref) === "none") return null;
	const reject = async (message: Text) => {
		const epics = project
			? await ctx.db
					.select({ id: tasks.id, title: tasks.title, number: tasks.number })
					.from(tasks)
					.where(
						and(
							eq(tasks.projectId, project.id),
							eq(tasks.type, "epic"),
							isNull(tasks.deletedAt),
						),
					)
					.orderBy(asc(tasks.number))
					.limit(REF_VALID_MAX)
			: [];
		return new OcicatError("validation", message, {
			field,
			valid: epics.map((e) => ({
				id: e.id,
				name: `${project?.key}-${e.number}`,
				hint: e.title,
			})),
		});
	};
	let epic: TaskRow;
	try {
		const row = await resolveTask(ctx.db, workspaceId, ref);
		epic = (await loadTaskFor(ctx, actor, row.id, "project.read", ctx.db)).task;
	} catch (e) {
		if (e instanceof OcicatError && e.code === "not_found")
			throw await reject({
				es: `No encontramos la épica «${ref.trim()}»`,
				en: `We could not find the epic “${ref.trim()}”`,
			});
		throw e;
	}
	if (epic.type !== "epic")
		throw await reject({
			es: `«${ref.trim()}» no es una épica`,
			en: `“${ref.trim()}” is not an epic`,
		});
	if (project && epic.projectId !== project.id)
		throw await reject({
			es: `La épica «${ref.trim()}» no es del proyecto ${project.key}`,
			en: `The epic “${ref.trim()}” is not in project ${project.key}`,
		});
	return epic.id;
}

const invalidValue = (field: string, message: Text) =>
	new OcicatError("validation", message, { field });

/** Field names and option or person names into the ids a task input carries. */
async function resolveFieldValues(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	project: ProjectRow,
	input: Record<string, unknown>,
	field: string,
): Promise<FieldValuesInput> {
	const entries = Object.entries(input);
	if (entries.length > MAX_FIELD_VALUES_PER_CALL)
		throw invalidValue(field, {
			es: `Como máximo ${MAX_FIELD_VALUES_PER_CALL} campos por llamada`,
			en: `At most ${MAX_FIELD_VALUES_PER_CALL} fields per call`,
		});
	const defs = await loadFieldDTOs(ctx.db, project.id);
	const defCandidates = defs.map((d) => ({
		id: d.id,
		name: d.name,
		hint: d.kind,
	}));
	let people: Candidate[] | undefined;
	const out: FieldValuesInput = {};
	for (const [name, raw] of entries) {
		const hit = pick(
			`${field}.${name}`,
			{
				es: `el campo personalizado en el proyecto ${project.key}`,
				en: `the custom field in project ${project.key}`,
			},
			name,
			defCandidates,
		);
		const def = defs.find((d) => d.id === hit.id);
		if (!def) throw new Error("unreachable");
		const key = `${field}.${def.name}`;
		let value: FieldValue = null;
		if (raw !== null) {
			switch (def.kind) {
				case "text":
					if (typeof raw !== "string" || raw.trim().length > FIELD_TEXT_MAX)
						throw invalidValue(key, {
							es: `Este campo es de texto (hasta ${FIELD_TEXT_MAX} caracteres)`,
							en: `This is a text field (up to ${FIELD_TEXT_MAX} characters)`,
						});
					value = raw;
					break;
				case "number":
					if (
						typeof raw !== "number" ||
						!Number.isFinite(raw) ||
						Math.abs(raw) > FIELD_NUMBER_ABS_MAX
					)
						throw invalidValue(key, {
							es: "Este campo es un número finito (hasta 1e12 en valor absoluto)",
							en: "This field takes a finite number (up to 1e12 in absolute value)",
						});
					value = raw;
					break;
				case "date":
					if (typeof raw !== "string" || !CalendarDate.safeParse(raw).success)
						throw invalidValue(key, {
							es: "Este campo es una fecha real AAAA-MM-DD",
							en: "This field takes a real date, YYYY-MM-DD",
						});
					value = raw;
					break;
				case "select":
					if (typeof raw !== "string")
						throw invalidValue(key, {
							es: "Este campo es una opción (su nombre)",
							en: "This field takes an option (its name)",
						});
					value = pick(
						key,
						{
							es: `la opción del campo ${def.name}`,
							en: `the option of field ${def.name}`,
						},
						raw,
						def.options.map((o) => ({ id: o.id, name: o.name, hint: o.color })),
					).id;
					break;
				default: {
					if (typeof raw !== "string")
						throw invalidValue(key, {
							es: "Este campo es una persona (nombre o e-mail)",
							en: "This field takes a person (name or email)",
						});
					people ??= await personCandidates(ctx, actor, workspaceId);
					const wanted = normalizeSearch(raw);
					const ref =
						(wanted === "me" || wanted === "yo") && actor.kind === "user"
							? actor.userId
							: raw;
					value = pick(key, PERSON, ref, people).id;
				}
			}
		}
		out[def.id] = value;
	}
	return out;
}
