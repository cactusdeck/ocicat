import { UNDOABLE_EVENT_KINDS } from "@cactusdeck/pulso-shared";
import { and, eq, inArray, isNull, notLike, type SQL } from "drizzle-orm";
import { projects, taskEvents } from "../db/schema";

/** Marks the events an undo writes (`data.undoOf`): they are never changes of a session. */
export const UNDO_MARK = '%"undoOf"%';

/**
 * The events an "undo the whole session" would still take: the one definition behind both the cap
 * check of `undoSession` and the `pending` count of `listAgentSessions`, so they cannot drift.
 * Not undone yet, of a kind an undo can reverse, not an undo's own event, made in `workspaceId`
 * (the caller joins `tasks` and `projects`), with `tokenId` when the actor is a token, and by
 * `ownerId` (or by nobody, for `null`) when given.
 */
export function undoableSessionEvents(scope: {
	sessionIds: string[];
	workspaceId: string;
	tokenId?: string | undefined;
	ownerId?: string | null | undefined;
}): SQL {
	const parts: (SQL | undefined)[] = [
		inArray(taskEvents.agentSessionId, scope.sessionIds),
		notLike(taskEvents.data, UNDO_MARK),
		inArray(taskEvents.kind, [...UNDOABLE_EVENT_KINDS]),
		isNull(taskEvents.undoneBy),
		eq(projects.workspaceId, scope.workspaceId),
		scope.tokenId === undefined
			? undefined
			: eq(taskEvents.tokenId, scope.tokenId),
		scope.ownerId === undefined
			? undefined
			: scope.ownerId === null
				? isNull(taskEvents.actorId)
				: eq(taskEvents.actorId, scope.ownerId),
	];
	return and(...parts) as SQL;
}
