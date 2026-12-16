import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	apiTokens,
	invitations,
	oauthCodes,
	oauthRefresh,
	passwordResets,
} from "../db/schema";
import type { Tx } from "../db/types";
import { recordAdminEvent } from "./adminEvents";
import { revokeUserSessions } from "./auth";
import { announceAccessOf } from "./realtime";

/**
 * Ends, inside the caller's transaction, every way back into the account of
 * `userId`: browser sessions (except `keepSessionId`), personal tokens and
 * OAuth authorizations in every workspace, their refresh tokens, authorization
 * codes not yet exchanged, unused password-reset links for the person and the
 * ones they handed over as an admin. Run it whenever the
 * account changes hands or its owner wants intruders out (disable, password
 * reset or change, a provider taking over an unproven address). Nothing here
 * is undone later: enabling the account again or signing in anew asks for new
 * tokens. Open connections of the revoked tokens are told to check again.
 */
export async function revokeCredentials(
	ctx: Ctx,
	tx: Tx,
	userId: string,
	opts: { keepSessionId?: string; actor?: Actor } = {},
): Promise<void> {
	const now = ctx.now();
	await revokeUserSessions(ctx, userId, opts.keepSessionId, tx);
	const revoked = await tx
		.update(apiTokens)
		.set({ revokedAt: now })
		.where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)))
		.returning({ workspaceId: apiTokens.workspaceId });
	await tx
		.update(oauthRefresh)
		.set({ usedAt: now })
		.where(
			and(
				isNull(oauthRefresh.usedAt),
				inArray(
					oauthRefresh.tokenId,
					tx
						.select({ id: apiTokens.id })
						.from(apiTokens)
						.where(eq(apiTokens.userId, userId)),
				),
			),
		);
	await tx
		.update(oauthCodes)
		.set({ usedAt: now })
		.where(and(eq(oauthCodes.userId, userId), isNull(oauthCodes.usedAt)));
	await tx
		.delete(passwordResets)
		.where(
			and(eq(passwordResets.userId, userId), isNull(passwordResets.usedAt)),
		);
	await dropResetsIssuedBy(tx, userId);
	const workspaceIds = [...new Set(revoked.map((r) => r.workspaceId))];
	if (workspaceIds.length > 0)
		announceAccessOf(
			tx,
			ctx,
			opts.actor ?? { kind: "system" },
			workspaceIds,
			userId,
		);
}

/**
 * Deletes the unused hand-over links `userId` created, inside the caller's
 * transaction: they lose the right to make them (no longer an installation
 * admin, disabled) or someone else may have used their account, so their
 * links go too.
 */
export async function dropResetsIssuedBy(tx: Tx, userId: string) {
	await tx
		.delete(passwordResets)
		.where(
			and(eq(passwordResets.createdBy, userId), isNull(passwordResets.usedAt)),
		);
}

/**
 * Revokes, inside the caller's transaction, the invitations `userId` created
 * that could still be accepted (not revoked, not expired and, for email
 * invitations, not accepted). Run when the account is disabled: an invitation
 * that only failed while its creator was disabled would work again once the
 * account is enabled. Enabled again, the person invites anew.
 */
export async function revokeInvitationsBy(
	ctx: Ctx,
	tx: Tx,
	userId: string,
	actor: Actor,
): Promise<void> {
	const now = ctx.now();
	const revoked = await tx
		.update(invitations)
		.set({ revokedAt: now })
		.where(
			and(
				eq(invitations.createdBy, userId),
				isNull(invitations.revokedAt),
				gt(invitations.expiresAt, now),
				or(isNull(invitations.email), isNull(invitations.acceptedAt)),
			),
		)
		.returning({
			id: invitations.id,
			workspaceId: invitations.workspaceId,
			email: invitations.email,
		});
	for (const inv of revoked)
		await recordAdminEvent(ctx, tx, actor, {
			kind: "invitation.revoked",
			workspaceId: inv.workspaceId,
			projectId: null,
			targetId: inv.id,
			data: { email: inv.email },
		});
}

/**
 * Revokes, inside the caller's transaction, the live tokens `userId` created
 * for someone else (an agent's tokens made by an admin): that person saw
 * their secrets. Run when the account is disabled, and when an account
 * disabled before this was recorded is enabled. The agents keep their other
 * tokens and stay enabled; their open connections are told to check again.
 * Tokens created before the creator was recorded (`created_by` null) are not
 * covered.
 */
export async function revokeTokensIssuedBy(
	ctx: Ctx,
	tx: Tx,
	userId: string,
	actor: Actor,
): Promise<void> {
	const now = ctx.now();
	const revoked = await tx
		.update(apiTokens)
		.set({ revokedAt: now })
		.where(
			and(
				eq(apiTokens.createdBy, userId),
				isNull(apiTokens.revokedAt),
				or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, now)),
			),
		)
		.returning({
			id: apiTokens.id,
			userId: apiTokens.userId,
			workspaceId: apiTokens.workspaceId,
			name: apiTokens.name,
			kind: apiTokens.kind,
		});
	const told = new Set<string>();
	for (const token of revoked) {
		const key = `${token.userId} ${token.workspaceId}`;
		if (!told.has(key)) {
			told.add(key);
			announceAccessOf(tx, ctx, actor, [token.workspaceId], token.userId);
		}
		await recordAdminEvent(ctx, tx, actor, {
			kind: "token.revoked",
			workspaceId: token.workspaceId,
			projectId: null,
			targetId: token.id,
			data: { name: token.name, kind: token.kind, ownerId: token.userId },
		});
	}
}
