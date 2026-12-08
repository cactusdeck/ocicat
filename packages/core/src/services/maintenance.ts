import { GITHUB_DELIVERY_TTL_MS, PulsoError } from "@cactusdeck/pulso-shared";
import { and, eq, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import type { Ctx } from "../ctx";
import {
	attachments,
	boardBackgrounds,
	brandAssets,
	emailVerifications,
	importJobs,
	instanceSettings,
	integrationDeliveries,
	invitations,
	passwordResets,
	sessions,
	subscriptions,
	tasks,
	unsubscribeTokens,
	users,
	workspaces,
} from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";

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
 * relations, notices cascade; sub-tasks are detached; their subscriptions are
 * removed here). The files go AFTER the
 * transaction that removed their rows; one that fails to delete is logged and
 * left for `purgeOrphanFiles`. A task restored before its batch is deleted is
 * never purged: the age is checked again in the same statement that deletes it.
 */
export async function purgeDeletedTasks(
	ctx: Ctx,
	olderThanMs: number,
): Promise<{ tasks: number; files: number }> {
	if (!Number.isFinite(olderThanMs) || olderThanMs < 0)
		throw new PulsoError("validation", {
			es: "La antigüedad no es válida",
			en: "The age is not valid",
		});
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
			// No foreign key on epic_id: the tasks of a purged epic lose the link.
			await tx
				.update(tasks)
				.set({ epicId: null })
				.where(inArray(tasks.epicId, ids));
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
			// No foreign key on target_id either: who followed or muted them goes too.
			if (gone.size > 0)
				await tx
					.delete(subscriptions)
					.where(
						and(
							eq(subscriptions.targetType, "task"),
							inArray(subscriptions.targetId, [...gone]),
						),
					);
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
 * True when the store holds at least one file of the attachment shape, of any
 * age, in the first page of its listing: S3 answers with one request, never
 * walking the bucket (a first page of 1,000 foreign keys reads as no files).
 */
export async function hasStoredFiles(
	ctx: Pick<Ctx, "files">,
): Promise<boolean> {
	for await (const file of ctx.files.list("", { onePage: true }))
		if (ATTACHMENT_KEY.test(file.key)) return true;
	return false;
}

/** Nobody in the database yet: a new installation, or a new and empty database. */
async function databaseIsEmpty(ctx: Ctx): Promise<boolean> {
	const [row] = await ctx.db.select({ id: users.id }).from(users).limit(1);
	return row === undefined;
}

/** Databases whose refusal to sweep was already logged (once per process). */
const refusedSweep = new WeakSet<object>();

/**
 * Removes stored files that no attachment, logo, board background or import
 * points to and that were written more than 24 h ago (an upload in flight is younger). Only keys shaped like an
 * attachment key are considered. Returns how many were removed.
 *
 * While the database is empty (nobody in it) it removes nothing and says so
 * once: files with an empty database are another installation's (a data
 * directory reused with a new database), not orphans.
 */
export async function purgeOrphanFiles(ctx: Ctx): Promise<number> {
	const cutoff = ctx.now() - ORPHAN_MIN_AGE_MS;
	let empty: boolean | undefined;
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
		// Logos and favicons live in the same store: a file they use is not an orphan.
		for (const r of await ctx.db
			.select({ key: brandAssets.storageKey })
			.from(brandAssets)
			.where(inArray(brandAssets.storageKey, keys)))
			used.add(r.key);
		// So are the images behind project boards.
		for (const r of await ctx.db
			.select({ key: boardBackgrounds.storageKey })
			.from(boardBackgrounds)
			.where(inArray(boardBackgrounds.storageKey, keys)))
			used.add(r.key);
		// And the exports waiting to be imported (an import drops its own file when it ends).
		for (const r of await ctx.db
			.select({ key: importJobs.storageKey })
			.from(importJobs)
			.where(inArray(importJobs.storageKey, keys)))
			if (r.key) used.add(r.key);
		gone += await deleteFiles(
			ctx,
			keys.filter((k) => !used.has(k)),
		);
	};
	for await (const file of ctx.files.list("")) {
		if (!ATTACHMENT_KEY.test(file.key) || file.modifiedAt >= cutoff) continue;
		empty ??= await databaseIsEmpty(ctx);
		if (empty) {
			if (!refusedSweep.has(ctx.db)) {
				refusedSweep.add(ctx.db);
				ctx.log.warn(
					"[pulso] no se borran archivos huérfanos: la base de datos está vacía y hay archivos guardados, que serían de otra instalación. Revisa que Pulso use la base de datos de esta carpeta de datos.",
				);
			}
			return 0;
		}
		batch.push(file.key);
		if (batch.length >= BATCH) await sweep();
	}
	await sweep();
	return gone;
}

