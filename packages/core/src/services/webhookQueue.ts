import {
	and,
	asc,
	eq,
	inArray,
	isNull,
	lt,
	lte,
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

/** Pauses every webhook that is still running; returns how many. */
export async function pauseAllWebhooks(
	ctx: Ctx,
	reason: WebhookPauseReason,
): Promise<number> {
	return runTx(ctx, async (tx) => {
		const running = await tx
			.select({ id: agentWebhooks.userId })
			.from(agentWebhooks)
			.where(isNull(agentWebhooks.pausedReason));
		if (running.length === 0) return 0;
		await tx
			.update(agentWebhooks)
			.set({ pausedReason: reason })
			.where(
				inArray(
					agentWebhooks.userId,
					running.map((r) => r.id),
				),
			);
		return running.length;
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
