import type {
	ActivityItemDTO,
	ActivityPageDTO,
	CommentDTO,
	Reaction,
} from "@ocicat/shared";
import {
	type InfiniteData,
	type QueryClient,
	useInfiniteQuery,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import { api } from "./client";
import { checked, get } from "./queries";
import { taskKeys } from "./tasks";

/** Items per request: the section shows this many and "Ver anteriores" asks for the next ones. */
export const ACTIVITY_PAGE_SIZE = 30;

type Pages = InfiniteData<ActivityPageDTO, string | null>;

/**
 * Comments and history of a task (or its comments only, with `type`), newest first, a page at a
 * time (`nextCursor` drives `fetchNextPage`).
 */
export function useActivity(taskId: string, type?: "comment") {
	return useInfiniteQuery({
		queryKey: taskKeys.activity(taskId, type),
		initialPageParam: null as string | null,
		queryFn: async ({ pageParam, signal }) => {
			const query = new URLSearchParams({ limit: String(ACTIVITY_PAGE_SIZE) });
			if (type) query.set("type", type);
			if (pageParam !== null) query.set("cursor", pageParam);
			return checked(
				await get<ActivityPageDTO>(
					`/tasks/${encodeURIComponent(taskId)}/activity?${query.toString()}`,
					signal,
				),
				(s) => s.ActivityPageDTO,
			);
		},
		getNextPageParam: (last) => last.nextCursor ?? undefined,
	});
}

/**
 * Rewrites the comments already on screen (a changed one, or `null` for a deleted one), in every
 * list of the task: the whole activity and the comments only.
 */
function patchComment(
	qc: QueryClient,
	taskId: string,
	commentId: string,
	next: (comment: CommentDTO) => CommentDTO | null,
) {
	qc.setQueriesData<Pages>({ queryKey: taskKeys.activity(taskId) }, (old) => {
		if (!old) return old;
		return {
			...old,
			pages: old.pages.map((page) => ({
				...page,
				items: page.items.flatMap((item): ActivityItemDTO[] => {
					if (item.type !== "comment" || item.comment.id !== commentId)
						return [item];
					const comment = next(item.comment);
					return comment ? [{ type: "comment", comment }] : [];
				}),
			})),
		};
	});
}

/**
 * A comment sent from here shows at once at the newest end of every list of the task; the refresh
 * behind it confirms the order.
 */
function prependComment(qc: QueryClient, taskId: string, comment: CommentDTO) {
	qc.setQueriesData<Pages>({ queryKey: taskKeys.activity(taskId) }, (old) => {
		const first = old?.pages[0];
		if (!old || !first) return old;
		const known = old.pages.some((page) =>
			page.items.some(
				(item) => item.type === "comment" && item.comment.id === comment.id,
			),
		);
		if (known) return old;
		return {
			...old,
			pages: [
				{
					...first,
					items: [{ type: "comment" as const, comment }, ...first.items],
				},
				...old.pages.slice(1),
			],
		};
	});
}

export function useCreateComment(taskId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (body: string) =>
			checked(
				await api<CommentDTO>("POST", `/tasks/${taskId}/comments`, { body }),
				(s) => s.CommentDTO,
			),
		onSuccess: (comment) => {
			prependComment(qc, taskId, comment);
			void qc.invalidateQueries({ queryKey: taskKeys.activity(taskId) });
		},
	});
}

export function useUpdateComment(taskId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({ id, body }: { id: string; body: string }) =>
			checked(
				await api<CommentDTO>("PATCH", `/comments/${id}`, { body }),
				(s) => s.CommentDTO,
			),
		onSuccess: (comment) => {
			patchComment(qc, taskId, comment.id, () => comment);
			void qc.invalidateQueries({ queryKey: taskKeys.activity(taskId) });
		},
	});
}

export function useDeleteComment(taskId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => api<void>("DELETE", `/comments/${id}`),
		onSuccess: (_void, id) => {
			patchComment(qc, taskId, id, () => null);
			void qc.invalidateQueries({ queryKey: taskKeys.activity(taskId) });
		},
	});
}

/** My reaction on or off. It shows at once; a refusal puts the comment back as it was. */
export function useSetReaction(taskId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({
			comment,
			reaction,
			on,
		}: {
			comment: CommentDTO;
			reaction: Reaction;
			on: boolean;
			/** Who is reacting (for the immediate change on screen). */
			userId: string;
		}) =>
			checked(
				await api<CommentDTO>(
					on ? "PUT" : "DELETE",
					`/comments/${comment.id}/reactions/${encodeURIComponent(reaction)}`,
				),
				(s) => s.CommentDTO,
			),
		onMutate: async ({ comment, reaction, on, userId }) => {
			// A refetch already on its way must not land on top of the change.
			await qc.cancelQueries({ queryKey: taskKeys.activity(taskId) });
			patchComment(qc, taskId, comment.id, (old) => ({
				...old,
				reactions: withReaction(old.reactions, reaction, userId, on),
			}));
		},
		onError: (_error, { comment }) => {
			patchComment(qc, taskId, comment.id, (current) => ({
				...current,
				reactions: comment.reactions,
			}));
		},
		onSuccess: (comment) => {
			patchComment(qc, taskId, comment.id, () => comment);
		},
	});
}

function withReaction(
	reactions: CommentDTO["reactions"],
	reaction: Reaction,
	userId: string,
	on: boolean,
): CommentDTO["reactions"] {
	const has = reactions.some((r) => r.reaction === reaction);
	const next = has
		? reactions.map((r) =>
				r.reaction === reaction
					? {
							...r,
							userIds: on
								? [...new Set([...r.userIds, userId])]
								: r.userIds.filter((u) => u !== userId),
						}
					: r,
			)
		: on
			? [...reactions, { reaction, userIds: [userId] }]
			: reactions;
	return next.filter((r) => r.userIds.length > 0);
}
