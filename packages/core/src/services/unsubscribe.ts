import {
	NOTIFICATION_KINDS,
	type NotificationKind,
	PulsoError,
	UnsubscribeResultDTO,
	UnsubscribeToken,
} from "@cactusdeck/pulso-shared";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { unsubscribeTokens, users } from "../db/schema";
import { runTx } from "../db/tx";
import { mergeNotifyPrefs } from "./notifyPrefs";
import { announce, workspaceIdsOfUser } from "./realtime";

/**
 * "Dejar de recibir estos correos": every notice or digest mail carries a link
 * (and the `List-Unsubscribe` header, RFC 8058) that turns off what that mail
 * was about, without signing in. Single use, 60 days; only the hash is kept.
 */

const DAY = 24 * 60 * 60 * 1000;
/** How long an unsubscribe link works. */
export const UNSUBSCRIBE_TTL_MS = 60 * DAY;

export type UnsubscribeWhat = NotificationKind[] | "digest";

/** Used, expired, invented or of an account that is gone: one answer that reveals nothing. */
const invalidLink = () =>
	new PulsoError("expired", {
		es: "El enlace no es válido o venció",
		en: "The link is not valid or has expired",
	});

/**
 * Makes the link of one mail: `what` is the notice kinds that mail carries, or
 * the digest. Returns the token in clear, only for the link. Hashes before the
 * transaction; call it outside any transaction (from the mail's render).
 */
export async function issueUnsubscribe(
	ctx: Ctx,
	userId: string,
	what: UnsubscribeWhat,
): Promise<string> {
	const token = ctx.randomToken();
	const tokenHash = await ctx.sha256(token);
	const now = ctx.now();
	const kinds =
		what === "digest"
			? what
			: NOTIFICATION_KINDS.filter((k) => what.includes(k));
	await runTx(ctx, (tx) =>
		tx.insert(unsubscribeTokens).values({
			id: ctx.newId(),
			userId,
			tokenHash,
			what: JSON.stringify(kinds),
			createdAt: now,
			expiresAt: now + UNSUBSCRIBE_TTL_MS,
			usedAt: null,
		}),
	);
	return token;
}

function parseWhat(raw: string): UnsubscribeWhat | null {
	try {
		const parsed = UnsubscribeResultDTO.shape.what.safeParse(JSON.parse(raw));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

/**
 * Follows an unsubscribe link (no session: a mail provider may post it):
 * turns off the mail of those kinds, or the digest, and tells the person's
 * open tabs (`me`). Any token that cannot do that gets the same `expired`.
 */
export async function confirmUnsubscribe(
	ctx: Ctx,
	token: string,
): Promise<UnsubscribeResultDTO> {
	const parsed = UnsubscribeToken.safeParse(token);
	if (!parsed.success) throw invalidLink();
	const tokenHash = await ctx.sha256(parsed.data);
	const now = ctx.now();
	return runTx(ctx, async (tx) => {
		// Claiming the row (unused and unexpired) is atomic: only one caller wins.
		const [claimed] = await tx
			.update(unsubscribeTokens)
			.set({ usedAt: now })
			.where(
				and(
					eq(unsubscribeTokens.tokenHash, tokenHash),
					isNull(unsubscribeTokens.usedAt),
					gt(unsubscribeTokens.expiresAt, now),
				),
			)
			.returning();
		if (!claimed) throw invalidLink();
		const what = parseWhat(claimed.what);
		const [user] = await tx
			.select()
			.from(users)
			.where(eq(users.id, claimed.userId))
			.limit(1);
		if (what === null || !user || user.disabledAt !== null) throw invalidLink();

		await tx
			.update(users)
			.set(
				mergeNotifyPrefs(
					user,
					what === "digest"
						? { digest: { enabled: false } }
						: { email: Object.fromEntries(what.map((k) => [k, false])) },
				),
			)
			.where(eq(users.id, user.id));
		for (const workspaceId of await workspaceIdsOfUser(tx, user.id))
			announce(tx, { type: "me", workspaceId, at: now }, user.id);
		return { what };
	});
}
