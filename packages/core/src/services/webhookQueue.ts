import { WEBHOOK_HISTORY } from "@cactusdeck/pulso-shared";
import {
	and,
	asc,
	desc,
	eq,
	inArray,
	isNull,
	lt,
	lte,
	min,
	ne,
	notInArray,
	or,
} from "drizzle-orm";
import type { Ctx } from "../ctx";
import {
	agentWebhooks,
	memberships,
	projects,
	tasks,
	users,
	webhookDeliveries,
	webhookEventDeliveries,
	webhooks,
} from "../db/schema";
import { runTx } from "../db/tx";

/**
 * The persistent side of the webhook delivery loop (the server sends and
 * signs; this decides what is due and what each result means). No actor:
 * these are system steps, and nothing here ever returns content.
 */

/** Waits before the 2nd, 3rd, 4th and 5th attempt: 1 min, 5 min, 30 min, 2 h. */
export const WEBHOOK_RETRY_DELAYS_MS = [
	60_000,
	5 * 60_000,
	30 * 60_000,
	2 * 3_600_000,
] as const;
/** Failures in a row (across deliveries) after which a webhook is paused. */
export const WEBHOOK_PAUSE_AFTER = 10;
export const WEBHOOK_BATCH = 20;
/**
 * A wake-up still pending this long after it was due waited behind a pause
 * or a disabled agent (the longest retry is 2 h): it is failed, never sent,
 * so resuming does not unleash a backlog of runs on tasks long since moved.
 */
export const WEBHOOK_PENDING_MAX_AGE_MS = 24 * 3_600_000;

export type WebhookPauseReason = "failures" | "secret";

export interface DueDelivery {
	id: string;
	userId: string;
	taskId: string;
	/** JSON body to post: references only. */
	body: string;
	/** Attempts already made. */
	attempt: number;
	url: string;
	allowPrivate: boolean;
	secretEnc: string;
}

export type DeliveryResult =
	| { ok: true; status: number }
	/** `status: null`: nothing answered (refused address, timeout, network). */
	| { ok: false; status: number | null };

export interface DeliveryOutcome {
	state: "done" | "pending" | "failed";
	/** When the next attempt is due (`pending` only). */
	nextAt: number | null;
	/** This result paused the webhook. */
	paused: boolean;
}

/**
 * Pending deliveries that are due, oldest first. Rows whose webhook was
 * removed can never be sent, rows of an agent no longer in the task's
 * workspace must not be (it can no longer read the task), and rows due more
 * than `WEBHOOK_PENDING_MAX_AGE_MS` ago are stale: all are marked `failed`
 * here (without counting as a failure of the webhook). A paused webhook or a
 * disabled agent keeps its recent rows pending, untouched.
 */
