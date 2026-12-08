import {
	type Actor,
	type Ctx,
	requireUser,
	schema,
} from "@cactusdeck/pulso-core";
import {
	type ActivityItemDTO,
	type CustomFieldDTO,
	DEFAULT_LOCALE,
	type FieldValue,
	MCP_TEXT_MAX,
	type NotificationDTO,
	PulsoError,
	type TaskDetailDTO,
	type TaskLinkDTO,
	type TaskSummaryDTO,
	type TaskWarning,
	type Text,
	textIn,
	truncateByCodePoints,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";

/*
 * What an agent reads: compact JSON (essential fields, empty ones left out),
 * names instead of ids, long text clipped with a notice, errors that say what
 * failed and what is valid, in the language of the token's owner.
 * "Tokens" are measured as characters / 4: no tokenizer, no new dependency.
 */

export type McpLocale = "es" | "en";

/** The most a single text field returns with `detail: "full"` (the MCP input maximum). */
export const MCP_FULL_TEXT_MAX = 10_000;
/** A list response never goes past this: 16,000 characters is about 4,000 tokens. */
export const MAX_RESPONSE_CHARS = 16_000;

export const approxTokens = (text: string): number =>
	Math.ceil(text.length / 4);

export const pick = (locale: McpLocale, es: string, en: string): string =>
	locale === "es" ? es : en;

/**
 * The stored language of the person `actor` names, even one who can no longer
 * act (disabled, token revoked or expired); English when there is none.
 * Never throws: `actor` comes back from a module's store.
 */
export async function storedLocale(ctx: Ctx, actor: Actor): Promise<McpLocale> {
	try {
		if (actor.kind !== "user" || typeof actor.userId !== "string")
			return DEFAULT_LOCALE;
		const [row] = await ctx.db
			.select({ locale: schema.users.locale })
			.from(schema.users)
			.where(eq(schema.users.id, actor.userId))
			.limit(1);
		return row?.locale === "es" || row?.locale === "en"
			? row.locale
			: DEFAULT_LOCALE;
	} catch {
		return DEFAULT_LOCALE;
	}
}

/** The language of the token's owner: theirs when it is one Pulso speaks, else English. */
export async function localeOf(ctx: Ctx, actor: Actor): Promise<McpLocale> {
	const { locale } = await requireUser(ctx.db, actor);
	return locale === "es" || locale === "en" ? locale : DEFAULT_LOCALE;
}

/** A long text cut by code points, with a notice of how to read the rest. */
export function clip(
	text: string,
	locale: McpLocale,
	opts: { full: boolean; ask: string },
): string {
	const cut = truncateByCodePoints(
		text,
		opts.full ? MCP_FULL_TEXT_MAX : MCP_TEXT_MAX,
	);
	if (!cut.truncated) return text;
	const shown = cut.text.length === 0 ? 0 : Array.from(cut.text).length;
	const notice = opts.full
		? pick(
				locale,
				`[Recortado: ${shown} de ${cut.total} caracteres, el máximo de este campo.]`,
				`[Truncated: ${shown} of ${cut.total} characters, the maximum for this field.]`,
			)
		: pick(
				locale,
				`[Recortado: ${shown} de ${cut.total} caracteres. Para leerlo entero usa ${opts.ask}.]`,
				`[Truncated: ${shown} of ${cut.total} characters. To read all of it use ${opts.ask}.]`,
			);
	return `${cut.text}\n${notice}`;
}

const HEADLINE: Record<string, Text> = {
	validation: { es: "Valor no válido", en: "Invalid value" },
	not_found: { es: "No encontrado", en: "Not found" },
	forbidden: { es: "Sin permiso", en: "Not allowed" },
	conflict: { es: "Conflicto", en: "Conflict" },
	rate_limited: { es: "Demasiadas llamadas", en: "Too many calls" },
	unauthenticated: { es: "Sin sesión válida", en: "Not signed in" },
	expired: { es: "Caducado", en: "Expired" },
	setup_token_required: { es: "Sin permiso", en: "Not allowed" },
	storage_full: { es: "Sin espacio en el servidor", en: "Server out of space" },
	too_large: { es: "Demasiado grande", en: "Too large" },
	timeout: { es: "Tiempo agotado", en: "Timed out" },
};

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

function validList(valid: unknown): string | null {
	if (!Array.isArray(valid) || valid.length === 0) return null;
	const parts = valid.flatMap((v: unknown) => {
		if (typeof v === "string") return [v];
		if (typeof v === "object" && v !== null) {
			const { name, hint } = v as { name?: unknown; hint?: unknown };
			if (typeof name === "string")
				return [typeof hint === "string" ? `${name} (${hint})` : name];
		}
		return [];
	});
	return parts.length > 0 ? parts.join(", ") : null;
}

/**
 * An actionable error: what failed, which field, what values are valid, when
 * to retry. Headline and body are in `locale` (a plain-string error has one
 * body for both).
 */
export function errorText(
	err: unknown,
	locale: McpLocale,
	/** What the app is called (`appNameOf`). */
	app: string,
): string {
	if (!(err instanceof PulsoError))
		return pick(
			locale,
			`Error inesperado. Inténtalo de nuevo; si sigue fallando, avisa a la persona que administra ${app}.`,
			`Unexpected error. Try again; if it keeps failing, tell whoever runs ${app}.`,
		);
	const headline = HEADLINE[err.code] ?? "Error";
	const lines = [`${textIn(headline, locale)}: ${textIn(err.text, locale)}`];
	const d = err.details ?? {};
	const field = str(d.field);
	if (field) lines.push(`${pick(locale, "Campo", "Field")}: ${field}`);
	if (Array.isArray(d.fields))
		lines.push(
			`${pick(locale, "Campos", "Fields")}: ${d.fields.filter((f) => typeof f === "string").join(", ")}`,
		);
	const task = str(d.task);
	if (task) lines.push(`${pick(locale, "Tarea", "Task")}: ${task}`);
	if (typeof d.index === "number")
		lines.push(`${pick(locale, "Elemento", "Item")}: ${d.index + 1}`);
	const valid = validList(d.valid);
	if (valid)
		lines.push(`${pick(locale, "Valores válidos", "Valid values")}: ${valid}`);
	if (typeof d.max === "number")
		lines.push(`${pick(locale, "Máximo", "Maximum")}: ${d.max}`);
	const held = d.claimedBy;
	if (typeof held === "object" && held !== null) {
		const name = str((held as { name?: unknown }).name);
		if (name) {
			const until =
				typeof d.expiresAt === "number"
					? new Date(d.expiresAt).toISOString()
					: null;
			lines.push(
				`${pick(locale, "Tomada por", "Claimed by")}: ${name}${until ? ` (${pick(locale, "hasta", "until")} ${until})` : ""}`,
			);
		}
	}
	if (typeof d.retryAfterSeconds === "number")
		lines.push(
			pick(
				locale,
				`Reintenta en ${d.retryAfterSeconds} s`,
				`Retry in ${d.retryAfterSeconds} s`,
			),
		);
	return lines.join("\n");
}

export type ToolReply = {
	content: { type: "text"; text: string }[];
	isError?: boolean;
};

export const failure = (text: string): ToolReply => ({
	content: [{ type: "text", text }],
	isError: true,
});

/**
 * Compact JSON. A response with a list that would pass `MAX_RESPONSE_CHARS` is
 * shortened (its cursor dropped, because it would skip what was cut) and says
 * which `limit` to repeat the call with.
 */
export function respond(
	value: Record<string, unknown>,
	locale: McpLocale,
	opts: { list?: string } = {},
): ToolReply {
	let text = JSON.stringify(value);
	const key = opts.list;
	const list = key === undefined ? undefined : value[key];
	if (
		text.length > MAX_RESPONSE_CHARS &&
		key !== undefined &&
		Array.isArray(list)
	) {
		let keep = list.length;
		const { nextCursor: _dropped, ...rest } = value;
		const build = (n: number): string => {
			const notice = pick(
				locale,
				`Respuesta recortada a ${n} de ${list.length} elementos para ser compacta; repite la llamada con limit ${n} (o menos) para recibirlos por páginas.`,
				`Response cut to ${n} of ${list.length} items to stay compact; repeat the call with limit ${n} (or less) to get them in pages.`,
			);
			return JSON.stringify({ ...rest, [key]: list.slice(0, n), notice });
		};
		text = build(keep);
		while (text.length > MAX_RESPONSE_CHARS && keep > 1) {
			keep = Math.max(1, Math.floor(keep * 0.8));
			text = build(keep);
		}
	}
	return { content: [{ type: "text", text }] };
}

/**
 * One "Aviso: ..." line per column that a write left over its WIP limit (the
 * same column once, whatever the number of tasks that carry it).
 */
export function warningLines(
	tasks: { warnings?: TaskWarning[] }[],
	names: Names,
	locale: McpLocale,
): string[] {
	const seen = new Map<string, TaskWarning>();
	for (const t of tasks)
		for (const w of t.warnings ?? []) seen.set(w.statusId, w);
	return [...seen.values()].map((w) => {
		const name = names.status.get(w.statusId)?.name ?? names.unknown;
		return pick(
			locale,
			`Aviso: la columna «${name}» supera su límite de trabajo en curso (${w.count} de ${w.limit}).`,
			`Warning: the "${name}" column is over its work-in-progress limit (${w.count} of ${w.limit}).`,
		);
	});
}

/** `{ warnings: [...] }` when there are lines, nothing otherwise. */
export const warningsField = (lines: string[]): { warnings?: string[] } =>
	lines.length > 0 ? { warnings: lines } : {};

/** Where a task's ids turn into the names an agent reads. */
export interface Names {
	status: Map<string, { name: string; category: string }>;
	person: Map<string, string>;
	label: Map<string, string>;
	/** Epic id -> `KEY-N`. */
	epic: Map<string, string>;
	/** Cycle id -> number and name. */
	cycle: Map<string, { number: number; name: string | null }>;
	/** Milestone id -> name. */
	milestone: Map<string, string>;
	/** Shown for an id that has no name (a person who left, a deleted label): never the raw id. */
	unknown: string;
}

/** Empty lookups: every id shows as the localized placeholder. */
export const NO_NAMES = (locale: McpLocale): Names => ({
	status: new Map(),
	person: new Map(),
	label: new Map(),
	epic: new Map(),
	cycle: new Map(),
	milestone: new Map(),
	unknown: pick(locale, "(desconocido)", "(unknown)"),
});

const iso = (ms: number): string => new Date(ms).toISOString();

/** The essential fields of a task; `full` adds ids, dates and counts. Empty fields are left out. */
export function compactTask(
	t: TaskSummaryDTO,
	names: Names,
	full: boolean,
): Record<string, unknown> {
	const out: Record<string, unknown> = {
		ref: t.ref,
		title: t.title,
		status: names.status.get(t.statusId)?.name ?? names.unknown,
	};
	if (t.type !== "task") out.type = t.type;
	if (t.priority !== "none") out.priority = t.priority;
	const epic = t.epicId ? names.epic.get(t.epicId) : undefined;
	if (epic) out.epic = epic;
	// A sub-task without its own shows its parent's epic, marked as inherited (not stored).
	const fromParent =
		!t.epicId && t.parentEpicId ? names.epic.get(t.parentEpicId) : undefined;
	if (fromParent) out.epicFromParent = fromParent;
	const cycle = t.cycleId ? names.cycle.get(t.cycleId) : undefined;
	if (cycle) {
		out.cycle = cycle.number;
		if (cycle.name) out.cycleName = cycle.name;
	}
	const milestone = t.milestoneId
		? names.milestone.get(t.milestoneId)
		: undefined;
	if (milestone) out.milestone = milestone;
	const assignees = t.assigneeIds.map(
		(id) => names.person.get(id) ?? names.unknown,
	);
	if (assignees.length > 0) out.assignees = assignees;
	const labels = t.labelIds.map((id) => names.label.get(id) ?? names.unknown);
	if (labels.length > 0) out.labels = labels;
	if (t.dueDate) out.due = t.dueDate;
	if (t.claim)
		out.claim = {
			by: t.claim.name,
			until: iso(t.claim.expiresAt),
		};
	if (full) {
		out.id = t.id;
		if (t.startDate) out.start = t.startDate;
		if (t.estimate !== null) out.estimate = t.estimate;
		if (t.subtasks.total > 0)
			out.subtasks = `${t.subtasks.done}/${t.subtasks.total}`;
		out.createdAt = iso(t.createdAt);
		out.updatedAt = iso(t.updatedAt);
		if (t.completedAt !== null) out.completedAt = iso(t.completedAt);
		const category = names.status.get(t.statusId)?.category;
		if (category) out.statusCategory = category;
	}
	return out;
}

/** "blocks OPN-3", "blocked by OPN-1", "relates OPN-4", "duplicates …", "duplicated by …". */
function relationLine(r: TaskDetailDTO["relations"][number]): string {
	const out = r.direction === "outgoing";
	const verb =
		r.type === "blocks"
			? out
				? "blocks"
				: "blocked by"
			: r.type === "duplicates"
				? out
					? "duplicates"
					: "duplicated by"
				: "relates";
	return `${verb} ${r.task.ref}`;
}

/** Field values as `{ field name: readable value }`: option and person names, not ids. Undefined when there are none. */
export function namedFields(
	values: Record<string, FieldValue>,
	defs: CustomFieldDTO[],
	names: Names,
): Record<string, string | number> | undefined {
	const out: Record<string, string | number> = {};
	for (const def of defs) {
		const v = values[def.id];
		if (v === undefined || v === null) continue;
		if (def.kind === "select")
			out[def.name] =
				def.options.find((o) => o.id === v)?.name ?? names.unknown;
		else if (def.kind === "person")
			out[def.name] = names.person.get(String(v)) ?? names.unknown;
		else out[def.name] = v;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

/** Attachments listed by `get_issue`; the rest are counted, to keep the answer small. */
const ATTACHMENTS_SHOWN = 20;
/** Links (pull requests, commits) listed by `get_issue`; the rest are counted. */
const LINKS_SHOWN = 20;

/** A linked pull request (`owner/repo#12`) or commit (`owner/repo@abc1234`). */
function linkLine(l: TaskLinkDTO): Record<string, unknown> {
	return {
		kind: l.kind,
		ref: l.kind === "pr" ? `${l.repo}#${l.number}` : `${l.repo}@${l.sha}`,
		title: l.title,
		state: l.state,
		...(l.author ? { author: l.author } : {}),
		url: l.url,
	};
}

/** A task as `get_issue` shows it (description clipped unless `full`). */
export function compactDetail(
	t: TaskDetailDTO,
	names: Names,
	locale: McpLocale,
	full: boolean,
	defs: CustomFieldDTO[] = [],
): Record<string, unknown> {
	const out = compactTask(t, names, full);
	if (t.description !== "")
		out.description = clip(t.description, locale, {
			full,
			ask: 'get_issue with detail "full"',
		});
	if (!full) {
		if (t.startDate) out.start = t.startDate;
		if (t.estimate !== null) out.estimate = t.estimate;
		if (t.subtasks.total > 0)
			out.subtasks = `${t.subtasks.done}/${t.subtasks.total}`;
	}
	if (t.parent) out.parent = t.parent.ref;
	if (t.epic) out.epic = t.epic.ref;
	if (t.epicTaskCount) out.epicTasks = t.epicTaskCount;
	const fieldLines = namedFields(t.fields, defs, names);
	if (fieldLines) out.fields = fieldLines;
	if (t.relations.length > 0) out.relations = t.relations.map(relationLine);
	if (t.hiddenRelationCount > 0) out.hiddenRelations = t.hiddenRelationCount;
	if (t.attachments.length > 0) {
		out.attachments = t.attachments.slice(0, ATTACHMENTS_SHOWN).map((a) => ({
			id: a.id,
			name: a.name,
			size: a.size,
			contentType: a.contentType,
		}));
		const more = t.attachments.length - ATTACHMENTS_SHOWN;
		if (more > 0) out.moreAttachments = more;
	}
	if (t.links.length > 0) {
		out.links = t.links.slice(0, LINKS_SHOWN).map(linkLine);
		const more = t.links.length - LINKS_SHOWN;
		if (more > 0) out.moreLinks = more;
	}
	return out;
}

/**
 * A notice as the inbox lists it: what happened (`kind`: mention, assigned,
 * comment, status or created), on which task, who did it and when. `kind`
 * says it all; there is no text per kind.
 */
export function compactNotice(n: NotificationDTO): Record<string, unknown> {
	const out: Record<string, unknown> = { id: n.id, kind: n.kind };
	if (n.task) {
		out.task = n.task.ref;
		out.title = n.task.title;
	}
	if (n.actor) out.by = n.actor.name;
	out.at = iso(n.createdAt);
	if (n.readAt !== null) out.read = true;
	return out;
}

/** Long text in a history event's data stops here (the full text is in `get_issue`). */
const EVENT_TEXT_MAX = 200;

function shortData(value: unknown): unknown {
	if (typeof value === "string") {
		const chars = Array.from(value);
		return chars.length > EVENT_TEXT_MAX
			? `${chars.slice(0, EVENT_TEXT_MAX).join("")}…`
			: value;
	}
	if (Array.isArray(value)) return value.map(shortData);
	if (value && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value).map(([k, v]) => [k, shortData(v)]),
		);
	return value;
}

/** One entry of a task's history: a comment (clipped) or a change (its data shortened). */
export function compactActivity(
	item: ActivityItemDTO,
	names: Names,
	locale: McpLocale,
	/** What the app is called (`appNameOf`). */
	app: string,
): Record<string, unknown> {
	const who = (id: string | null) =>
		id === null ? null : (names.person.get(id) ?? names.unknown);
	if (item.type === "comment") {
		const m = item.comment;
		const out: Record<string, unknown> = {
			type: "comment",
			id: m.id,
			by: who(m.authorId),
			at: iso(m.createdAt),
			body: clip(m.body, locale, {
				full: false,
				ask: pick(locale, `la web de ${app}`, `the ${app} web app`),
			}),
		};
		if (m.editedAt !== null) out.edited = true;
		return out;
	}
	const e = item.event;
	const out: Record<string, unknown> = {
		type: "event",
		id: e.id,
		kind: e.kind,
		by: who(e.actorId),
		at: iso(e.createdAt),
		via: e.clientName ?? e.via,
	};
	if (Object.keys(e.data).length > 0) out.data = shortData(e.data);
	if (e.undoneAt) out.undone = true;
	return out;
}

/** An opaque cursor for lists paged by position. */
export const encodeOffset = (offset: number): string =>
	Buffer.from(JSON.stringify({ o: offset })).toString("base64url");

export function decodeOffset(cursor: string | undefined): number {
	if (cursor === undefined) return 0;
	try {
		const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString()) as {
			o?: unknown;
		};
		if (
			typeof parsed.o === "number" &&
			Number.isInteger(parsed.o) &&
			parsed.o >= 0
		)
			return parsed.o;
	} catch {
		// falls through to the validation error
	}
	throw new PulsoError(
		"validation",
		{ es: "El cursor no es válido", en: "The cursor is not valid" },
		{
			field: "cursor",
		},
	);
}
