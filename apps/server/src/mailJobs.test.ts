import {
	type Actor,
	type Ctx,
	createProject,
	createTask,
	enqueueNotice,
	type MailMessage,
	mailOutbox,
	markNotifications,
	NOTICE_DELAY_MS,
	type OutboxRow,
	runTx,
	updateProfile,
	users,
} from "@cactusdeck/pulso-core";
import { createTestCtx, type TestCtx } from "@cactusdeck/pulso-core/testing";
import { UNREADABLE } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	MAIL_CONCURRENCY,
	MAIL_EVERY_MS,
	renderOutbox,
	startMailJobs,
} from "./mailJobs";
import { makeTestApp, SETUP_BODY } from "./testing/client";

afterEach(() => {
	vi.useRealTimers();
});

const quiet = () => ({ error: vi.fn() });

async function person(ctx: Ctx, email: string): Promise<string> {
	const id = ctx.newId();
	await runTx(ctx, (tx) =>
		tx.insert(users).values({
			id,
			kind: "person",
			email,
			name: email,
			passwordHash: null,
			avatarUrl: null,
			locale: "es",
			theme: "system",
			isInstanceAdmin: false,
			createdAt: ctx.now(),
			disabledAt: null,
			emailVerifiedAt: ctx.now(),
			avatarColor: null,
		}),
	);
	return id;
}

const queue = (ctx: Ctx, userId: string, notificationId: string) =>
	runTx(ctx, (tx) => enqueueNotice(ctx, tx, userId, notificationId));

const statusOf = async (ctx: TestCtx) =>
	(await ctx.db.select().from(mailOutbox)).map((r) => r.status);

const message = (row: OutboxRow): MailMessage => ({
	to: "ana@x.co",
	subject: `Aviso ${row.id}`,
	text: "t",
	html: "<p>t</p>",
	headers: { "List-Unsubscribe": "<https://pulso.test/u>" },
});