export async function listDueDeliveries(
	ctx: Ctx,
	now: number,
	limit: number = WEBHOOK_BATCH,
): Promise<DueDelivery[]> {
	const withHook = ctx.db
		.select({ id: agentWebhooks.userId })
		.from(agentWebhooks);
	// Pending rows whose agent is still a member of the workspace the task
	// lives in (only pending ones: finished rows pile up and are never asked about).
	const ofMembers = ctx.db
		.select({ id: webhookDeliveries.id })
		.from(webhookDeliveries)
		.innerJoin(tasks, eq(tasks.id, webhookDeliveries.taskId))
		.innerJoin(projects, eq(projects.id, tasks.projectId))
		.innerJoin(
			memberships,
			and(
				eq(memberships.workspaceId, projects.workspaceId),
				eq(memberships.userId, webhookDeliveries.userId),
			),
		)
		.where(eq(webhookDeliveries.state, "pending"));
	await runTx(ctx, async (tx) => {
		await tx
			.update(webhookDeliveries)
			.set({ state: "failed" })
			.where(
				and(
					eq(webhookDeliveries.state, "pending"),
					or(
						notInArray(webhookDeliveries.userId, withHook),
						notInArray(webhookDeliveries.id, ofMembers),
						lt(webhookDeliveries.nextAt, now - WEBHOOK_PENDING_MAX_AGE_MS),
					),
				),
			);
	});
	return ctx.db
		.select({
			id: webhookDeliveries.id,
			userId: webhookDeliveries.userId,
			taskId: webhookDeliveries.taskId,
			body: webhookDeliveries.body,
			attempt: webhookDeliveries.attempt,
			url: agentWebhooks.url,
			allowPrivate: agentWebhooks.allowPrivate,
			secretEnc: agentWebhooks.secretEnc,
		})
		.from(webhookDeliveries)
		.innerJoin(
			agentWebhooks,
			eq(agentWebhooks.userId, webhookDeliveries.userId),
		)
		.innerJoin(users, eq(users.id, webhookDeliveries.userId))
		.where(
			and(
				eq(webhookDeliveries.state, "pending"),
				inArray(webhookDeliveries.id, ofMembers),
				lte(webhookDeliveries.nextAt, now),
				isNull(agentWebhooks.pausedReason),
				isNull(users.disabledAt),
			),
		)
		.orderBy(asc(webhookDeliveries.nextAt), asc(webhookDeliveries.id))
		.limit(limit);
}

/**
 * Applies one attempt's result: finishes the row, schedules the retry or
 * gives up, and keeps the webhook's counters (`failures` in a row, last
 * status and instant, pause at 10). `null` when the row is gone (undone
 * meanwhile) or was already finished.
 */
export async function recordDeliveryResult(
	ctx: Ctx,
	deliveryId: string,
	now: number,
	result: DeliveryResult,
): Promise<DeliveryOutcome | null> {
	return runTx(ctx, async (tx) => {
		const [row] = await tx
			.select()
			.from(webhookDeliveries)
			.where(eq(webhookDeliveries.id, deliveryId))
			.limit(1);
		if (row?.state !== "pending") return null;
		const attempt = row.attempt + 1;
		const [hook] = await tx
			.select()
			.from(agentWebhooks)
			.where(eq(agentWebhooks.userId, row.userId))
			.limit(1);
		const status = result.status ?? 0;
		if (result.ok) {
			await tx
				.update(webhookDeliveries)
				.set({ state: "done", attempt })
				.where(eq(webhookDeliveries.id, row.id));
			if (hook)
				await tx
					.update(agentWebhooks)
					.set({ failures: 0, lastStatus: status, lastAt: now })
					.where(eq(agentWebhooks.userId, row.userId));
			return { state: "done", nextAt: null, paused: false };
		}
		const delay = WEBHOOK_RETRY_DELAYS_MS[attempt - 1];
		const state = delay === undefined ? "failed" : "pending";
		const nextAt = delay === undefined ? null : now + delay;
		await tx
			.update(webhookDeliveries)
			.set(nextAt === null ? { state, attempt } : { state, attempt, nextAt })
			.where(eq(webhookDeliveries.id, row.id));
		let paused = false;
		if (hook) {
			const failures = hook.failures + 1;
			paused = failures >= WEBHOOK_PAUSE_AFTER && hook.pausedReason === null;
			await tx
				.update(agentWebhooks)
				.set({
					failures,
					lastStatus: status,
					lastAt: now,
					...(paused ? { pausedReason: "failures" as const } : {}),
				})
				.where(eq(agentWebhooks.userId, row.userId));
		}
		return { state, nextAt, paused };
	});
}

/**
 * Stops deliveries to one agent's webhook; an earlier reason is kept. Resolves
 * `true` only when this call paused it (so the caller logs it once).
 */
export async function pauseWebhook(
	ctx: Ctx,
	userId: string,
	reason: WebhookPauseReason,
): Promise<boolean> {
	return runTx(ctx, async (tx) => {
		const changed = await tx
			.update(agentWebhooks)
			.set({ pausedReason: reason })
			.where(
				and(
					eq(agentWebhooks.userId, userId),
					isNull(agentWebhooks.pausedReason),
				),
			)
			.returning({ id: agentWebhooks.userId });
		return changed.length > 0;
	});
}

