import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Ctx } from "../ctx";
import { mailOutbox, users } from "../db/schema";
import { runTx } from "../db/tx";
import { expectDefined, seedUser } from "../testing/fixtures";
import { createTestCtx, type TestCtx } from "../testing/harness";
import {
	enqueueDigest,
	enqueueNotice,
	MAIL_MAX_ATTEMPTS,
	markResult,
	NOTICE_DELAY_MS,
	OUTBOX_KEEP_MS,
	purgeOutbox,
	SENDING_STALE_MS,
	takeDue,
} from "./mailOutbox";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

const notice = (ctx: Ctx, userId: string, notificationId: string) =>
	runTx(ctx, (tx) => enqueueNotice(ctx, tx, userId, notificationId));
const digest = (ctx: Ctx, userId: string, day: string) =>
	runTx(ctx, (tx) => enqueueDigest(ctx, tx, userId, day));
const rows = (ctx: TestCtx) => ctx.db.select().from(mailOutbox);
const rowOf = async (ctx: TestCtx, id: string) =>
	expectDefined(
		(await ctx.db.select().from(mailOutbox).where(eq(mailOutbox.id, id)))[0],
	);

describe("mail_outbox migration", () => {
	it("is a named migration", async () => {
		const { migrations } = await import("../db/migrations.generated");
		expect(migrations.some((m) => m.tag.endsWith("_mail_outbox"))).toBe(true);
	});

	it("goes with the person it is for", async () => {
		const ctx = await createTestCtx();
		const ana = await seedUser(ctx);
		await notice(ctx, ana.id, "n1");
		await runTx(ctx, (tx) => tx.delete(users).where(eq(users.id, ana.id)));
		expect(await rows(ctx)).toHaveLength(0);
	});
});

describe("enqueueNotice", () => {
	it("queues nothing without a mailer or when the mailer has no configuration", async () => {
		for (const mailer of [
			null,
			{ send: async () => {}, ready: async () => false },
		]) {
			const ctx = await createTestCtx({ mailer });
			const ana = await seedUser(ctx);
			await notice(ctx, ana.id, "n1");
			await digest(ctx, ana.id, "2026-01-01");
			expect(await rows(ctx)).toHaveLength(0);
		}
	});

	it("two notices of the same person within the wait share one row, sent 2 minutes after the first", async () => {
		const ctx = await createTestCtx();
		const ana = await seedUser(ctx);
		await notice(ctx, ana.id, "n1");
		ctx.advance(MIN);
		await notice(ctx, ana.id, "n2");
		await notice(ctx, ana.id, "n2");
		const all = await rows(ctx);
		expect(all).toHaveLength(1);
		const row = expectDefined(all[0]);
		expect(row).toMatchObject({
			userId: ana.id,
			kind: "notice",
			status: "pending",
			attempts: 0,
			sendAfter: ctx.now() - MIN + NOTICE_DELAY_MS,
		});
		expect(JSON.parse(row.refs)).toEqual(["n1", "n2"]);
		expect(NOTICE_DELAY_MS).toBe(2 * MIN);
	});

	it("keeps one row per person", async () => {
		const ctx = await createTestCtx();
		const ana = await seedUser(ctx);
		const luis = await seedUser(ctx);
		await notice(ctx, ana.id, "n1");
		await notice(ctx, luis.id, "n2");
		expect(await rows(ctx)).toHaveLength(2);
	});

	it("waits what the context says when it says it", async () => {
		const ctx = await createTestCtx({ mailDelayMs: 500 });
		const ana = await seedUser(ctx);
		await notice(ctx, ana.id, "n1");
		expect(expectDefined((await rows(ctx))[0]).sendAfter).toBe(ctx.now() + 500);
	});

	it("never joins a row that is being sent: a new row takes the notice", async () => {
		const ctx = await createTestCtx();
		const ana = await seedUser(ctx);
		await notice(ctx, ana.id, "n1");
		ctx.advance(NOTICE_DELAY_MS);
		const [taken] = await takeDue(ctx);
		await notice(ctx, ana.id, "n2");
		const all = await rows(ctx);
		expect(all).toHaveLength(2);
		const fresh = expectDefined(all.find((r) => r.id !== taken?.id));
		expect(JSON.parse(fresh.refs)).toEqual(["n2"]);
		expect(fresh.status).toBe("pending");
	});
});

