import type {
	BrandAssetDTO,
	BrandAssetPurpose,
	InstanceAppearance,
	ThemeDTO,
	UpdateInstanceAppearanceInput,
	UpdateWorkspaceAppearanceInput,
	WorkspaceAppearance,
} from "@ocicat/shared";
import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { api, upload } from "./client";
import { checked, get, queryKeys } from "./queries";

/** What saving or reading the installation's appearance answers: the settings and the theme they give. */
export interface InstanceAppearanceAnswer {
	appearance: InstanceAppearance;
	theme: ThemeDTO;
}
export interface WorkspaceAppearanceAnswer {
	appearance: WorkspaceAppearance;
	theme: ThemeDTO;
}

export const appearanceKeys = {
	instance: ["admin", "appearance"] as const,
	workspace: (ws: string) => ["workspaces", ws, "appearance"] as const,
};

const wsPath = (ws: string) => `/workspaces/${encodeURIComponent(ws)}`;

/**
 * The live `theme` event does the same for other tabs; the saving tab does not wait for it. The
 * installation's name also reaches the web through `GET /instance` (consent, sign-in).
 */
export function refreshThemes(qc: QueryClient) {
	void qc.invalidateQueries({ queryKey: queryKeys.ocicatJson });
	void qc.invalidateQueries({ queryKey: queryKeys.instance });
	void qc.invalidateQueries({
		predicate: (q) =>
			q.queryKey[0] === "workspaces" && q.queryKey[2] === "theme",
	});
}

export function useInstanceAppearance() {
	return useQuery({
		queryKey: appearanceKeys.instance,
		queryFn: async ({ signal }) =>
			checked(
				await get<InstanceAppearanceAnswer>("/admin/appearance", signal),
				(s) => ({
					parse(value) {
						const v = value as { appearance?: unknown; theme?: unknown };
						s.InstanceAppearance.parse(v.appearance);
						s.ThemeDTO.parse(v.theme);
					},
				}),
			),
	});
}

export function useUpdateInstanceAppearance() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: UpdateInstanceAppearanceInput) =>
			api<InstanceAppearanceAnswer>("PATCH", "/admin/appearance", input),
		onSuccess: (answer) => {
			qc.setQueryData(appearanceKeys.instance, answer);
			refreshThemes(qc);
		},
	});
}

export function useWorkspaceAppearance(ws: string | undefined) {
	return useQuery({
		queryKey: appearanceKeys.workspace(ws ?? ""),
		enabled: Boolean(ws),
		queryFn: async ({ signal }) =>
			checked(
				await get<WorkspaceAppearance>(
					`${wsPath(ws ?? "")}/appearance`,
					signal,
				),
				(s) => s.WorkspaceAppearance,
			),
	});
}

export function useUpdateWorkspaceAppearance(ws: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: UpdateWorkspaceAppearanceInput) =>
			api<WorkspaceAppearanceAnswer>(
				"PATCH",
				`${wsPath(ws)}/appearance`,
				input,
			),
		onSuccess: (answer) => {
			qc.setQueryData(appearanceKeys.workspace(ws), answer.appearance);
			refreshThemes(qc);
		},
	});
}

/**
 * Uploads an image for a logo or the favicon (`ws` = a workspace's, none = the installation's);
 * with `purpose` "login" the installation's sign-in image (a bigger cap), with "loading" a loading
 * animation (the installation's or the space's; 1 MB, may be a GIF).
 */
export function useUploadBrandAsset(
	ws?: string,
	purpose: BrandAssetPurpose = "logo",
) {
	const path = ws
		? `${wsPath(ws)}/appearance/assets`
		: "/admin/appearance/assets";
	return useMutation({
		mutationFn: async (file: File) =>
			checked(
				await upload<BrandAssetDTO>(
					purpose === "logo" ? path : `${path}?purpose=${purpose}`,
					file,
					file.name,
				),
				(s) => s.BrandAssetDTO,
			),
	});
}
