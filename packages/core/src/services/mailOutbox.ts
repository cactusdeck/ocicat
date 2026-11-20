import { and, asc, eq, gte, inArray, lt, lte } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { mailOutbox } from "../db/schema";
import { runTx } from "../db/tx";
import type { Tx } from "../db/types";
import { mailReady, scrubMailError } from "./mail";

/**
 * The persistent side of outgoing mail (the server's mail job renders and
 * sends; this decides what is due and what each result means). No actor:
 * these are system steps, and a row holds references only, never content.
 *
 * A row is `pending` until it is due, `sending` while one process works on it
 * (`takeDue` claims it), and then `sent`, `skipped` (nothing left to say, or
 * no mail configured any more) or, after 4 attempts, `failed`.
 *
 * Delivery is at least once: if the process dies between the SMTP send and
 * `markResult`, the row stays `sending`; 5 minutes later it is given back to
 * `pending` and that mail goes out again.
 */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** How long a notice waits for others of the same person to join it in one mail. */
export const NOTICE_DELAY_MS = 2 * MINUTE;
/** Waits before the 2nd, 3rd and 4th attempt; the 4th failure gives up. */
export const MAIL_RETRY_DELAYS_MS = [MINUTE, 5 * MINUTE, 30 * MINUTE] as const;
export const MAIL_MAX_ATTEMPTS = MAIL_RETRY_DELAYS_MS.length + 1;
export const MAIL_BATCH = 20;
/** A claim older than this was left by a process that stopped mid-send. */
export const SENDING_STALE_MS = 5 * MINUTE;
/** Finished rows are kept two weeks, for support. */
export const OUTBOX_KEEP_MS = 14 * DAY;

/** A claimed row, with its references read back. */
export type OutboxRow = {
	id: string;
	userId: string;
	/** Attempts started, this one included. */
	attempts: number;
} & (
	| { kind: "notice"; notificationIds: string[] }
	| { kind: "digest"; day: string }
);

type StoredRow = typeof mailOutbox.$inferSelect;

function parseRefs(raw: string): unknown {
	try {
		return JSON.parse(raw);
	} catch {
		return null;
	}
}

const noticeIds = (raw: string): string[] => {
	const refs = parseRefs(raw);
	return Array.isArray(refs)
		? refs.filter((r): r is string => typeof r === "string")
		: [];
};

function toOutboxRow(row: StoredRow, attempts: number): OutboxRow {
	const base = { id: row.id, userId: row.userId, attempts };
	if (row.kind === "digest") {
		const day = parseRefs(row.refs);
		return { ...base, kind: "digest", day: typeof day === "string" ? day : "" };
	}
	return { ...base, kind: "notice", notificationIds: noticeIds(row.refs) };
}

/**
 * Queues a mail for a notice, inside the transaction that created it. It joins
 * the person's pending notice mail if there is one (never one being sent), or
 * starts one due after the wait (`ctx.mailDelayMs`, 2 minutes by default).
 * Nothing is queued when the installation sends no mail.
 */
export async function enqueueNotice(
	ctx: Ctx,
	tx: Tx,
	userId: string,
	notificationId: string,
): Promise<void> {
	if (!(await mailReady(ctx, tx))) return;
	await queueNotice(ctx, tx, userId, notificationId);
}

/**
 * `enqueueNotice` for a caller that already asked `mailReady(ctx)` once for
 * several notices, so the settings are not read again for each one.
 */
export async function queueNotice(
	ctx: Ctx,
	tx: Tx,
	userId: string,
	notificationId: string,
): Promise<void> {
	await queueNotices(ctx, tx, new Map([[userId, [notificationId]]]));
}

/**
 * `queueNotice` for many notices of many people (`createNotifications`), in
 * order: one read of their pending notice mail, then one write per person
 * (its pending row grows, or a new one starts; new rows in one insert).
 */
export async function queueNotices(
	ctx: Ctx,
	tx: Tx,
	byUser: Map<string, string[]>,
): Promise<void> {
	if (byUser.size === 0) return;
	const userIds = [...byUser.keys()];
	const open = new Map<string, { id: string; refs: string }>();
	for (let i = 0; i < userIds.length; i += 500) {
		const rows = await tx
			.select({
				id: mailOutbox.id,
				userId: mailOutbox.userId,
				refs: mailOutbox.refs,
			})
			.from(mailOutbox)
			.where(
				and(
					inArray(mailOutbox.userId, userIds.slice(i, i + 500)),
					eq(mailOutbox.kind, "notice"),
					eq(mailOutbox.status, "pending"),
				),
			)
			.orderBy(asc(mailOutbox.sendAfter), asc(mailOutbox.id));
		// The one due first is the one a notice joins.
		for (const r of rows) if (!open.has(r.userId)) open.set(r.userId, r);
	}
	const now = ctx.now();
	const fresh: (typeof mailOutbox.$inferInsert)[] = [];
	for (const [userId, notificationIds] of byUser) {
		const row = open.get(userId);
		if (!row) {
			fresh.push({
				id: ctx.newId(),
				userId,
				kind: "notice",
				refs: JSON.stringify([...new Set(notificationIds)]),
				sendAfter: now + (ctx.mailDelayMs ?? NOTICE_DELAY_MS),
				createdAt: now,
			});
			continue;
		}
		const ids = noticeIds(row.refs);
		const added = notificationIds.filter(
			(id, i, all) => !ids.includes(id) && all.indexOf(id) === i,
		);
		if (added.length === 0) continue;
		await tx
			.update(mailOutbox)
			.set({ refs: JSON.stringify([...ids, ...added]) })
			.where(eq(mailOutbox.id, row.id));
	}
	for (let i = 0; i < fresh.length; i += 500)
		await tx.insert(mailOutbox).values(fresh.slice(i, i + 500));
}