describe("enqueueDigest", () => {
	it("queues one digest per person and day, due now", async () => {
		const ctx = await createTestCtx();
		const ana = await seedUser(ctx);
		await digest(ctx, ana.id, "2026-01-01");
		await digest(ctx, ana.id, "2026-01-01");
		await notice(ctx, ana.id, "n1");
		const all = await rows(ctx);
		expect(all.filter((r) => r.kind === "digest")).toHaveLength(1);
		const [due] = await takeDue(ctx);
		expect(due).toMatchObject({
			kind: "digest",
			day: "2026-01-01",
			userId: ana.id,
		});
		await digest(ctx, ana.id, "2026-01-02");
		expect(await rows(ctx)).toHaveLength(3);
	});
});

describe("takeDue", () => {
	it("takes due pending rows only, claims them and counts the attempt", async () => {
		const ctx = await createTestCtx();
		const ana = await seedUser(ctx);
		const luis = await seedUser(ctx);
		await notice(ctx, ana.id, "n1");
		ctx.advance(MIN);
		await notice(ctx, luis.id, "n2");
		expect(await takeDue(ctx)).toEqual([]);
		ctx.advance(MIN);
		const due = await takeDue(ctx);
		expect(due).toEqual([
			{
				id: expect.any(String),
				userId: ana.id,
				kind: "notice",
				notificationIds: ["n1"],
				attempts: 1,
			},
		]);
		const claimed = await rowOf(ctx, expectDefined(due[0]).id);
		expect(claimed).toMatchObject({ status: "sending", claimedAt: ctx.now() });
		// In course: not taken again.
		expect(await takeDue(ctx)).toEqual([]);
		ctx.advance(MIN);
		expect((await takeDue(ctx)).map((r) => r.userId)).toEqual([luis.id]);
	});

	it("takes at most the limit, oldest first", async () => {
		const ctx = await createTestCtx({ mailDelayMs: 0 });
		const people = [];
		for (let i = 0; i < 25; i++) {
			const p = await seedUser(ctx);
			people.push(p.id);
			await notice(ctx, p.id, `n${i}`);
			ctx.advance(1);
		}
		const first = await takeDue(ctx);
		expect(first.map((r) => r.userId)).toEqual(people.slice(0, 20));
		expect((await takeDue(ctx, 3)).map((r) => r.userId)).toEqual(
			people.slice(20, 23),
		);
	});

	it("gives back a row left in course for 5 minutes (a crash mid-send)", async () => {
		const ctx = await createTestCtx({ mailDelayMs: 0 });
		const ana = await seedUser(ctx);
		await notice(ctx, ana.id, "n1");
		const [first] = await takeDue(ctx);
		ctx.advance(SENDING_STALE_MS - 1);
		expect(await takeDue(ctx)).toEqual([]);
		ctx.advance(1);
		const [again] = await takeDue(ctx);
		expect(again?.id).toBe(first?.id);
		expect(again?.attempts).toBe(2);
	});

	it("after a restart, rows already sent are never taken again", async () => {
		const ctx = await createTestCtx({ mailDelayMs: 0 });
		const ana = await seedUser(ctx);
		const luis = await seedUser(ctx);
		await notice(ctx, ana.id, "n1");
		const [sent] = await takeDue(ctx);
		await markResult(ctx, expectDefined(sent).id, "sent");
		await notice(ctx, luis.id, "n2");
		// What a fresh process sees: everything still in the table.
		ctx.advance(DAY);
		expect((await takeDue(ctx)).map((r) => r.userId)).toEqual([luis.id]);
		expect(await takeDue(ctx)).toEqual([]);
	});
});

