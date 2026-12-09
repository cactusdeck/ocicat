import { z } from "zod";
import { ColorName } from "../palette";
import { AttachmentDTO } from "./attachment";
import { Role } from "./common";
import { CustomFieldDTO, FieldValue } from "./customField";
import { CycleSummary } from "./cycle";
import { TaskLinkDTO } from "./integration";
import { ProjectDTO } from "./project";
import { StatusCategory } from "./status";
import { Priority, RelationType, TaskType } from "./task";
import { TemplateBody } from "./template";

/**
 * Integraciones → Exportar: a workspace (its admin) or a project (anyone who
 * reads it) as one `ocicat-export` JSON document, or as CSV with one row per
 * task. Only what the person sees: no secrets, no hashes, attachments as
 * metadata with their download address, members' e-mails only in the
 * workspace export, no milestones for guests. Instants are milliseconds since
 * epoch (as in the API); calendar days `YYYY-MM-DD`.
 */
export const OCICAT_EXPORT_FORMAT = 1;

export const ExportWorkspace = z.object({
	id: z.string(),
	slug: z.string(),
	name: z.string(),
	createdAt: z.number(),
});
export type ExportWorkspace = z.infer<typeof ExportWorkspace>;

/** A member of the workspace (workspace export only, which only its admin downloads). */
export const ExportMember = z.object({
	userId: z.string(),
	name: z.string(),
	kind: z.enum(["person", "agent"]),
	email: z.string().nullable(),
	role: Role,
	teamIds: z.array(z.string()),
	joinedAt: z.number(),
	disabled: z.boolean(),
});
export type ExportMember = z.infer<typeof ExportMember>;

/** Someone a task, comment, attachment or template names: never an e-mail. */
export const ExportPerson = z.object({
	id: z.string(),
	name: z.string(),
	kind: z.enum(["person", "agent"]),
});
export type ExportPerson = z.infer<typeof ExportPerson>;

export const ExportTeam = z.object({
	id: z.string(),
	name: z.string(),
	memberIds: z.array(z.string()),
});

export const ExportLabel = z.object({
	id: z.string(),
	name: z.string(),
	color: ColorName,
});

export const ExportMilestone = z.object({
	id: z.string(),
	name: z.string(),
	description: z.string(),
	targetDate: z.string().nullable(),
	closedAt: z.number().nullable(),
	createdAt: z.number(),
});
export type ExportMilestone = z.infer<typeof ExportMilestone>;

export const ExportStatus = z.object({
	id: z.string(),
	name: z.string(),
	category: StatusCategory,
	color: ColorName,
	position: z.string(),
	wipLimit: z.number().nullable(),
});

export const ExportCycle = z.object({
	id: z.string(),
	number: z.number().int(),
	name: z.string().nullable(),
	startDate: z.string(),
	endDate: z.string(),
	closedAt: z.number().nullable(),
	summary: CycleSummary.nullable(),
});

export const ExportTemplate = z.object({
	id: z.string(),
	name: z.string(),
	/** As the template applies today: references that are no longer valid are left out. */
	body: TemplateBody,
	createdBy: z.string().nullable(),
	updatedAt: z.number(),
});

export const ExportProject = ProjectDTO.omit({ workspaceId: true }).extend({
	cyclesEnabled: z.boolean(),
	cycleWeeks: z.number().int(),
	statuses: z.array(ExportStatus),
	fields: z.array(CustomFieldDTO.omit({ projectId: true })),
	templates: z.array(ExportTemplate),
	cycles: z.array(ExportCycle),
});
export type ExportProject = z.infer<typeof ExportProject>;

export const ExportComment = z.object({
	id: z.string(),
	authorId: z.string().nullable(),
	body: z.string(),
	createdAt: z.number(),
	editedAt: z.number().nullable(),
});

/** A relation whose other task the person also reads; `direction` as seen from this task. */
export const ExportRelation = z.object({
	id: z.string(),
	type: RelationType,
	direction: z.enum(["outgoing", "incoming"]),
	taskId: z.string(),
	ref: z.string(),
});