describe("startMailJobs", () => {
	it("sends what is due with the rendered message and marks it sent", async () => {
		const ctx = await createTestCtx({ mailDelayMs: 0 });
		const ana = await person(ctx, "ana@x.co");
		await queue(ctx, ana, "n1");
		const render = vi.fn(async (row: OutboxRow) => message(row));
		const jobs = startMailJobs({ ctx, render, ...quiet() });
		expect(await jobs.runNow()).toBe(true);
		expect(render).toHaveBeenCalledWith(
			expect.objectContaining({ userId: ana, notificationIds: ["n1"] }),
		);
		expect(ctx.sent).toHaveLength(1);
		expect(ctx.sent[0]?.headers).toEqual({
			"List-Unsubscribe": "<https://pulso.test/u>",
		});
		expect(await statusOf(ctx)).toEqual(["sent"]);
		await jobs.stop();
	});

	it("never has more than 2 sends in flight, and still sends the whole batch", async () => {
		let inFlight = 0;
		let most = 0;
		const sent: MailMessage[] = [];
		const ctx = await createTestCtx({
			mailDelayMs: 0,
			mailer: {
				send: async (m) => {
					inFlight++;
					most = Math.max(most, inFlight);
					// Slow enough that every send would overlap if they all started at once.
					await new Promise((r) => setTimeout(r, 15));
					sent.push(m);
					inFlight--;
				},
				ready: async () => true,
			},
		});
		for (let i = 0; i < 7; i++)
			await queue(ctx, await person(ctx, `p${i}@x.co`), `n${i}`);
		const jobs = startMailJobs({
			ctx,
			render: async (row) => message(row),
			...quiet(),
		});
		await jobs.runNow();
		expect(most).toBe(2);
		expect(MAIL_CONCURRENCY).toBe(2);
		expect(sent).toHaveLength(7);
		expect(await statusOf(ctx)).toEqual(Array(7).fill("sent"));
		await jobs.stop();
	});

	it("a render that has nothing to say skips the row and sends nothing", async () => {
		const ctx = await createTestCtx({ mailDelayMs: 0 });
		await queue(ctx, await person(ctx, "a@x.co"), "n1");
		const jobs = startMailJobs({ ctx, render: async () => null, ...quiet() });
		await jobs.runNow();
		expect(ctx.sent).toHaveLength(0);
		expect(await statusOf(ctx)).toEqual(["skipped"]);
		await jobs.stop();
	});

	it("skips without rendering when the mail is no longer configured", async () => {
		let ready = true;
		const sent: MailMessage[] = [];
		const ctx = await createTestCtx({
			mailDelayMs: 0,
			mailer: {
				send: async (m) => {
					sent.push(m);
				},
				ready: async () => ready,
			},
		});
		await queue(ctx, await person(ctx, "a@x.co"), "n1");
		ready = false;
		const render = vi.fn(async (row: OutboxRow) => message(row));
		const jobs = startMailJobs({ ctx, render, ...quiet() });
		await jobs.runNow();
		expect(render).not.toHaveBeenCalled();
		expect(sent).toHaveLength(0);
		expect(await statusOf(ctx)).toEqual(["skipped"]);
		await jobs.stop();
	});

	it("a failed send is retried later and its error keeps no password", async () => {
		const ctx = await createTestCtx({
			mailDelayMs: 0,
			mailer: {
				send: async () => {
					throw new Error("Invalid login for smtp://pulso:s3cr3t@mail.x:587");
				},
				ready: async () => true,
			},
		});
		await queue(ctx, await person(ctx, "a@x.co"), "n1");
		const errors = vi.fn();
		const jobs = startMailJobs({
			ctx,
			render: async (row) => message(row),
			error: errors,
		});
		await jobs.runNow();
		const [row] = await ctx.db.select().from(mailOutbox);
		expect(row).toMatchObject({ status: "pending", attempts: 1 });
		expect(row?.lastError).toContain("Invalid login");
		expect(row?.lastError).not.toContain("s3cr3t");
		for (const call of errors.mock.calls)
			expect(String(call[0])).not.toContain("s3cr3t");
		await jobs.stop();
	});

	it("a render that throws counts as a failed attempt", async () => {
		const ctx = await createTestCtx({ mailDelayMs: 0 });
		await queue(ctx, await person(ctx, "a@x.co"), "n1");
		const jobs = startMailJobs({
			ctx,
			render: async () => {
				throw new Error("boom");
			},
			...quiet(),
		});
		await jobs.runNow();
		const [row] = await ctx.db.select().from(mailOutbox);
		expect(row).toMatchObject({ status: "pending", lastError: "boom" });
		await jobs.stop();
	});

	it("a render that throws what cannot be read counts as a failed attempt too", async () => {
		const ctx = await createTestCtx({ mailDelayMs: 0 });
		await queue(ctx, await person(ctx, "a@x.co"), "n1");
		const jobs = startMailJobs({
			ctx,
			render: async () => {
				throw Object.create(null);
			},
			...quiet(),
		});
		await jobs.runNow();
		const [row] = await ctx.db.select().from(mailOutbox);
		expect(row).toMatchObject({ status: "pending", lastError: UNREADABLE });
		await jobs.stop();
	});

	it("stop() waits for the batch in progress", async () => {
		const ctx = await createTestCtx({ mailDelayMs: 0 });
		await queue(ctx, await person(ctx, "a@x.co"), "n1");
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		let started: () => void = () => {};
		const rendering = new Promise<void>((r) => {
			started = r;
		});
		const jobs = startMailJobs({
			ctx,
			render: async (row) => {
				started();
				await gate;
				return message(row);
			},
			...quiet(),
		});
		const pass = jobs.runNow();
		await rendering;
		let stopped = false;
		const stopping = jobs.stop().then(() => {
			stopped = true;
		});
		await new Promise((r) => setTimeout(r, 20));
		expect(stopped).toBe(false);
		release();
		await stopping;
		await pass;
		expect(await statusOf(ctx)).toEqual(["sent"]);
		// Stopped: nothing runs any more.
		await queue(ctx, await person(ctx, "b@x.co"), "n2");
		expect(await jobs.runNow()).toBe(false);
		jobs.kick();
		expect(ctx.sent).toHaveLength(1);
	});

	it("passes every 30 seconds on unref'd timers", async () => {
		vi.useFakeTimers();
		const ctx = await createTestCtx({ mailDelayMs: 0 });
		await queue(ctx, await person(ctx, "a@x.co"), "n1");
		const render = vi.fn(async (row: OutboxRow) => message(row));
		const interval = vi.spyOn(globalThis, "setInterval");
		const jobs = startMailJobs({ ctx, render, ...quiet() });
		const timers = interval.mock.results.map(
			(r) => r.value as { hasRef?: () => boolean },
		);
		expect(timers).toHaveLength(1);
		expect(timers[0]?.hasRef?.()).toBe(false);
		expect(MAIL_EVERY_MS).toBe(30_000);
		await vi.advanceTimersByTimeAsync(MAIL_EVERY_MS - 1);
		expect(render).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await vi.waitFor(() => expect(ctx.sent).toHaveLength(1));
		await jobs.stop();
	});

	it("kick() runs a pass now, and once more when it finds one running", async () => {
		const ctx = await createTestCtx({ mailDelayMs: 0 });
		await queue(ctx, await person(ctx, "a@x.co"), "n1");
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		let calls = 0;
		const jobs = startMailJobs({
			ctx,
			render: async (row) => {
				calls++;
				if (calls === 1) await gate;
				return message(row);
			},
			...quiet(),
		});
		jobs.kick();
		await vi.waitFor(() => expect(calls).toBe(1));
		// Queued while the first pass is busy: the kick is remembered.
		await queue(ctx, await person(ctx, "b@x.co"), "n2");
		jobs.kick();
		jobs.kick();
		release();
		await vi.waitFor(() => expect(ctx.sent).toHaveLength(2));
		expect(calls).toBe(2);
		await jobs.stop();
	});

	it("a restart with pending rows does not send again what was sent", async () => {
		const ctx = await createTestCtx({ mailDelayMs: 0 });
		const ana = await person(ctx, "a@x.co");
		await queue(ctx, ana, "n1");
		const first = startMailJobs({
			ctx,
			render: async (r) => message(r),
			...quiet(),
		});
		await first.runNow();
		await first.stop();
		await queue(ctx, await person(ctx, "b@x.co"), "n2");
		const second = startMailJobs({
			ctx,
			render: async (r) => message(r),
			...quiet(),
		});
		await second.runNow();
		await second.stop();
		expect(ctx.sent).toHaveLength(2);
		expect(new Set(ctx.sent.map((m) => m.subject)).size).toBe(2);
		const rows = await ctx.db
			.select()
			.from(mailOutbox)
			.where(eq(mailOutbox.status, "sent"));
		expect(rows).toHaveLength(2);
	});
});

