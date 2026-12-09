import { z } from "zod";
import type { Text } from "../errors";
import { ProjectKey, ProjectName } from "./project";
import { StatusCategory } from "./status";

/**
 * Integrations → Import: a workspace admin uploads an export from another
 * tool and Ocicat turns it into new projects. Each source has its own file:
 * Jira's "Export Excel CSV (all fields)", Linear's workspace CSV export and
 * a Trello board's JSON export.
 */

export const IMPORT_SOURCES = ["jira", "linear", "trello"] as const;
export const ImportSource = z.enum(IMPORT_SOURCES);
export type ImportSource = z.infer<typeof ImportSource>;

/** How each source is named to people ("Imported from Jira: ABC-12"). */
export const IMPORT_SOURCE_NAMES: Record<ImportSource, string> = {
	jira: "Jira",
	linear: "Linear",
	trello: "Trello",
};

/**
 * Jira translates the export's column names to the exporting person's profile
 * language and Ocicat reads the English ones: what a CSV that is not
 * recognised as Jira's says. The error carries
 * `details.reason: IMPORT_JIRA_ENGLISH_REASON`, so code never compares texts.
 */
export const JIRA_ENGLISH_COLUMNS = {
	es: "No reconocemos las columnas. Ocicat lee la exportación de Jira con las columnas en inglés: cambia el idioma de tu perfil de Jira a inglés y vuelve a exportar «Excel CSV (todos los campos)».",
	en: "We don't recognise the columns. Ocicat reads the Jira export with English column names: switch your Jira profile language to English and export “Excel CSV (all fields)” again.",
} satisfies Text;

/** `details.reason` of the error that says {@link JIRA_ENGLISH_COLUMNS}. */
export const IMPORT_JIRA_ENGLISH_REASON = "jira_english_columns";

/**
 * The status a Trello import proposes for archived cards and the cards of
 * archived lists (named in the import's language, suggested as canceled); the
 * review says so.
 */
export const TRELLO_ARCHIVED_STATUS = "trello:archived";

/** Largest export file accepted. */
export const IMPORT_MAX_BYTES = 25 * 1024 * 1024;
/** Most tasks one export may hold. */
export const IMPORT_MAX_TASKS = 20_000;
/** How long an upload may take to arrive. */
export const IMPORT_READ_DEADLINE_MS = 120_000;
/** Most tasks (and comments) one transaction of an import writes. */
export const IMPORT_CHUNK_TASKS = 200;
export const IMPORT_CHUNK_COMMENTS = 1000;
/**
 * The same on PostgreSQL, where a piece costs a dozen statements over the
 * network: in a Linux container the slowest piece of 200 took 135–212 ms, of
 * 100 up to 110 ms, of 50 at most 86 ms. Pieces of 50 keep each transaction
 * (and whoever waits behind it) under ~100 ms; the import takes ~15% longer.
 */
export const IMPORT_CHUNK_TASKS_PG = 50;
export const IMPORT_CHUNK_COMMENTS_PG = 250;
/** An import that was uploaded or reviewed but never started is dropped after a day. */
export const IMPORT_ABANDONED_MS = 24 * 60 * 60 * 1000;
/** How many imports of a workspace the list shows (newest first). */
export const IMPORT_LIST_MAX = 20;
/** How many skipped items a summary keeps. */
export const IMPORT_SKIPPED_MAX = 200;

/**
 * `uploaded` → (read by the server) `ready` or `failed` → (the admin starts it)
 * `queued` → `running` → `done` or `failed`; `cancelled` at any point before
 * the end. Only `queued` and `running` count as active: one per workspace.
 */
export const IMPORT_STATES = [
	"uploaded",
	"ready",
	"queued",
	"running",
	"done",
	"failed",
	"cancelled",
] as const;
export const ImportState = z.enum(IMPORT_STATES);
export type ImportState = z.infer<typeof ImportState>;

/** A text the server wrote for a person, in both languages. */
const TextDTO = z.object({ es: z.string(), en: z.string() });

/** What the review step shows: the server's proposal, which the admin edits. */
export const ImportPreview = z.object({
	projects: z.array(
		z.object({
			externalId: z.string(),
			name: z.string(),
			/** Free in the workspace when the preview was made. */
			key: z.string(),
			taskCount: z.number(),
		}),
	),
	statuses: z.array(
		z.object({
			projectExternalId: z.string(),
			externalId: z.string(),
			name: z.string(),
			category: StatusCategory,
		}),
	),
	/** `memberId`: the member proposed (same email, else the only one with that name), or `null` = unassigned. */
	people: z.array(
		z.object({
			externalId: z.string(),
			name: z.string(),
			email: z.string().nullable(),
			memberId: z.string().nullable(),
		}),
	),
	/** In both languages; the web shows the one on screen. */
	warnings: z.array(TextDTO),
});
export type ImportPreview = z.infer<typeof ImportPreview>;

export const ImportResult = z.object({
	projects: z.array(
		z.object({ id: z.string(), key: z.string(), name: z.string() }),
	),
	/** Tasks written so far. */
	created: z.number(),
	comments: z.number(),
	/** What was left out, and why (at most `IMPORT_SKIPPED_MAX`). */
	skipped: z.array(z.object({ ref: z.string().nullable(), reason: TextDTO })),
});
export type ImportResult = z.infer<typeof ImportResult>;

export const ImportJobDTO = z.object({
	id: z.string(),
	source: ImportSource,
	state: ImportState,
	fileName: z.string(),
	/** Tasks to write (known once the file is read) and written so far. */
	total: z.number(),
	done: z.number(),
	preview: ImportPreview.nullable(),
	/** Set once the import starts, and updated after each piece. */
	result: ImportResult.nullable(),
	/** Why it failed, in both languages. */
	error: TextDTO.nullable(),
	createdBy: z.string().nullable(),
	createdAt: z.number(),
	finishedAt: z.number().nullable(),
});
export type ImportJobDTO = z.infer<typeof ImportJobDTO>;

const ExternalId = z.string().min(1).max(500);

/**
 * The reviewed choices. Only the projects listed are imported, each as a new
 * project with that key and name; a status left out keeps the proposed
 * category, a person left out stays unassigned.
 */
export const StartImportInput = z.object({
	projects: z
		.array(
			z.object({ externalId: ExternalId, key: ProjectKey, name: ProjectName }),
		)
		.min(1)
		.max(200),
	statuses: z
		.array(
			z.object({
				projectExternalId: ExternalId,
				externalId: ExternalId,
				category: StatusCategory,
			}),
		)
		.max(10_000)
		.default([]),
	people: z
		.array(
			z.object({ externalId: ExternalId, memberId: z.string().nullable() }),
		)
		.max(10_000)
		.default([]),
});
export type StartImportInput = z.infer<typeof StartImportInput>;