export const ExportTask = z.object({
	id: z.string(),
	ref: z.string(),
	number: z.number().int(),
	projectId: z.string(),
	url: z.string(),
	type: TaskType,
	title: z.string(),
	description: z.string(),
	statusId: z.string(),
	priority: Priority,
	estimate: z.number().nullable(),
	startDate: z.string().nullable(),
	dueDate: z.string().nullable(),
	parentId: z.string().nullable(),
	epicId: z.string().nullable(),
	cycleId: z.string().nullable(),
	/** Absent for whoever does not see milestones (guests). */
	milestoneId: z.string().nullable().optional(),
	primaryAssigneeId: z.string().nullable(),
	assigneeIds: z.array(z.string()),
	labelIds: z.array(z.string()),
	/** Field id → value; fields without a value are left out. */
	fields: z.record(z.string(), FieldValue),
	relations: z.array(ExportRelation),
	links: z.array(TaskLinkDTO),
	comments: z.array(ExportComment),
	/** Metadata only: `url` downloads the file with a session that reads the task. */
	attachments: z.array(AttachmentDTO.omit({ taskId: true })),
	rank: z.string(),
	createdBy: z.string().nullable(),
	createdAt: z.number(),
	updatedAt: z.number(),
	completedAt: z.number().nullable(),
});
export type ExportTask = z.infer<typeof ExportTask>;

export const OcicatExport = z
	.object({
		format: z.literal("ocicat-export"),
		version: z.literal(OCICAT_EXPORT_FORMAT),
		scope: z.enum(["workspace", "project"]),
		generatedAt: z.number(),
		workspace: ExportWorkspace,
		/** Workspace export only. */
		members: z.array(ExportMember).optional(),
		/** Workspace export only. */
		teams: z.array(ExportTeam).optional(),
		labels: z.array(ExportLabel),
		/**
		 * Absent for guests. A project export lists only the milestones its
		 * tasks use; a workspace export lists them all.
		 */
		milestones: z.array(ExportMilestone).optional(),
		/** Archived ones too (`archivedAt`); deleted tasks are left out. */
		projects: z.array(ExportProject),
		tasks: z.array(ExportTask),
		/** Everyone the document names by id (no e-mail). */
		people: z.array(ExportPerson),
	})
	.strict();
export type OcicatExport = z.infer<typeof OcicatExport>;

/** CSV columns, one row per task (Spanish; `CSV_COLUMNS_EN` in the same order). */
export const CSV_COLUMNS = [
	"Proyecto",
	"Ref",
	"Título",
	"Tipo",
	"Estado",
	"Categoría",
	"Prioridad",
	"Asignadas",
	"Responsable",
	"Etiquetas",
	"Épica",
	"Padre",
	"Ciclo",
	"Hito",
	"Inicio",
	"Fin",
	"Estimación",
	"Creada",
	"Actualizada",
	"Completada",
	"Creada por",
	"URL",
] as const;

export const CSV_COLUMNS_EN = [
	"Project",
	"Ref",
	"Title",
	"Type",
	"Status",
	"Category",
	"Priority",
	"Assignees",
	"Owner",
	"Labels",
	"Epic",
	"Parent",
	"Cycle",
	"Milestone",
	"Start",
	"Due",
	"Estimate",
	"Created",
	"Updated",
	"Completed",
	"Created by",
	"URL",
] as const satisfies { length: (typeof CSV_COLUMNS)["length"] };

/** Index of the milestone column: left out for whoever does not see milestones. */
export const CSV_MILESTONE_COLUMN = CSV_COLUMNS.indexOf("Hito");

/** The characters a spreadsheet reads as the start of a formula. */
const TRIGGERS =
	"=+\\-@\\uFF1D\\uFF0B\\uFF0D\\uFF20\\uFE66\\uFE62\\uFE63\\u2212";
/**
 * What a spreadsheet skips before it looks at a cell: blanks, quotes, and the
 * invisible marks (zero-width, direction controls) that sit before a trigger.
 */
