import type { SubscriptionDTO } from "@cactusdeck/pulso-shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";
import { checked } from "./queries";
import { isCopyOf } from "./tasks";

/** What a person follows: a task, or a project (whose details live under its workspace). */
export type FollowTarget =
	| { type: "task"; id: string }
	| { type: "project"; id: string; workspaceId: string };

type Followed = { id: string; following: boolean };
type CachedQuery = { queryKey: readonly unknown[]; state: { data: unknown } };

/** Every cached copy of the target's details, whichever key (id, reference, key) it was read under. */
function copiesOf(target: FollowTarget): (q: CachedQuery) => boolean {
	if (target.type === "task") return isCopyOf(target.id);
	return (q) =>
		q.queryKey[0] === "workspaces" &&
		q.queryKey[1] === target.workspaceId &&
		q.queryKey[2] === "projects" &&
		q.queryKey[3] === "detail" &&
		(q.state.data as Followed | undefined)?.id === target.id;
}

/**
 * Follows (`true`) or unfollows (`false`) a task or a project: PUT or DELETE on its
 * `/subscription`. "Siguiendo" changes at once on every copy of its details; when the server
 * refuses, it goes back to what it was and the error reaches the caller. The answer is
 * `{ state }`; the details are asked for again to agree with the server.
 */
export function useFollow(target: FollowTarget) {
	const qc = useQueryClient();
	const key = ["follow", target.type, target.id] as const;
	const copies = copiesOf(target);
	const setFollowing = (following: boolean) =>
		qc.setQueriesData<Followed>({ predicate: copies }, (old) =>
			old ? { ...old, following } : old,
		);
	return useMutation({
		mutationKey: key,
		mutationFn: async (follow: boolean) =>
			checked(
				await api<SubscriptionDTO>(
					follow ? "PUT" : "DELETE",
					`/${target.type}s/${encodeURIComponent(target.id)}/subscription`,
				),
				(s) => s.SubscriptionDTO,
			),
		onMutate: async (follow) => {
			await qc.cancelQueries({ predicate: copies });
			const before = qc
				.getQueriesData<Followed>({ predicate: copies })
				.find(([, data]) => data)?.[1]?.following;
			setFollowing(follow);
			return { before };
		},
		onError: (_error, _follow, context) => {
			if (context?.before !== undefined) setFollowing(context.before);
		},
		onSettled: () => {
			// With another click still on its way, its answer will refresh the details.
			if (qc.isMutating({ mutationKey: key }) <= 1)
				void qc.invalidateQueries({ predicate: copies });
		},
	});
}
