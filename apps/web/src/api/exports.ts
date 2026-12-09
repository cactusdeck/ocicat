import { API_BASE } from "./client";

/**
 * Downloads (Integraciones → Exportar, and "Exportar" in a project's header): ordinary links the
 * browser follows with the session cookie; the server streams the file with its name
 * (`ocicat-<espacio|clave>-<AAAA-MM-DD>.json|csv`).
 */
export type ExportFormat = "json" | "csv";

/** The whole workspace (its admins): JSON `ocicat-export` or CSV, one row per task. */
export const workspaceExportUrl = (ws: string, format: ExportFormat) =>
	`${API_BASE}/workspaces/${encodeURIComponent(ws)}/export.${format}`;

/** One project (anyone who reads it). */
export const projectExportUrl = (projectId: string, format: ExportFormat) =>
	`${API_BASE}/projects/${encodeURIComponent(projectId)}/export.${format}`;
