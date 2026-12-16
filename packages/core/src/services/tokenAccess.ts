import { tokensEqual } from "@ocicat/shared";
import { and, eq, gt, inArray, isNull, or, type SQL } from "drizzle-orm";
import type { Ctx } from "../ctx";
import {
	apiTokens,
	memberships,
	oauthClients,
	oauthRefresh,
	users,
} from "../db/schema";
import type { DbOrTx } from "../db/types";

/** A token row with what decides whether it still opens a door. */
export interface TokenRecord {
	token: typeof apiTokens.$inferSelect;
	userDisabledAt: number | null;
	/** `null` when the person is not (or no longer) in the token's workspace. */
	role: string | null;
	clientName: string | null;
}

/** One query: the token row, its person's state, their membership and the OAuth client name. */
function recordQuery(db: DbOrTx) {
	return db
		.select({
			token: apiTokens,
			userDisabledAt: users.disabledAt,
			role: memberships.role,
			clientName: oauthClients.name,
		})
		.from(apiTokens)
		.innerJoin(users, eq(users.id, apiTokens.userId))
		.leftJoin(
			memberships,
			and(
				eq(memberships.workspaceId, apiTokens.workspaceId),
				eq(memberships.userId, apiTokens.userId),
			),
		)
		.leftJoin(oauthClients, eq(oauthClients.id, apiTokens.clientId));
}

export async function loadTokenByPrefix(
	db: DbOrTx,
	prefix: string,
): Promise<TokenRecord | null> {
	const [row] = await recordQuery(db)
		.where(eq(apiTokens.prefix, prefix))
		.limit(1);
	return row ?? null;
}

export async function loadTokenById(
	db: DbOrTx,
	id: string,
): Promise<TokenRecord | null> {
	const [row] = await recordQuery(db).where(eq(apiTokens.id, id)).limit(1);
	return row ?? null;
}

/**
 * The `api_tokens` rows that count against a person's token cap at `now`:
 * not revoked and either unexpired or, for an OAuth authorization, holding a
 * refresh token that can still renew it (its access token lives an hour, the
 * authorization as long as its refresh token).
 */
export function countsAgainstCap(db: DbOrTx, now: number): SQL {
	return and(
		isNull(apiTokens.revokedAt),
		or(
			isNull(apiTokens.expiresAt),
			gt(apiTokens.expiresAt, now),
			inArray(
				apiTokens.id,
				db
					.select({ id: oauthRefresh.tokenId })
					.from(oauthRefresh)
					.where(
						and(isNull(oauthRefresh.usedAt), gt(oauthRefresh.expiresAt, now)),
					),
			),
		),
	) as SQL;
}

/** Not revoked, not expired at `now`, person enabled and still in the workspace. */
export function isLive(record: TokenRecord, now: number): boolean {
	const { token } = record;
	return (
		token.revokedAt === null &&
		(token.expiresAt === null || token.expiresAt > now) &&
		record.userDisabledAt === null &&
		record.role !== null
	);
}

/**
 * Fresh and uncached: whether the token still opens the door right now. Open
 * connections (MCP, live channel) ask this again from time to time; pass
 * `userId` to also require that the token belongs to that person, and
 * `hash` (of the secret a connection opened with) to require that the secret
 * is still the same: an OAuth refresh rotates it on the same token.
 */
export async function tokenStillValid(
	ctx: Ctx,
	tokenId: string,
	userId?: string,
	hash?: string,
): Promise<boolean> {
	const record = await loadTokenById(ctx.db, tokenId);
	return (
		record !== null &&
		(userId === undefined || record.token.userId === userId) &&
		(hash === undefined || tokensEqual(record.token.hash, hash)) &&
		isLive(record, ctx.now())
	);
}
