import {
	ChangePasswordInput,
	type MeUserDTO,
	OcicatError,
	UpdateProfileInput,
	unauthenticated,
} from "@ocicat/shared";
import { eq } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { users } from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { assertNoToken } from "../policy";
import { revokeCredentials } from "./credentials";
import { toMeUserDTO } from "./mappers";
import { mergeNotifyPrefs } from "./notifyPrefs";
import { announce, groupEvent, workspaceIdsOfUser } from "./realtime";
import { parseInput } from "./validate";

/** The signed-in, enabled person behind `actor`; anything else is unauthenticated. */
export async function requireUser(db: DbOrTx, actor: Actor) {
	const [row] =
		actor.kind === "user"
			? await db.select().from(users).where(eq(users.id, actor.userId)).limit(1)
			: [];
	if (!row || row.disabledAt !== null) throw unauthenticated();
	return row;
}

export async function updateProfile(
	ctx: Ctx,
	actor: Actor,
	input: UpdateProfileInput,
): Promise<MeUserDTO> {
	assertNoToken(actor);
	const { notifyPrefs, ...patch } = parseInput(UpdateProfileInput, input);
	const current = await requireUser(ctx.db, actor);
	const changes = Object.fromEntries(
		Object.entries(patch).filter(([, v]) => v !== undefined),
	);
	const prefsChange =
		notifyPrefs !== undefined &&
		(notifyPrefs.email !== undefined || notifyPrefs.digest !== undefined);
	if (Object.keys(changes).length === 0 && !prefsChange)
		return toMeUserDTO(current);
	const [updated] = await runTx(ctx, async (tx) => {
		// Preferences are laid over what is saved NOW: a change made meanwhile
		// (another tab, an unsubscribe link) is kept.
		const prefs =
			prefsChange && notifyPrefs
				? mergeNotifyPrefs(await requireUser(tx, actor), notifyPrefs)
				: {};
		const rows = await tx
			.update(users)
			.set({ ...changes, ...prefs })
			.where(eq(users.id, current.id))
			.returning();
		// Name and avatar show in people lists, avatars and the inbox.
		if ("name" in changes || "avatarUrl" in changes)
			for (const workspaceId of await workspaceIdsOfUser(tx, current.id))
				announce(tx, groupEvent("members", workspaceId, null, actor, ctx));
		return rows;
	});
	return toMeUserDTO(updated ?? current);
}

export async function changePassword(
	ctx: Ctx,
	actor: Actor,
	input: ChangePasswordInput,
): Promise<void> {
	assertNoToken(actor);
	const { currentPassword, newPassword } = parseInput(
		ChangePasswordInput,
		input,
	);
	const user = await requireUser(ctx.db, actor);
	const ok = user.passwordHash
		? await ctx.hasher.verify(currentPassword, user.passwordHash)
		: false;
	if (!ok)
		throw new OcicatError(
			"validation",
			{
				es: "La contraseña actual no es correcta",
				en: "The current password is not correct",
			},
			{
				field: "currentPassword",
			},
		);

	const passwordHash = await ctx.hasher.hash(newPassword);
	const keep = actor.kind === "user" ? actor.sessionId : undefined;
	const verifiedHash = user.passwordHash;
	await runTx(ctx, async (tx) => {
		// The current password was checked outside the transaction; a reset or a
		// disable may have committed since. Write only over the hash we verified.
		const [current] = await tx
			.select({
				passwordHash: users.passwordHash,
				disabledAt: users.disabledAt,
			})
			.from(users)
			.where(eq(users.id, user.id))
			.limit(1);
		if (!current || current.disabledAt !== null) throw unauthenticated();
		if (current.passwordHash !== verifiedHash)
			throw new OcicatError(
				"validation",
				{
					es: "La contraseña actual no es correcta",
					en: "The current password is not correct",
				},
				{
					field: "currentPassword",
				},
			);
		await tx.update(users).set({ passwordHash }).where(eq(users.id, user.id));
		// A new password shuts out whoever may know the old one: the other
		// sessions, every token and agent sign-in. This session stays.
		await revokeCredentials(ctx, tx, user.id, { keepSessionId: keep, actor });
	});
}