const SKIPPED =
	"\\s\"'\\u00a0\\u3000\\u200b-\\u200f\\u2060\\u202a-\\u202e\\u2066-\\u2069\\u180e\\u0085";

/**
 * What a spreadsheet would run as a formula: `= + - @` (or their full-width
 * and small forms, and the minus sign `−`) first, also after the blanks,
 * quotes and invisible marks it may skip, and a tab or a carriage return first.
 */
const FORMULA_START = new RegExp(`^(?:[${SKIPPED}]*[${TRIGGERS}]|[\\t\\r])`);
/** The same, for a piece that follows a separator (a tab or a CR is the separator itself). */
const PIECE_START = new RegExp(`^[${SKIPPED}]*[${TRIGGERS}]`);
/**
 * Where a reader that does not take `,` may cut a value: a spreadsheet with
 * `;` or a tab as its list separator (Excel in Spanish takes `;`) only counts
 * quotes at the start of a field, so what is quoted for `,` is cut at a `;`,
 * a tab or a line break. A `,` is no cut (the file is RFC 4180 with `,`: a
 * reader of it never cuts inside a quoted cell). No piece is spared for
 * looking like a number: the cell the reader sees is longer than the piece
 * (`-1,5+cmd|…` in es-ES).
 */
const CUTS = /([;\t\r\n])/;
/** What makes a cell need quotes: RFC 4180's, and `;` and tab (other readers' separators). */
const NEEDS_QUOTES = /[",;\t\r\n]/;
/** A cell that begins with a tab or a carriage return holding nothing but what is skipped. */
const ONLY_SKIPPED = new RegExp(`^[${SKIPPED}]*$`);

/**
 * `v` with a `'` before every piece that follows a cut and a spreadsheet
 * would run: one that begins with a trigger, one that is followed by a tab or
 * a carriage return (that cell would begin with it), and the end of a value
 * that ends in a `;`, a tab or a line break.
 */
function marked(v: string): string {
	if (!CUTS.test(v)) return v;
	const tokens = v.split(CUTS);
	return tokens
		.map((piece, i) => {
			if (i % 2 === 1 || i === 0) return piece;
			const next = tokens[i + 1];
			const startsCell = next === "\t" || next === "\r";
			// The closing quote of a value that ends in a `;`, a tab or a line break would open a field.
			const endsLine =
				next === undefined &&
				piece === "" &&
				/[;\t\r\n]/.test(tokens[i - 1] as string);
			return PIECE_START.test(piece) ||
				(startsCell && ONLY_SKIPPED.test(piece)) ||
				endsLine
				? `'${piece}`
				: piece;
		})
		.join("");
}

/**
 * One CSV cell (RFC 4180, UTF-8): a cell a spreadsheet would read as a formula
 * gets a leading `'`, and so does every piece of it that a reader with another
 * separator (`;`, tab, a line cut at a CR) would find as a cell of its own;
 * then quoted when it holds a comma, a semicolon, a tab, a quote or a line
 * break, quotes doubled.
 */
export function csvCell(value: string): string {
	const first = FORMULA_START.test(value) ? `'${value}` : value;
	const safe = marked(first);
	return NEEDS_QUOTES.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** One CSV record, CRLF-terminated. */
export const csvRow = (cells: readonly string[]): string =>
	`${cells.map(csvCell).join(",")}\r\n`;

/** `text` with anything but letters, digits, `-` and `_` as `-`, none at the ends. */
const fileSafe = (text: string): string =>
	text.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");

/**
 * `<app>-<workspace slug or project key>-<YYYY-MM-DD>.<ext>`, where `<app>` is
 * `ocicat`, or the app's name in lowercase when an extension renames it (left
 * out when none of it is safe in a file name).
 */
export function exportFileName(
	name: string,
	day: string,
	ext: "json" | "csv",
	app = "Ocicat",
): string {
	const prefix = fileSafe(app).toLowerCase();
	const base = `${fileSafe(name) || "export"}-${day}.${ext}`;
	return prefix === "" ? base : `${prefix}-${base}`;
}
