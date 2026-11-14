import { PulsoError } from "@cactusdeck/pulso-shared";
import { and, inArray, isNotNull, isNull, lt } from "drizzle-orm";
import type { Ctx } from "../ctx";
import {
	attachments,
	invitations,
	passwordResets,
	sessions,
	tasks,
} from "../db/schema";
import { runTx } from "../db/tx";

/** Housekeeping the server runs on a timer. No actor: these are system sweeps. */

/** A file this young may belong to an upload that has not written its row yet. */
export const ORPHAN_MIN_AGE_MS = 24 * 60 * 60 * 1000;

/** How many rows one transaction (or one lookup) handles. */
const BATCH = 100;

/** The shape of an attachment key (a lowercase UUID); anything else is not ours to touch. */
const ATTACHMENT_KEY =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function warnFile(ctx: Ctx, key: string, e: unknown) {
	ctx.log.warn(
		`[pulso] could not remove stored file ${key}: ${e instanceof Error ? e.message : String(e)}`,
	);
}

/** Deletes files one by one; a failure is logged and the file left for the orphan sweep. */
async function deleteFiles(ctx: Ctx, keys: string[]): Promise<number> {
	let gone = 0;
	for (const key of keys) {
		try {
			await ctx.files.delete(key);
			gone += 1;
		} catch (e) {
			warnFile(ctx, key, e);
		}
	}
	return gone;
}

/**
 * Removes for good the tasks soft-deleted more than `olderThanMs` ago (age, not
 * a cutoff), with everything that hangs from them (attachment rows, comments,
 * relations, notices cascade; sub-tasks are detached). The files go AFTER the
 * transaction that removed their rows; one that fails to delete is logged and
 * left for `purgeOrphanFiles`. A task restored before its batch is deleted is
 * never purged: the age is checked again in the same statement that deletes it.
 */
export async function purgeDeletedTasks(
	ctx: Ctx,
	olderThanMs: number,
): Promise<{ tasks: number; files: number }> {
	if (!Number.isFinite(olderThanMs) || olderThanMs < 0)
		throw new PulsoError("validation", "La antigüedad no es válida");
	const cutoff = ctx.now() - olderThanMs;
	const total = { tasks: 0, files: 0 };
	for (;;) {
		const batch = await runTx(ctx, async (tx) => {
			const chosen = await tx
				.select({ id: tasks.id })
				.from(tasks)
				.where(and(isNotNull(tasks.deletedAt), lt(tasks.deletedAt, cutoff)))
				.limit(BATCH);
			if (chosen.length === 0) return { ids: [], keys: [] };
			const ids = chosen.map((t) => t.id);
			const rows = await tx
				.select({ taskId: attachments.taskId, key: attachments.storageKey })
				.from(attachments)
				.where(inArray(attachments.taskId, ids));
			const removed = await tx
				.delete(tasks)
				.where(
					and(
						inArray(tasks.id, ids),
						isNotNull(tasks.deletedAt),
						lt(tasks.deletedAt, cutoff),
					),
				)
				.returning({ id: tasks.id });
			const gone = new Set(removed.map((t) => t.id));
			return {
				ids: [...gone],
				keys: rows.filter((r) => gone.has(r.taskId)).map((r) => r.key),
			};
		});
		if (batch.ids.length === 0) break;
		total.tasks += batch.ids.length;
		total.files += await deleteFiles(ctx, batch.keys);
	}
	return total;
}

/**
 * Removes stored files that no attachment row points to and that were written
 * more than 24 h ago (an upload in flight is younger). Only keys shaped like an
 * attachment key are considered. Returns how many were removed.
 */
export async function purgeOrphanFiles(ctx: Ctx): Promise<number> {
	const cutoff = ctx.now() - ORPHAN_MIN_AGE_MS;
	let gone = 0;
	let batch: string[] = [];
	const sweep = async () => {
		if (batch.length === 0) return;
		const keys = batch;
		batch = [];
		const used = new Set(
			(
				await ctx.db
					.select({ key: attachments.storageKey })
					.from(attachments)
					.where(inArray(attachments.storageKey, keys))
			).map((r) => r.key),
		);
		gone += await deleteFiles(
			ctx,
			keys.filter((k) => !used.has(k)),
		);
	};
	for await (const file of ctx.files.list("")) {
		if (!ATTACHMENT_KEY.test(file.key) || file.modifiedAt >= cutoff) continue;
		batch.push(file.key);
		if (batch.length >= BATCH) await sweep();
	}
	await sweep();
	return gone;
}

/**
 * Removes sessions, password-reset links and invitations whose expiry has
 * passed. Accepted invitations stay: they are the record of who joined how.
 */
export async function purgeExpired(
	ctx: Ctx,
): Promise<{ sessions: number; passwordResets: number; invitations: number }> {
	const now = ctx.now();
	return runTx(ctx, async (tx) => {
		const s = await tx
			.delete(sessions)
			.where(lt(sessions.expiresAt, now))
			.returning({ id: sessions.id });
		const p = await tx
			.delete(passwordResets)
			.where(lt(passwordResets.expiresAt, now))
			.returning({ id: passwordResets.id });
		const i = await tx
			.delete(invitations)
			.where(
				and(lt(invitations.expiresAt, now), isNull(invitations.acceptedAt)),
			)
			.returning({ id: invitations.id });
		return {
			sessions: s.length,
			passwordResets: p.length,
			invitations: i.length,
		};
	});
}