/** Pauses every webhook (agents' and workspaces') that is still running; returns how many. */
export async function pauseAllWebhooks(
	ctx: Ctx,
	reason: WebhookPauseReason,
): Promise<number> {
	return runTx(ctx, async (tx) => {
		const running = await tx
			.select({ id: agentWebhooks.userId })
			.from(agentWebhooks)
			.where(isNull(agentWebhooks.pausedReason));
		if (running.length > 0)
			await tx
				.update(agentWebhooks)
				.set({ pausedReason: reason })
				.where(
					inArray(
						agentWebhooks.userId,
						running.map((r) => r.id),
					),
				);
		const hooks = await tx
			.update(webhooks)
			.set({ pausedReason: reason })
			.where(isNull(webhooks.pausedReason))
			.returning({ id: webhooks.id });
		return running.length + hooks.length;
	});
}

/** Drops finished (`done` or `failed`) deliveries whose last attempt is older than `ageMs`. */
export async function purgeDeliveries(
	ctx: Ctx,
	now: number,
	ageMs: number,
): Promise<number> {
	return runTx(ctx, async (tx) => {
		const old = await tx
			.select({ id: webhookDeliveries.id })
			.from(webhookDeliveries)
			.where(
				and(
					ne(webhookDeliveries.state, "pending"),
					lte(webhookDeliveries.nextAt, now - ageMs),
				),
			);
		if (old.length === 0) return 0;
		await tx.delete(webhookDeliveries).where(
			inArray(
				webhookDeliveries.id,
				old.map((r) => r.id),
			),
		);
		return old.length;
	});
}

// ---------------------------------------------------------------------------
// Workspace webhooks (`webhooks` + `webhook_event_deliveries`). Same retries,
// pause after 10 failures and 24 h rule as the agents' queue above; the body
// is not stored but built at send time (`buildWebhookBody`).

type EventDeliveryRow = typeof webhookEventDeliveries.$inferSelect;

export interface DueEventDelivery {
	delivery: EventDeliveryRow;
	url: string;
	allowPrivate: boolean;
	secretEnc: string;
}

export type EventDeliveryResult = DeliveryResult | { skipped: true };

export interface EventDeliveryOutcome {
	state: "done" | "pending" | "failed" | "skipped";
	nextAt: number | null;
	/** This result paused the webhook. */
	paused: boolean;
}

const dueColumns = {
	delivery: webhookEventDeliveries,
	url: webhooks.url,
	allowPrivate: webhooks.allowPrivate,
	secretEnc: webhooks.secretEnc,
};

/**
 * Pending workspace deliveries that are due, oldest first, of webhooks that
 * send (on and not paused). A row still pending a day after it was due waited
 * behind a pause: it is failed here, never sent.
 */
export async function listDueEventDeliveries(
	ctx: Ctx,
	now: number,
	limit: number = WEBHOOK_BATCH,
): Promise<DueEventDelivery[]> {
	await failStaleEventDeliveries(ctx, now);
	return ctx.db
		.select(dueColumns)
		.from(webhookEventDeliveries)
		.innerJoin(webhooks, eq(webhooks.id, webhookEventDeliveries.webhookId))
		.where(dueEvent(now))
		.orderBy(asc(webhookEventDeliveries.nextAt), asc(webhookEventDeliveries.id))
		.limit(limit);
}

/** Pending, due, and of a webhook that sends (on and not paused). */
function dueEvent(now: number) {
	return and(
		eq(webhookEventDeliveries.state, "pending"),
		lte(webhookEventDeliveries.nextAt, now),
		eq(webhooks.active, true),
		isNull(webhooks.pausedReason),
	);
}

