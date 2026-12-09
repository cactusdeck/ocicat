import {
	IMPORT_JIRA_ENGLISH_REASON,
	IMPORT_MAX_TASKS,
	IMPORT_SOURCE_NAMES,
	type ImportSource,
	JIRA_ENGLISH_COLUMNS,
	type Locale,
	normalizeEmail,
	normalizeSearch,
	type Priority,
	PulsoError,
	type StatusCategory,
	suggestProjectKey,
	type TaskType,
	type Text,
} from "@cactusdeck/pulso-shared";

/**
 * What an import reader makes of an export: the source's projects, statuses,
 * tasks and people, read faithfully. Values the domain would reject (a title
 * over 200 characters, an estimate of 2.5) are left as they come; the writer
 * adjusts them and says so. Instants are ISO 8601 in UTC; days `YYYY-MM-DD`.
 */
export type ImportBundle = {
	source: ImportSource;
	projects: ImportProject[];
	people: ImportPerson[];
	warnings: ImportWarning[];
};

export type ImportStatus = {
	/** Unique within its project. */
	externalId: string;
	name: string;
	suggestedCategory: StatusCategory;
};

export type ImportProject = {
	externalId: string;
	name: string;
	/** Valid (`ProjectKey`) and unique within the bundle; the workspace may still have it. */
	suggestedKey: string;
	/** In board order: by category, then as they appear in the source. */
	statuses: ImportStatus[];
	/** In file order. */
	tasks: ImportTask[];
};

export type ImportComment = {
	authorExternalId: string | null;
	authorName: string | null;
	createdAt: string | null;
	body: string;
};

export type ImportTask = {
	/** Unique within the bundle. */
	externalId: string;
	/** How people know it in the source (`ABC-12`, a Trello card link). */
	externalRef: string | null;
	title: string;
	description: string | null;
	type: TaskType;
	priority: Priority;
	/** One of its project's statuses. */
	statusExternalId: string;
	labels: string[];
	/** One of the bundle's people. */
	assigneeExternalId: string | null;
	/** Another task of the bundle (the writer decides parent or epic). */
	parentExternalId: string | null;
	dueDate: string | null;
	estimate: number | null;
	createdAt: string | null;
	completedAt: string | null;
	/** Oldest first. */
	comments: ImportComment[];
};

export type ImportPerson = {
	externalId: string;
	name: string;
	/** Normalized; most exports do not carry one. */
	email: string | null;
};

const WARNINGS = {
	duplicate_task: (n: number) => ({
		es: `${count(n, "es", "tarea aparece", "tareas aparecen")} más de una vez; se importa solo la primera.`,
		en: `${count(n, "en", "task appears", "tasks appear")} more than once; only the first is imported.`,
	}),
	bad_date: (n: number) => ({
		es: `${count(n, "es", "fecha no se pudo", "fechas no se pudieron")} leer y se ${n === 1 ? "dejó vacía" : "dejaron vacías"}.`,
		en: `${count(n, "en", "date could not be read and was", "dates could not be read and were")} left empty.`,
	}),
	missing_parent: (n: number) => ({
		es: `${count(n, "es", "tarea apunta", "tareas apuntan")} a un padre que no está en el archivo; se ${n === 1 ? "importa" : "importan"} sin padre.`,
		en: `${count(n, "en", "task points", "tasks point")} to a parent that is not in the file; ${n === 1 ? "it is" : "they are"} imported without a parent.`,
	}),
	orphan_card: (n: number) => ({
		es: `${count(n, "es", "tarjeta está", "tarjetas están")} en una lista que no existe; no se ${n === 1 ? "importa" : "importan"}.`,
		en: `${count(n, "en", "card is", "cards are")} in a list that does not exist; ${n === 1 ? "it is" : "they are"} not imported.`,
	}),
	extra_assignees: (n: number) => ({
		es: `${count(n, "es", "tarea tiene", "tareas tienen")} varias personas; se asigna solo la primera.`,
		en: `${count(n, "en", "task has", "tasks have")} several people; only the first is assigned.`,
	}),
	attachments_as_links: (n: number) => ({
		es: `${count(n, "es", "tarea tiene", "tareas tienen")} adjuntos: quedan como enlaces en la descripción.`,
		en: `${count(n, "en", "task has", "tasks have")} attachments: they stay as links in the description.`,
	}),
	sprints_skipped: (n: number) => ({
		es: `${count(n, "es", "tarea está", "tareas están")} en un sprint o ciclo; los sprints no se importan.`,
		en: `${count(n, "en", "task is", "tasks are")} in a sprint or cycle; sprints are not imported.`,
	}),
	no_comments: () => ({
		es: "La exportación CSV de Linear no incluye comentarios; las tareas llegan sin ellos.",
		en: "Linear's CSV export has no comments; the tasks arrive without them.",
	}),
	comments_may_be_missing: () => ({
		es: "Trello exporta como mucho 1.000 acciones por tablero: puede que falten los comentarios más antiguos.",
		en: "Trello exports at most 1,000 actions per board: the oldest comments may be missing.",
	}),
} satisfies Record<string, (n: number) => Text>;