/** Every brand asset id the installation or a workspace points to. */
async function usedBrandAssetIds(db: DbOrTx): Promise<Set<string>> {
	const used = new Set<string>();
	const add = (raw: string | null | undefined) => {
		if (!raw) return;
		try {
			const v: unknown = JSON.parse(raw);
			if (v && typeof v === "object")
				for (const id of Object.values(v))
					if (typeof id === "string") used.add(id);
		} catch {
			// an unreadable value references nothing
		}
	};
	const [setting] = await db
		.select({ value: instanceSettings.value })
		.from(instanceSettings)
		.where(eq(instanceSettings.key, "appearance"));
	add(setting?.value);
	for (const w of await db
		.select({ appearance: workspaces.appearance })
		.from(workspaces)
		.where(isNotNull(workspaces.appearance)))
		add(w.appearance);
	return used;
}

/**
 * Removes the logos and favicons uploaded more than 24 h ago that neither the
 * installation nor a workspace uses (a replaced logo, an upload never saved),
 * row and file. The use is checked in the same transaction that deletes the row.
 */
export async function purgeUnusedBrandAssets(ctx: Ctx): Promise<number> {
	const cutoff = ctx.now() - ORPHAN_MIN_AGE_MS;
	const keys = await runTx(ctx, async (tx) => {
		const used = await usedBrandAssetIds(tx);
		const old = await tx
			.select({ id: brandAssets.id, key: brandAssets.storageKey })
			.from(brandAssets)
			.where(lt(brandAssets.createdAt, cutoff));
		const unused = old.filter((a) => !used.has(a.id));
		for (let i = 0; i < unused.length; i += BATCH)
			await tx.delete(brandAssets).where(
				inArray(
					brandAssets.id,
					unused.slice(i, i + BATCH).map((a) => a.id),
				),
			);
		return unused.map((a) => a.key);
	});
	await deleteFiles(ctx, keys);
	return keys.length;
}

/**
 * Removes sessions, password-reset links and invitations whose expiry has
 * passed, email-verification and unsubscribe links that expired or were
 * used, and GitHub delivery ids older than seven days. Accepted invitations
 * stay: they are the record of who joined how.
 */
export async function purgeExpired(ctx: Ctx): Promise<{
	sessions: number;
	passwordResets: number;
	invitations: number;
	emailVerifications: number;
	unsubscribeTokens: number;
	githubDeliveries: number;
}> {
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
		const v = await tx
			.delete(emailVerifications)
			.where(
				or(
					lt(emailVerifications.expiresAt, now),
					isNotNull(emailVerifications.usedAt),
				),
			)
			.returning({ id: emailVerifications.id });
		const u = await tx
			.delete(unsubscribeTokens)
			.where(
				or(
					lt(unsubscribeTokens.expiresAt, now),
					isNotNull(unsubscribeTokens.usedAt),
				),
			)
			.returning({ id: unsubscribeTokens.id });
		const g = await tx
			.delete(integrationDeliveries)
			.where(lt(integrationDeliveries.createdAt, now - GITHUB_DELIVERY_TTL_MS))
			.returning({ id: integrationDeliveries.deliveryId });
		return {
			sessions: s.length,
			passwordResets: p.length,
			invitations: i.length,
			emailVerifications: v.length,
			unsubscribeTokens: u.length,
			githubDeliveries: g.length,
		};
	});
}