async function failStaleEventDeliveries(ctx: Ctx, now: number) {
	await runTx(ctx, async (tx) => {
		await tx
			.update(webhookEventDeliveries)
			.set({ state: "failed" })
			.where(
				and(
					eq(webhookEventDeliveries.state, "pending"),
					lt(webhookEventDeliveries.nextAt, now - WEBHOOK_PENDING_MAX_AGE_MS),
				),
			);
	});
}

/**
 * The webhooks (on and not paused) that have due deliveries, the one waiting
 * longest first: the sending loop drains them side by side, one lane each.
 * Gives up rows stale for a day first, like `listDueEventDeliveries`.
 */
export async function listDueEventWebhooks(
	ctx: Ctx,
	now: number,
): Promise<string[]> {
	await failStaleEventDeliveries(ctx, now);
	const oldest = min(webhookEventDeliveries.nextAt);
	const rows = await ctx.db
		.select({ id: webhookEventDeliveries.webhookId, oldest })
		.from(webhookEventDeliveries)
		.innerJoin(webhooks, eq(webhooks.id, webhookEventDeliveries.webhookId))
		.where(dueEvent(now))
		.groupBy(webhookEventDeliveries.webhookId)
		.orderBy(asc(oldest), asc(webhookEventDeliveries.webhookId));
	return rows.map((r) => r.id);
}

/** Due deliveries of one webhook that sends, oldest first (a read: nothing is given up here). */
export async function listDueEventDeliveriesOf(
	ctx: Ctx,
	webhookId: string,
	now: number,
	limit: number = WEBHOOK_BATCH,
): Promise<DueEventDelivery[]> {
	return ctx.db
		.select(dueColumns)
		.from(webhookEventDeliveries)
		.innerJoin(webhooks, eq(webhooks.id, webhookEventDeliveries.webhookId))
		.where(and(eq(webhookEventDeliveries.webhookId, webhookId), dueEvent(now)))
		.orderBy(asc(webhookEventDeliveries.nextAt), asc(webhookEventDeliveries.id))
		.limit(limit);
}

/** One pending delivery with its webhook's address, paused or not ("Probar", "Reenviar"); `null` when gone or finished. */
export async function loadPendingEventDelivery(
	ctx: Ctx,
	deliveryId: string,
): Promise<DueEventDelivery | null> {
	const [row] = await ctx.db
		.select(dueColumns)
		.from(webhookEventDeliveries)
		.innerJoin(webhooks, eq(webhooks.id, webhookEventDeliveries.webhookId))
		.where(
			and(
				eq(webhookEventDeliveries.id, deliveryId),
				eq(webhookEventDeliveries.state, "pending"),
			),
		)
		.limit(1);
	return row ?? null;
}

/**
 * Applies one attempt's result to a workspace delivery and its webhook's
 * counters. `skipped` (the body could not be built for the webhook's creator)
 * is final and does not count against the webhook. `final`: no retry (a
 * manual "Probar" or "Reenviar"). `null` when the row is gone or finished.
 */