export type ImportWarningCode = keyof typeof WARNINGS;
export type ImportWarning = {
	code: ImportWarningCode;
	count: number;
	/** What the review says about it, in both languages. */
	text: Text;
};

/** What the review says about `n` cases of `code`, in both languages. */
export function warningText(code: ImportWarningCode, n: number): Text {
	return WARNINGS[code](n);
}

function count(n: number, locale: Locale, one: string, many: string): string {
	return `${formatCount(n, locale)} ${n === 1 ? one : many}`;
}

/**
 * 20000 → "20.000" in Spanish, "20,000" in English (written out so it never
 * depends on ICU).
 */
export function formatCount(n: number, locale: Locale): string {
	return String(n).replace(
		/\B(?=(\d{3})+(?!\d))/g,
		locale === "es" ? "." : ",",
	);
}

/** Repeated warnings add up into one line each, in a fixed order. */
export class ImportWarnings {
	private readonly counts = new Map<ImportWarningCode, number>();

	add(code: ImportWarningCode, n = 1): void {
		if (n <= 0) return;
		this.counts.set(code, (this.counts.get(code) ?? 0) + n);
	}

	list(): ImportWarning[] {
		const out: ImportWarning[] = [];
		for (const code of Object.keys(WARNINGS) as ImportWarningCode[]) {
			const n = this.counts.get(code);
			if (n !== undefined)
				out.push({ code, count: n, text: warningText(code, n) });
		}
		return out;
	}
}

export const notFromSource = (source: ImportSource) =>
	new PulsoError(
		"validation",
		{
			es: `Este archivo no parece una exportación de ${IMPORT_SOURCE_NAMES[source]}`,
			en: `This file does not look like a ${IMPORT_SOURCE_NAMES[source]} export`,
		},
		{ field: "file" },
	);

/** A CSV that is not Jira's English "all fields" export (likely translated columns). */
export const jiraColumnsNotEnglish = () =>
	new PulsoError("validation", JIRA_ENGLISH_COLUMNS, {
		field: "file",
		reason: IMPORT_JIRA_ENGLISH_REASON,
	});

export const noTasks = () =>
	new PulsoError(
		"validation",
		{
			es: "El archivo no tiene tareas que importar",
			en: "The file has no tasks to import",
		},
		{ field: "file" },
	);

/**
 * Counts tasks against `IMPORT_MAX_TASKS`. Past the limit a reader stops
 * keeping tasks but goes on counting, so the error can say how many there are.
 */
export class TaskLimit {
	private seen = 0;
	constructor(private readonly max = IMPORT_MAX_TASKS) {}

	/** Counts one more task; false once past the limit. */
	take(): boolean {
		this.seen++;
		return this.seen <= this.max;
	}

	check(): void {
		if (this.seen > this.max)
			throw new PulsoError(
				"validation",
				{
					es: `El archivo tiene ${formatCount(this.seen, "es")} tareas; el máximo es ${formatCount(this.max, "es")}.`,
					en: `The file has ${formatCount(this.seen, "en")} tasks; the maximum is ${formatCount(this.max, "en")}.`,
				},
				{ field: "file", count: this.seen, max: this.max },
			);
	}
}

// --- Status categories ----------------------------------------------------

const CATEGORY_WORDS: [StatusCategory, string[]][] = [
	[
		"canceled",
		[
			"canceled",
			"cancelled",
			"cancelado",
			"cancelada",
			"won't do",
			"wont do",
			"won't fix",
			"no se hara",
			"duplicate",
			"duplicated",
			"duplicado",
			"duplicada",
			"rejected",
			"rechazado",
			"rechazada",
			"descartado",
			"descartada",
		],
	],
	[
		"done",
		[
			"done",
			"hecho",
			"hecha",
			"closed",
			"cerrado",
			"cerrada",
			"resolved",
			"resuelto",
			"resuelta",
			"complete",
			"completed",
			"completado",
			"completada",
			"finished",
			"terminado",
			"terminada",
			"finalizado",
			"finalizada",
			"listo",
			"shipped",
			"released",
		],
	],
	[
		"started",
		[
			"in progress",
			"en progreso",
			"en curso",
			"en proceso",
			"in review",
			"en revision",
			"review",
			"code review",
			"revision",
			"doing",
			"haciendo",
			"started",
			"empezado",
			"empezada",
			"in development",
			"en desarrollo",
			"testing",
			"in testing",
			"en pruebas",
			"qa",
		],
	],
	[
		"unstarted",
		[
			// Pulso has no backlog category: the backlog is not-started work.
			"backlog",
			"to do",
			"todo",
			"por hacer",
			"pendiente",
			"open",
			"abierto",
			"abierta",
			"new",
			"nuevo",
			"nueva",
			"triage",
			"selected for development",
		],
	],
];

