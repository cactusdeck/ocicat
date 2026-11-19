// Types only from shared: `realtime/invalidate.ts` takes `importKeys` into the first chunk.
import type {
	ImportJobDTO,
	ImportSource,
	ImportState,
	StartImportInput,
} from "@cactusdeck/pulso-shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, uploadWithProgress } from "./client";
import { checked, get } from "./queries";

/** Imports (Integraciones → Importar): admins of the workspace, with a session only. */
export const importKeys = {
	list: (ws: string) => ["workspaces", ws, "imports"] as const,
	detail: (id: string) => ["imports", id] as const,
};

/** Open and not yet ended: the page follows it (the server is reading or writing). */
export const OPEN_IMPORT_STATES: readonly ImportState[] = [
	"uploaded",
	"ready",
	"queued",
	"running",
];
/** The server is working on it: the page asks again now and then, besides the live event. */
const BUSY_STATES: readonly ImportState[] = ["uploaded", "queued", "running"];
/** How often a busy import is asked for, in case the live channel is down or another admin started it. */
const BUSY_POLL_MS = 5000;

const importPath = (id: string) => `/imports/${encodeURIComponent(id)}`;
const listPath = (ws: string) =>
	`/workspaces/${encodeURIComponent(ws)}/imports`;

const pollWhileBusy = (job: ImportJobDTO | undefined) =>
	job && BUSY_STATES.includes(job.state) ? BUSY_POLL_MS : false;

/** The workspace's last imports, newest first. */
export function useImports(ws: string | undefined) {
	return useQuery({
		queryKey: importKeys.list(ws ?? ""),
		enabled: Boolean(ws),
		queryFn: async ({ signal }) =>
			checked(await get<ImportJobDTO[]>(listPath(ws ?? ""), signal), (s) =>
				s.ImportJobDTO.array(),
			),
		refetchInterval: (q) => pollWhileBusy(q.state.data?.[0]),
	});
}

/** One import, followed live (the `import` event) while the server works on it. */
export function useImport(id: string | null, initial?: ImportJobDTO) {
	return useQuery({
		queryKey: importKeys.detail(id ?? ""),
		enabled: id !== null,
		...(initial ? { initialData: initial, initialDataUpdatedAt: 0 } : {}),
		queryFn: async ({ signal }) =>
			checked(
				await get<ImportJobDTO>(importPath(id ?? ""), signal),
				(s) => s.ImportJobDTO,
			),
		refetchInterval: (q) => pollWhileBusy(q.state.data),
	});
}

/** Sends the export file as it is (the server reads it); `onProgress` hears how much has left. */
export function useUploadImport(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: {
			source: ImportSource;
			file: File;
			onProgress(sent: number): void;
		}) =>
			checked(
				await uploadWithProgress<ImportJobDTO>(
					`${listPath(ws)}?source=${input.source}`,
					input.file,
					input.file.name,
					input.onProgress,
				),
				(s) => s.ImportJobDTO,
			),
		onSuccess: (job) => {
			qc.setQueryData(importKeys.detail(job.id), job);
			return qc.invalidateQueries({ queryKey: importKeys.list(ws) });
		},
	});
}

function useImportAction(ws: string, action: "start" | "cancel") {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({
			id,
			input,
		}: {
			id: string;
			input?: StartImportInput;
		}) =>
			checked(
				await api<ImportJobDTO>("POST", `${importPath(id)}/${action}`, input),
				(s) => s.ImportJobDTO,
			),
		onSuccess: (job) => {
			qc.setQueryData(importKeys.detail(job.id), job);
			return qc.invalidateQueries({ queryKey: importKeys.list(ws) });
		},
	});
}

/** Starts a reviewed import with the admin's choices. */
export const useStartImport = (ws: string) => useImportAction(ws, "start");
/** Cancels an import that has not ended (a review is discarded; what was written stays). */
export const useCancelImport = (ws: string) => useImportAction(ws, "cancel");