export async function recordEventDeliveryResult(
	ctx: Ctx,
	deliveryId: string,
	now: number,
	result: EventDeliveryResult,
	opts: { durationMs: number | null; final?: boolean },
): Promise<EventDeliveryOutcome | null> {
	return runTx(ctx, async (tx) => {
		const [row] = await tx
			.select()
			.from(webhookEventDeliveries)
			.where(eq(webhookEventDeliveries.id, deliveryId))
			.limit(1);
		if (row?.state !== "pending") return null;
		if ("skipped" in result) {
			await tx
				.update(webhookEventDeliveries)
				.set({ state: "skipped", lastAt: now })
				.where(eq(webhookEventDeliveries.id, row.id));
			return { state: "skipped", nextAt: null, paused: false };
		}
		const attempt = row.attempt + 1;
		const [hook] = await tx
			.select()
			.from(webhooks)
			.where(eq(webhooks.id, row.webhookId))
			.limit(1);
		const done = {
			attempt,
			status: result.status,
			durationMs: opts.durationMs,
			lastAt: now,
		};
		if (result.ok) {
			await tx
				.update(webhookEventDeliveries)
				.set({ ...done, state: "done" })
				.where(eq(webhookEventDeliveries.id, row.id));
			if (hook)
				await tx
					.update(webhooks)
					.set({ failures: 0, lastStatus: result.status, lastAt: now })
					.where(eq(webhooks.id, hook.id));
			return { state: "done", nextAt: null, paused: false };
		}
		const delay = opts.final ? undefined : WEBHOOK_RETRY_DELAYS_MS[attempt - 1];
		const state = delay === undefined ? "failed" : "pending";
		const nextAt = delay === undefined ? null : now + delay;
		await tx
			.update(webhookEventDeliveries)
			.set(nextAt === null ? { ...done, state } : { ...done, state, nextAt })
			.where(eq(webhookEventDeliveries.id, row.id));
		let paused = false;
		if (hook) {
			const failures = hook.failures + 1;
			paused = failures >= WEBHOOK_PAUSE_AFTER && hook.pausedReason === null;
			await tx
				.update(webhooks)
				.set({
					failures,
					lastStatus: result.status ?? 0,
					lastAt: now,
					...(paused ? { pausedReason: "failures" as const } : {}),
				})
				.where(eq(webhooks.id, hook.id));
		}
		return { state, nextAt, paused };
	});
}

/** Stops one workspace webhook; an earlier reason is kept. `true` only when this call paused it. */
export async function pauseWorkspaceWebhook(
	ctx: Ctx,
	webhookId: string,
	reason: WebhookPauseReason,
): Promise<boolean> {
	return runTx(ctx, async (tx) => {
		const changed = await tx
			.update(webhooks)
			.set({ pausedReason: reason })
			.where(and(eq(webhooks.id, webhookId), isNull(webhooks.pausedReason)))
			.returning({ id: webhooks.id });
		return changed.length > 0;
	});
}

const PURGE_CHUNK = 500;

/**
 * Drops finished workspace deliveries whose last attempt (or creation) is
 * older than `ageMs`, and beyond the newest `WEBHOOK_HISTORY` finished ones of
 * each webhook. Pending rows are never dropped here.
 */
export async function purgeEventDeliveries(
	ctx: Ctx,
	now: number,
	ageMs: number,
): Promise<number> {
	return runTx(ctx, async (tx) => {
		const cutoff = now - ageMs;
		const finished = ne(webhookEventDeliveries.state, "pending");
		const old = await tx
			.select({ id: webhookEventDeliveries.id })
			.from(webhookEventDeliveries)
			.where(
				and(
					finished,
					or(
						lte(webhookEventDeliveries.lastAt, cutoff),
						and(
							isNull(webhookEventDeliveries.lastAt),
							lte(webhookEventDeliveries.createdAt, cutoff),
						),
					),
				),
			);
		const gone = new Set(old.map((r) => r.id));
		const hooks = await tx
			.selectDistinct({ id: webhookEventDeliveries.webhookId })
			.from(webhookEventDeliveries)
			.where(finished);
		for (const hook of hooks) {
			const rows = await tx
				.select({ id: webhookEventDeliveries.id })
				.from(webhookEventDeliveries)
				.where(and(eq(webhookEventDeliveries.webhookId, hook.id), finished))
				.orderBy(
					desc(webhookEventDeliveries.createdAt),
					desc(webhookEventDeliveries.id),
				);
			for (const r of rows.slice(WEBHOOK_HISTORY)) gone.add(r.id);
		}
		const ids = [...gone];
		for (let i = 0; i < ids.length; i += PURGE_CHUNK)
			await tx
				.delete(webhookEventDeliveries)
				.where(
					inArray(webhookEventDeliveries.id, ids.slice(i, i + PURGE_CHUNK)),
				);
		return ids.length;
	});
}