const CATEGORY_BY_WORD = new Map<string, StatusCategory>(
	CATEGORY_WORDS.flatMap(([category, words]) =>
		words.map((w) => [w, category] as const),
	),
);

/** The category a status name clearly means, or null if the name says nothing. */
export function categoryFromName(name: string): StatusCategory | null {
	const key = normalizeSearch(name)
		.replace(/[’`]/g, "'")
		.replace(/[-_.]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	return CATEGORY_BY_WORD.get(key) ?? null;
}

const CATEGORY_ORDER: readonly StatusCategory[] = [
	"unstarted",
	"started",
	"done",
	"canceled",
];

/**
 * The status of a task whose export names none. Its id is the same in every
 * language, so a file read again (after a restart) finds the same status.
 */
export const NO_STATUS_ID = "ocicat:no-status";
const NO_STATUS: Text = { es: "(sin estado)", en: "(no status)" };

/**
 * A project being read: its tasks and the statuses they use, each with the
 * category hints its tasks gave (Jira's status category, Linear's dates).
 */
export class ProjectDraft {
	readonly tasks: ImportTask[] = [];
	private readonly statuses = new Map<
		string,
		{ name: string; hints: StatusCategory[] }
	>();

	constructor(
		readonly externalId: string,
		readonly name: string,
		/** The source's own key, used if valid and free. */
		readonly preferredKey: string | null,
	) {}

	/**
	 * Notes that a task uses status `name` (known by `externalId`, its name
	 * unless said otherwise); returns its external id.
	 */
	useStatus(
		name: string,
		hint: StatusCategory | null = null,
		externalId = name,
	): string {
		let status = this.statuses.get(externalId);
		if (!status) {
			status = { name, hints: [] };
			this.statuses.set(externalId, status);
		}
		if (hint) status.hints.push(hint);
		return externalId;
	}

	build(
		key: string,
		categorize: (name: string, hints: StatusCategory[]) => StatusCategory,
	): ImportProject {
		const statuses = [...this.statuses].map(([externalId, s], order) => ({
			status: {
				externalId,
				name: s.name,
				suggestedCategory: categorize(s.name, s.hints),
			},
			order,
		}));
		statuses.sort(
			(a, b) =>
				CATEGORY_ORDER.indexOf(a.status.suggestedCategory) -
					CATEGORY_ORDER.indexOf(b.status.suggestedCategory) ||
				a.order - b.order,
		);
		return {
			externalId: this.externalId,
			name: this.name,
			suggestedKey: key,
			statuses: statuses.map((s) => s.status),
			tasks: this.tasks,
		};
	}
}

/** The status a task uses: `name` as the export writes it, or {@link NO_STATUS} when it is blank. */
export function statusIdOf(
	draft: ProjectDraft,
	name: string,
	hint: StatusCategory | null,
	locale: Locale,
): string {
	return name
		? draft.useStatus(name, hint)
		: draft.useStatus(NO_STATUS[locale], hint, NO_STATUS_ID);
}

/** The hint most tasks gave (ties: done, canceled, started, unstarted), or null. */
export function mostHinted(hints: StatusCategory[]): StatusCategory | null {
	let best: StatusCategory | null = null;
	let bestCount = 0;
	for (const category of [
		"done",
		"canceled",
		"started",
		"unstarted",
	] as const) {
		const n = hints.filter((h) => h === category).length;
		if (n > bestCount) {
			best = category;
			bestCount = n;
		}
	}
	return best;
}

// --- Keys ------------------------------------------------------------------

/** The project part of an issue key: `ABC-12` → `ABC`; "" if there is none. */
export function keyPrefix(key: string): string {
	const dash = key.lastIndexOf("-");
	return dash > 0 ? key.slice(0, dash) : "";
}

/** An issue key as compared: `abc-12 ` → `ABC-12`. */
export function normalizeKey(key: string): string {
	return key.trim().toUpperCase();
}

const KEY = /^[A-Z][A-Z0-9]{1,9}$/;

/** One valid project key per entry, unique among them: the source's if it can be, else from the name. */
export function assignProjectKeys(
	projects: readonly { name: string; preferred: string | null }[],
): string[] {
	const taken: string[] = [];
	for (const { name, preferred } of projects) {
		const own = preferred?.trim().toUpperCase() ?? "";
		let key = KEY.test(own) && !taken.includes(own) ? own : null;
		if (key === null) {
			key = suggestProjectKey(name, taken);
			if (!KEY.test(key)) key = suggestProjectKey("PRJ", taken);
		}
		taken.push(key);
	}
	return taken;
}

// --- People ----------------------------------------------------------------

/** The people a bundle names, once each, in the order they first appear. */
export class PeopleBook {
	private readonly people = new Map<string, ImportPerson>();

	/** Adds `externalId` if new; a real name or email replaces a placeholder. */
	note(externalId: string, name: string | null, email: string | null = null) {
		const found = this.people.get(externalId);
		const cleanName = name?.trim() || null;
		const cleanEmail = email?.trim() ? normalizeEmail(email) : null;
		if (!found) {
			this.people.set(externalId, {
				externalId,
				name: cleanName ?? externalId,
				email: cleanEmail,
			});
			return;
		}
		if (cleanName && found.name === externalId) found.name = cleanName;
		if (cleanEmail && !found.email) found.email = cleanEmail;
	}

	nameOf(externalId: string): string | null {
		return this.people.get(externalId)?.name ?? null;
	}

	list(): ImportPerson[] {
		return [...this.people.values()];
	}
}

/** Whether `s` looks like an email address. */
export function looksLikeEmail(s: string): boolean {
	return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
}

// --- Priorities --------------------------------------------------------------

const PRIORITY_WORDS: Record<string, Priority> = {
	urgent: "urgent",
	urgente: "urgent",
	highest: "urgent",
	"la mas alta": "urgent",
	"muy alta": "urgent",
	blocker: "urgent",
	bloqueante: "urgent",
	critical: "urgent",
	critica: "urgent",
	high: "high",
	alta: "high",
	major: "high",
	mayor: "high",
	medium: "medium",
	media: "medium",
	normal: "medium",
	low: "low",
	baja: "low",
	lowest: "low",
	"la mas baja": "low",
	"muy baja": "low",
	minor: "low",
	menor: "low",
	trivial: "low",
	"no priority": "none",
	"sin prioridad": "none",
	none: "none",
};

/** A priority by its usual names in Jira, Linear and Spanish; "none" if unknown. */
export function priorityFromName(name: string): Priority {
	return PRIORITY_WORDS[normalizeSearch(name)] ?? "none";
}

// --- Dates -------------------------------------------------------------------

const MONTHS: Record<string, number> = {
	jan: 1,
	ene: 1,
	feb: 2,
	mar: 3,
	apr: 4,
	abr: 4,
	may: 5,
	jun: 6,
	jul: 7,
	aug: 8,
	ago: 8,
	sep: 9,
	sept: 9,
	set: 9,
	oct: 10,
	nov: 11,
	dec: 12,
	dic: 12,
};

type DateParts = {
	y: number;
	m: number;
	d: number;
	h: number;
	mi: number;
	s: number;
	ms: number;
	/** Minutes east of UTC; 0 when the text gives no zone. */
	offset: number;
};

/** Jira: `01/Feb/24 10:30 AM`, `15/Jan/24 14:00`, `01/Feb/2024`, months in English or Spanish. */
const JIRA_DATE =
	/^(\d{1,2})\/([a-z]{3,4})\.?\/(\d{2}|\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([ap])\.?\s?m\.?)?)?$/i;
/** ISO 8601: `2024-02-01`, `2024-02-01 10:30`, `2024-02-01T10:30:45.123Z`, `…+02:00`. */
const ISO_DATE =
	/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i;
/** JavaScript's Date#toString: `Thu Feb 01 2024 10:30:00 GMT-0300 (…)`. */
const JS_DATE =
	/^[a-z]{3}\s+([a-z]{3})\s+(\d{1,2})\s+(\d{4})\s+(\d{2}):(\d{2}):(\d{2})\s+GMT([+-]\d{4})/i;

function zoneOffset(zone: string | undefined): number {
	if (!zone || zone.toUpperCase() === "Z") return 0;
	const sign = zone.startsWith("-") ? -1 : 1;
	const digits = zone.slice(1).replace(":", "");
	return sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4)));
}

function dateParts(raw: string): DateParts | null {
	const text = raw.trim();
	if (!text) return null;
	const parts = jiraParts(text) ?? isoParts(text) ?? jsParts(text);
	if (!parts) return null;
	const { y, m: mo, d, h, mi, s } = parts;
	if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 59) return null;
	if (d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return null;
	return parts;
}

function jiraParts(text: string): DateParts | null {
	const m = JIRA_DATE.exec(text);
	if (!m) return null;
	const month = MONTHS[(m[2] ?? "").toLowerCase()];
	if (month === undefined) return null;
	const yy = Number(m[3]);
	let h = m[4] ? Number(m[4]) : 0;
	if (m[7]) {
		if (h < 1 || h > 12) return null;
		h = (h % 12) + (m[7].toLowerCase() === "p" ? 12 : 0);
	}
	return {
		y: (m[3] ?? "").length === 2 ? 2000 + yy : yy,
		m: month,
		d: Number(m[1]),
		h,
		mi: m[5] ? Number(m[5]) : 0,
		s: m[6] ? Number(m[6]) : 0,
		ms: 0,
		offset: 0,
	};
}

function isoParts(text: string): DateParts | null {
	const m = ISO_DATE.exec(text);
	if (!m) return null;
	return {
		y: Number(m[1]),
		m: Number(m[2]),
		d: Number(m[3]),
		h: m[4] ? Number(m[4]) : 0,
		mi: m[5] ? Number(m[5]) : 0,
		s: m[6] ? Number(m[6]) : 0,
		ms: m[7] ? Number(m[7].slice(0, 3).padEnd(3, "0")) : 0,
		offset: zoneOffset(m[8]),
	};
}

function jsParts(text: string): DateParts | null {
	const m = JS_DATE.exec(text);
	if (!m) return null;
	const month = MONTHS[(m[1] ?? "").toLowerCase()];
	if (month === undefined) return null;
	return {
		y: Number(m[3]),
		m: month,
		d: Number(m[2]),
		h: Number(m[4]),
		mi: Number(m[5]),
		s: Number(m[6]),
		ms: 0,
		offset: zoneOffset(m[7]),
	};
}

/** An instant as ISO 8601 UTC; a text without zone is read as UTC. Null if unreadable. */
export function parseInstant(raw: string): string | null {
	const p = dateParts(raw);
	if (!p) return null;
	const ms =
		Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s, p.ms) - p.offset * 60_000;
	return new Date(ms).toISOString();
}

/** The calendar day as written (`YYYY-MM-DD`), not moved by any zone. Null if unreadable. */
export function parseDay(raw: string): string | null {
	const p = dateParts(raw);
	if (!p) return null;
	const pad = (n: number, w = 2) => String(n).padStart(w, "0");
	return `${pad(p.y, 4)}-${pad(p.m)}-${pad(p.d)}`;
}

/** A non-negative number written with a point or a comma; null otherwise. */
export function parseEstimate(raw: string): number | null {
	const text = raw.trim().replace(",", ".");
	if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
	const n = Number(text);
	return Number.isFinite(n) ? n : null;
}

/** Reads dates and counts the ones it cannot read. */
export class DateReader {
	constructor(private readonly warnings: ImportWarnings) {}

	instant(raw: string | null | undefined): string | null {
		if (!raw?.trim()) return null;
		const value = parseInstant(raw);
		if (value === null) this.warnings.add("bad_date");
		return value;
	}

	day(raw: string | null | undefined): string | null {
		if (!raw?.trim()) return null;
		const value = parseDay(raw);
		if (value === null) this.warnings.add("bad_date");
		return value;
	}
}

/** Oldest first when every comment has a date; otherwise in the source's order. */
export function oldestFirst(comments: ImportComment[]): ImportComment[] {
	if (comments.some((c) => c.createdAt === null)) return comments;
	return comments
		.map((c, i) => ({ c, i }))
		.sort(
			(a, b) =>
				(a.c.createdAt ?? "").localeCompare(b.c.createdAt ?? "") || a.i - b.i,
		)
		.map(({ c }) => c);
}

const ATTACHMENTS: Text = { es: "Adjuntos:", en: "Attachments:" };

/**
 * The description, then attachments as Markdown links under a heading in the
 * import's language. Null when both are empty.
 */
export function withAttachments(
	description: string | null,
	attachments: readonly { name: string; url: string }[],
	locale: Locale,
): string | null {
	const text = description?.trim() ? description : null;
	if (attachments.length === 0) return text;
	const links = attachments
		.map((a) => `- [${a.name.replace(/[[\]]/g, "")}](${a.url})`)
		.join("\n");
	const heading = ATTACHMENTS[locale];
	return text ? `${text}\n\n${heading}\n${links}` : `${heading}\n${links}`;
}