describe("renderOutbox (what main.ts sends with)", () => {
	const web = (userId: string): Actor => ({ kind: "user", userId, via: "web" });

	/** Ana assigns Bob (verified by his emailed invitation) a task. */
	async function assigned() {
		const t = await makeTestApp();
		const setup = await t.client().post<{
			user: { id: string };
			workspace: { id: string };
		}>("/setup", SETUP_BODY);
		const ana = setup.body.user.id;
		const bob = await t.addMember({
			workspace: setup.body.workspace.id,
			inviterId: ana,
			email: "bob@example.com",
			name: "Bob",
		});
		const project = await createProject(
			t.ctx,
			web(ana),
			setup.body.workspace.id,
			{ name: "Web", key: "WEB" },
		);
		t.ctx.sent.length = 0;
		await createTask(t.ctx, web(ana), {
			projectId: project.id,
			title: "Arreglar el login",
			assigneeIds: [bob.user.id],
		});
		return { t, ana, bob, ws: setup.body.workspace.id };
	}

	it("a queued notice goes out with its unsubscribe headers and is marked sent", async () => {
		const { t } = await assigned();
		t.ctx.advance(NOTICE_DELAY_MS);
		const jobs = startMailJobs({
			ctx: t.ctx,
			render: renderOutbox(t.ctx),
			...quiet(),
		});
		await jobs.runNow();
		await jobs.stop();
		expect(t.ctx.sent).toHaveLength(1);
		const mail = t.ctx.sent[0];
		expect(mail?.to).toBe("bob@example.com");
		expect(mail?.subject).toContain("WEB-1");
		expect(mail?.headers?.["List-Unsubscribe"]).toMatch(
			/^<https?:\/\/[^>]+\/api\/v1\/unsubscribe\/[\w-]+>$/,
		);
		expect(mail?.headers?.["List-Unsubscribe-Post"]).toBe(
			"List-Unsubscribe=One-Click",
		);
		expect(await statusOf(t.ctx)).toEqual(["sent"]);
	});

	it("a notice read before the wait ends: nothing sent, the row is skipped", async () => {
		const { t, bob, ws } = await assigned();
		await markNotifications(t.ctx, web(bob.user.id), ws, { all: true });
		t.ctx.advance(NOTICE_DELAY_MS);
		const jobs = startMailJobs({
			ctx: t.ctx,
			render: renderOutbox(t.ctx),
			...quiet(),
		});
		await jobs.runNow();
		await jobs.stop();
		expect(t.ctx.sent).toHaveLength(0);
		expect(await statusOf(t.ctx)).toEqual(["skipped"]);
	});

	it("with the installation's zone, a pass queues the day's digest and sends it, once", async () => {
		const { t, bob } = await assigned();
		// The clock starts at midnight UTC: a digest at hour 0 is due now; the
		// notice (unread, so the digest has something to say) waits 2 minutes.
		await updateProfile(t.ctx, web(bob.user.id), {
			notifyPrefs: { digest: { enabled: true, hour: 0 } },
		});
		const jobs = startMailJobs({
			ctx: t.ctx,
			render: renderOutbox(t.ctx),
			timeZone: "UTC",
			...quiet(),
		});
		await jobs.runNow();
		expect(t.ctx.sent).toHaveLength(1);
		const mail = t.ctx.sent[0];
		expect(mail?.to).toBe("bob@example.com");
		expect(mail?.subject).toMatch(/· 2026-01-01$/);
		expect(mail?.text).toContain("WEB-1");
		expect(mail?.headers?.["List-Unsubscribe"]).toMatch(
			/^<https?:\/\/[^>]+\/api\/v1\/unsubscribe\/[\w-]+>$/,
		);
		const rows = await t.ctx.db.select().from(mailOutbox);
		expect(rows.map((r) => [r.kind, r.status]).sort()).toEqual([
			["digest", "sent"],
			["notice", "pending"],
		]);

		t.ctx.advance(60 * 60_000);
		await jobs.runNow();
		await jobs.stop();
		// The notice went out; no second digest the same day.
		expect(t.ctx.sent.map((m) => m.subject)).toHaveLength(2);
		expect(
			(await t.ctx.db.select().from(mailOutbox)).filter(
				(r) => r.kind === "digest",
			),
		).toHaveLength(1);
	});

	it("without a time zone the pass sweeps no digest", async () => {
		const { t, bob } = await assigned();
		await updateProfile(t.ctx, web(bob.user.id), {
			notifyPrefs: { digest: { enabled: true, hour: 0 } },
		});
		const jobs = startMailJobs({
			ctx: t.ctx,
			render: renderOutbox(t.ctx),
			...quiet(),
		});
		await jobs.runNow();
		await jobs.stop();
		expect(t.ctx.sent).toHaveLength(0);
		expect(await statusOf(t.ctx)).toEqual(["pending"]);
	});
});