/**
 * Queues the digest of `day` (`YYYY-MM-DD`) for a person, due now; once per
 * person and day. Nothing is queued when the installation sends no mail.
 */
export async function enqueueDigest(
	ctx: Ctx,
	tx: Tx,
	userId: string,
	day: string,
): Promise<void> {
	if (!(await mailReady(ctx, tx))) return;
	const refs = JSON.stringify(day);
	const [already] = await tx
		.select({ id: mailOutbox.id })
		.from(mailOutbox)
		.where(
			and(
				eq(mailOutbox.userId, userId),
				eq(mailOutbox.kind, "digest"),
				eq(mailOutbox.refs, refs),
			),
		)
		.limit(1);
	if (already) return;
	const now = ctx.now();
	await tx.insert(mailOutbox).values({
		id: ctx.newId(),
		userId,
		kind: "digest",
		refs,
		sendAfter: now,
		createdAt: now,
	});
}

/**
 * Claims up to `limit` due pending rows, oldest first: they go `sending` and
 * count one more attempt. Claims left stale by a stopped process are given
 * back first (or failed, when they already used every attempt).
 */
export async function takeDue(
	ctx: Ctx,
	limit: number = MAIL_BATCH,
): Promise<OutboxRow[]> {
	const now = ctx.now();
	return runTx(ctx, async (tx) => {
		const stale = and(
			eq(mailOutbox.status, "sending"),
			lte(mailOutbox.claimedAt, now - SENDING_STALE_MS),
		);
		await tx
			.update(mailOutbox)
			.set({
				status: "failed",
				claimedAt: null,
				lastError: "Envío interrumpido",
			})
			.where(and(stale, gte(mailOutbox.attempts, MAIL_MAX_ATTEMPTS)));
		await tx
			.update(mailOutbox)
			.set({ status: "pending", claimedAt: null })
			.where(stale);
		const due = await tx
			.select()
			.from(mailOutbox)
			.where(
				and(eq(mailOutbox.status, "pending"), lte(mailOutbox.sendAfter, now)),
			)
			.orderBy(asc(mailOutbox.sendAfter), asc(mailOutbox.id))
			.limit(limit);
		const taken: OutboxRow[] = [];
		for (const row of due) {
			const attempts = row.attempts + 1;
			await tx
				.update(mailOutbox)
				.set({ status: "sending", claimedAt: now, attempts })
				.where(eq(mailOutbox.id, row.id));
			taken.push(toOutboxRow(row, attempts));
		}
		return taken;
	});
}

/**
 * Records what became of a claimed row. A failure is retried after 1, 5 and
 * 30 minutes and the 4th one gives up; its error is kept without credentials.
 * A row that is not `sending` (finished meanwhile, or gone) is left alone.
 */
export async function markResult(
	ctx: Ctx,
	id: string,
	result: "sent" | "skipped" | { error: string },
): Promise<void> {
	const now = ctx.now();
	await runTx(ctx, async (tx) => {
		const [row] = await tx
			.select({ status: mailOutbox.status, attempts: mailOutbox.attempts })
			.from(mailOutbox)
			.where(eq(mailOutbox.id, id))
			.limit(1);
		if (row?.status !== "sending") return;
		const where = eq(mailOutbox.id, id);
		if (result === "sent") {
			await tx
				.update(mailOutbox)
				.set({ status: "sent", sentAt: now, claimedAt: null, lastError: null })
				.where(where);
			return;
		}
		if (result === "skipped") {
			await tx
				.update(mailOutbox)
				.set({ status: "skipped", claimedAt: null })
				.where(where);
			return;
		}
		const lastError = scrubMailError(result.error);
		const delay = MAIL_RETRY_DELAYS_MS[row.attempts - 1];
		await tx
			.update(mailOutbox)
			.set(
				delay === undefined
					? { status: "failed", claimedAt: null, lastError }
					: {
							status: "pending",
							sendAfter: now + delay,
							claimedAt: null,
							lastError,
						},
			)
			.where(where);
	});
}

/** Drops finished rows (`sent`, `skipped`, `failed`) older than 14 days; returns how many. */
export async function purgeOutbox(ctx: Ctx): Promise<number> {
	const before = ctx.now() - OUTBOX_KEEP_MS;
	return runTx(ctx, async (tx) => {
		const gone = await tx
			.delete(mailOutbox)
			.where(
				and(
					inArray(mailOutbox.status, ["sent", "skipped", "failed"]),
					lt(mailOutbox.createdAt, before),
				),
			)
			.returning({ id: mailOutbox.id });
		return gone.length;
	});
}
