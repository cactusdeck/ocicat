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

/** What a spreadsheet would run as a formula when a cell starts with it. */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One CSV cell (RFC 4180): quoted when it holds a comma, a quote or a line
 * break, quotes doubled. A cell a spreadsheet would read as a formula (`=`,
 * `+`, `-`, `@`, tab or carriage return first) gets a leading `'`.
 */
export function csvCell(value: string): string {
	const safe = FORMULA_START.test(value) ? `'${value}` : value;
	return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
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
