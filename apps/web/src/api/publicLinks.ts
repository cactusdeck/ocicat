import type {
	PublicBoardDTO,
	PublicLinkDTO,
	PublicLinkResponse,
} from "@cactusdeck/pulso-shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, anonymousGet, api } from "./client";
import { checked, get } from "./queries";

/*
 * A project's read-only public link: managing it (`project.share`, Ajustes → Compartir) and the
 * board anyone with the link sees (`/public/:token`, no session). The token travels only in the
 * page's own address and in the board's request: it is never logged, stored or put in a title.
 */

/** How often the public board asks again while the page is on screen (never while it is hidden). */
export const PUBLIC_BOARD_REFRESH_MS = 60_000;

export const publicLinkKeys = {
	link: (projectId: string) => ["projects", projectId, "public-link"] as const,
	board: (token: string) => ["public-board", token] as const,
};

/** How the project's live link is asked for (also once after restoring a project). */
export function publicLinkQuery(projectId: string) {
	return {
		queryKey: publicLinkKeys.link(projectId),
		queryFn: async ({ signal }: { signal: AbortSignal }) =>
			checked(
				await get<PublicLinkResponse>(
					`/projects/${encodeURIComponent(projectId)}/public-link`,
					signal,
				),
				(s) => s.PublicLinkResponse,
			),
	};
}

/** The project's live link, or `null`. Only asked for by who may share (`canShare`). */
export function usePublicLink(projectId: string, enabled: boolean) {
	return useQuery({ ...publicLinkQuery(projectId), enabled });
}

/** Makes the link, or "Cambiar enlace": the live one stops working and another takes its place. */
export function useCreatePublicLink(projectId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async () =>
			checked(
				await api<PublicLinkDTO>(
					"POST",
					`/projects/${encodeURIComponent(projectId)}/public-link`,
				),
				(s) => s.PublicLinkDTO,
			),
		onSuccess: (link) =>
			qc.setQueryData<PublicLinkResponse>(publicLinkKeys.link(projectId), {
				link,
			}),
	});
}

/** "Desactivar": the board stops being visible through the link. */
export function useRevokePublicLink(projectId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: () =>
			api<void>(
				"DELETE",
				`/projects/${encodeURIComponent(projectId)}/public-link`,
			),
		onSuccess: () =>
			qc.setQueryData<PublicLinkResponse>(publicLinkKeys.link(projectId), {
				link: null,
			}),
	});
}

/** A link that opens nothing: the same 404 whatever the reason, and nothing more to ask. */
export const isGoneLink = (error: unknown) =>
	error instanceof ApiError && error.status === 404;

/**
 * The board behind `token`, asked for as nobody (no cookie), again every minute while the page is
 * visible. A refused or failed refresh keeps the last board (the page says so); a link that opened
 * nothing stops asking (not even when the window gets the focus or the connection back).
 */
export function usePublicBoard(token: string) {
	return useQuery({
		queryKey: publicLinkKeys.board(token),
		queryFn: async ({ signal }) =>
			checked(
				await anonymousGet<PublicBoardDTO>(
					`/public/boards/${encodeURIComponent(token)}`,
					signal,
				),
				(s) => s.PublicBoardDTO,
			),
		refetchInterval: (query) =>
			isGoneLink(query.state.error) ? false : PUBLIC_BOARD_REFRESH_MS,
		refetchIntervalInBackground: false,
		refetchOnWindowFocus: (query) => !isGoneLink(query.state.error),
		refetchOnReconnect: (query) => !isGoneLink(query.state.error),
		meta: { public: true },
	});
}
