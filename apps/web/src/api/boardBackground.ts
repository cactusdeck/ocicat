import type {
	ColorName,
	ProjectDetailDTO,
	ProjectDTO,
} from "@cactusdeck/pulso-shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, upload } from "./client";
import { projectKeys } from "./projects";
import { checked } from "./queries";

/*
 * A project's board background (`project.manage`): a palette color by PATCH, an image by its own
 * upload, and DELETE for none. The answer is the project; its details (where the board reads the
 * background) are asked for again, as the live `updated` event does in other tabs.
 */

/** A palette color behind the board (it replaces an image, whose file the server removes). */
export function useSetBoardColor(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({ id, color }: { id: string; color: ColorName }) =>
			checked(
				await api<ProjectDTO>("PATCH", `/projects/${id}`, {
					background: { kind: "color", color },
				}),
				(s) => s.ProjectDTO,
			),
		onSuccess: () => qc.invalidateQueries({ queryKey: projectKeys.all(ws) }),
	});
}

/** A PNG, JPEG or WebP up to 2 MB behind the board; the server types it by its bytes. */
export function useUploadBoardImage(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({ id, file }: { id: string; file: File }) =>
			checked(
				await upload<ProjectDetailDTO>(
					`/projects/${id}/background`,
					file,
					file.name,
				),
				(s) => s.ProjectDetailDTO,
			),
		onSuccess: () => qc.invalidateQueries({ queryKey: projectKeys.all(ws) }),
	});
}

/** No background: the color or the image (and its file) go. */
export function useRemoveBoardBackground(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({ id }: { id: string }) =>
			checked(
				await api<ProjectDetailDTO>("DELETE", `/projects/${id}/background`),
				(s) => s.ProjectDetailDTO,
			),
		onSuccess: () => qc.invalidateQueries({ queryKey: projectKeys.all(ws) }),
	});
}