describe("markResult", () => {
	it("sent and skipped finish the row", async () => {
		const ctx = await createTestCtx({ mailDelayMs: 0 });
		const ana = await seedUser(ctx);
		const luis = await seedUser(ctx);
		await notice(ctx, ana.id, "n1");
		await notice(ctx, luis.id, "n2");
		const [a, l] = await takeDue(ctx);
		ctx.advance(10);
		await markResult(ctx, expectDefined(a).id, "sent");
		await markResult(ctx, expectDefined(l).id, "skipped");
		expect(await rowOf(ctx, expectDefined(a).id)).toMatchObject({
			status: "sent",
			sentAt: ctx.now(),
			claimedAt: null,
		});
		expect(await rowOf(ctx, expectDefined(l).id)).toMatchObject({
			status: "skipped",
			sentAt: null,
		});
	});

	it("retries after 1, 5 and 30 minutes and gives up on the 4th failure, without the password", async () => {
		const ctx = await createTestCtx({ mailDelayMs: 0 });
		const ana = await seedUser(ctx);
		await notice(ctx, ana.id, "n1");
		const error =
			"connect ECONNREFUSED for smtp://u:s3cr3t@h:587 (login u:s3cr3t@h)";
		const waits = [MIN, 5 * MIN, 30 * MIN];
		for (const wait of waits) {
			const [row] = await takeDue(ctx);
			const id = expectDefined(row).id;
			await markResult(ctx, id, { error });
			const after = await rowOf(ctx, id);
			expect(after).toMatchObject({
				status: "pending",
				sendAfter: ctx.now() + wait,
				claimedAt: null,
			});
			expect(after.lastError).not.toContain("s3cr3t");
			expect(after.lastError).toContain("ECONNREFUSED");
			ctx.advance(wait - 1);
			expect(await takeDue(ctx)).toEqual([]);
			ctx.advance(1);
		}
		const [last] = await takeDue(ctx);
		expect(last?.attempts).toBe(MAIL_MAX_ATTEMPTS);
		await markResult(ctx, expectDefined(last).id, { error });
		const failed = await rowOf(ctx, expectDefined(last).id);
		expect(failed.status).toBe("failed");
		expect(failed.lastError).not.toContain("s3cr3t");
		ctx.advance(DAY);
		expect(await takeDue(ctx)).toEqual([]);
	});

	it("keeps the error short and on one line", async () => {
		const ctx = await createTestCtx({ mailDelayMs: 0 });
		const ana = await seedUser(ctx);
		await notice(ctx, ana.id, "n1");
		const [row] = await takeDue(ctx);
		await markResult(ctx, expectDefined(row).id, {
			error: `line one\nline two ${"x".repeat(500)}`,
		});
		const after = await rowOf(ctx, expectDefined(row).id);
		expect(after.lastError).not.toContain("\n");
		expect(after.lastError?.length).toBeLessThanOrEqual(200);
	});

	it("ignores a row that is not in course (already finished, or gone)", async () => {
		const ctx = await createTestCtx({ mailDelayMs: 0 });
		const ana = await seedUser(ctx);
		await notice(ctx, ana.id, "n1");
		const [row] = await takeDue(ctx);
		const id = expectDefined(row).id;
		await markResult(ctx, id, "sent");
		await markResult(ctx, id, { error: "late" });
		expect(await rowOf(ctx, id)).toMatchObject({
			status: "sent",
			lastError: null,
		});
		await expect(markResult(ctx, "nope", "sent")).resolves.toBeUndefined();
	});
});

describe("purgeOutbox", () => {
	it("drops finished rows older than 14 days and keeps the rest", async () => {
		const ctx = await createTestCtx({ mailDelayMs: 0 });
		const ids: Record<string, string> = {};
		for (const result of ["sent", "skipped", "failed"] as const) {
			const p = await seedUser(ctx);
			await notice(ctx, p.id, "n");
			const [row] = await takeDue(ctx);
			const id = expectDefined(row).id;
			ids[result] = id;
			if (result === "failed") {
				for (let i = 1; i < MAIL_MAX_ATTEMPTS; i++) {
					await markResult(ctx, id, { error: "x" });
					ctx.advance(DAY);
					await takeDue(ctx);
				}
				await markResult(ctx, id, { error: "x" });
			} else await markResult(ctx, id, result);
		}
		const waiting = await seedUser(ctx);
		await notice(ctx, waiting.id, "n");
		ctx.advance(OUTBOX_KEEP_MS);
		const recent = await seedUser(ctx);
		await notice(ctx, recent.id, "n");
		// The old waiting row is taken too: in course is not finished either.
		const due = await takeDue(ctx);
		const r = expectDefined(due.find((x) => x.userId === recent.id));
		await markResult(ctx, r.id, "sent");
		expect(OUTBOX_KEEP_MS).toBe(14 * DAY);
		expect(await purgeOutbox(ctx)).toBe(3);
		const left = await rows(ctx);
		expect(left.map((x) => x.userId).sort()).toEqual(
			[waiting.id, recent.id].sort(),
		);
	});
});
