import { z } from "zod";

/**
 * Integrations → Import: a workspace admin uploads an export from another
 * tool and Pulso turns it into new projects. Each source has its own file:
 * Jira's "Export Excel CSV (all fields)", Linear's workspace CSV export and
 * a Trello board's JSON export.
 */

export const IMPORT_SOURCES = ["jira", "linear", "trello"] as const;
export const ImportSource = z.enum(IMPORT_SOURCES);
export type ImportSource = z.infer<typeof ImportSource>;

/** How each source is named to people ("Importado de Jira: ABC-12"). */
export const IMPORT_SOURCE_NAMES: Record<ImportSource, string> = {
	jira: "Jira",
	linear: "Linear",
	trello: "Trello",
};

/** Largest export file accepted. */
export const IMPORT_MAX_BYTES = 25 * 1024 * 1024;
/** Most tasks one export may hold. */
export const IMPORT_MAX_TASKS = 20_000;
