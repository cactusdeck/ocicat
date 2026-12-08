import { DEFAULT_NOTIFY_PREFS } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Ctx, MailMessage } from "../ctx";
import {
	mailOutbox,
	notifications,
	projects,
	subscriptions,
	taskAssignees,
	unsubscribeTokens,
	users,
} from "../db/schema";
import { runTx } from "../db/tx";
import {
	expectDefined,
	makeNotification,
	seedCycle,
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, setupTasks } from "../testing/taskFixtures";
import { getMe } from "./auth";
import {
	buildDigest,
	DIGEST_MAX_ITEMS,
	type DigestContent,
	dueDigests,
	queueDigests,
	renderDigest,
	zonedClock,
} from "./digest";
import { markNotifications } from "./notifications";
import { createTask, deleteTask } from "./tasks";
import { confirmUnsubscribe } from "./unsubscribe";
import { updateProfile } from "./users";

const LIMA = "America/Lima"; // UTC-5 all year
const HOUR = 60 * 60 * 1000;

/** Moves the test clock forward to an instant given in UTC. */
function at(ctx: Ctx & { advance(ms: number): void }, iso: string) {
	const target = Date.parse(iso);
	if (target < ctx.now()) throw new Error(`the clock is already past ${iso}`);
	ctx.advance(target - ctx.now());
}

/**
 * Ana (admin), Bob (member, verified, digest on at 8, English), project PUL
 * (statuses: "Por hacer" unstarted, "Hecho" done).
 */
async function setup(overrides: Partial<Pick<Ctx, "mailer">> = {}) {
	const s = await setupTasks();
	const ctx = Object.assign(s.ctx, overrides);
	await ctx.db
		.update(users)
		.set({ emailVerifiedAt: 1 })
		.where(eq(users.id, s.bob.id));
	await updateProfile(ctx, as(s.bob.id), {
		notifyPrefs: { digest: { enabled: true } },
	});
	/** A task of PUL assigned to `userId` (Bob), straight into the table (no notice). */
	const mine = async (
		over: Partial<Parameters<typeof seedTask>[1]> = {},
		userId = s.bob.id,
	) => {
		const task = await seedTask(ctx, {
			projectId: s.project.id,
			statusId: s.status("Por hacer").id,
			...over,
		});
		await ctx.db.insert(taskAssignees).values({
			taskId: task.id,
			userId,
			createdAt: ctx.now(),
		});
		return task;
	};
	return { ...s, ctx, mine };
}
type S = Awaited<ReturnType<typeof setup>>;

const outbox = (s: S) => s.ctx.db.select().from(mailOutbox);
const lastSentOn = async (s: S, userId = s.bob.id) =>
	(
		await s.ctx.db
			.select({ day: users.digestLastSentOn })
			.from(users)
			.where(eq(users.id, userId))
	)[0]?.day;

const refsOf = (c: DigestContent | null) => ({
	unread: c?.unread.map((n) => n.ref) ?? [],
	dueToday: c?.dueToday.map((t) => t.ref) ?? [],
	overdue: c?.overdue.map((t) => t.ref) ?? [],
	cyclesEnding: c?.cyclesEnding.map((x) => `${x.projectKey}/${x.number}`) ?? [],
});

describe("daily_digest migration", () => {
	it("is a named migration", async () => {
		const { migrations } = await import("../db/migrations.generated");
		expect(migrations.some((m) => m.tag.endsWith("_daily_digest"))).toBe(true);
	});
});

describe("zonedClock", () => {
	it("the day and the hour (0–23) in the installation's zone", () => {
		const t = Date.parse("2026-01-02T03:30:00Z");
		expect(zonedClock("UTC", t)).toEqual({ day: "2026-01-02", hour: 3 });
		expect(zonedClock(LIMA, t)).toEqual({ day: "2026-01-01", hour: 22 });
		expect(zonedClock("UTC", Date.parse("2026-01-02T00:10:00Z"))).toEqual({
			day: "2026-01-02",
			hour: 0,
		});
	});
});

describe("dueDigests", () => {
	it("at 7:59 local nothing is due, at 8:00 it is (UTC)", async () => {
		const s = await setup();
		at(s.ctx, "2026-01-01T07:59:00Z");
		expect(await dueDigests(s.ctx, s.ctx.now(), "UTC")).toEqual([]);
		s.ctx.advance(60_000);
		expect(await dueDigests(s.ctx, s.ctx.now(), "UTC")).toEqual([s.bob.id]);
	});

	it("at 7:59 local nothing is due, at 8:00 it is (America/Lima)", async () => {
		const s = await setup();
		at(s.ctx, "2026-01-01T08:00:00Z"); // 03:00 in Lima
		expect(await dueDigests(s.ctx, s.ctx.now(), LIMA)).toEqual([]);
		at(s.ctx, "2026-01-01T12:59:00Z"); // 07:59 in Lima
		expect(await dueDigests(s.ctx, s.ctx.now(), LIMA)).toEqual([]);
		s.ctx.advance(60_000);
		expect(await dueDigests(s.ctx, s.ctx.now(), LIMA)).toEqual([s.bob.id]);
	});

	it("each person at their own hour", async () => {
		const s = await setup();
		await updateProfile(s.ctx, as(s.ana.id), {
			notifyPrefs: { digest: { enabled: true, hour: 17 } },
		});
		at(s.ctx, "2026-01-01T16:00:00Z");
		expect(await dueDigests(s.ctx, s.ctx.now(), "UTC")).toEqual([s.bob.id]);
		at(s.ctx, "2026-01-01T17:00:00Z");
		expect((await dueDigests(s.ctx, s.ctx.now(), "UTC")).sort()).toEqual(
			[s.ana.id, s.bob.id].sort(),
		);
	});

	it("digest off, unverified email, disabled account or no email: never due", async () => {
		const s = await setup();
		at(s.ctx, "2026-01-01T09:00:00Z");
		const set = (values: Partial<typeof users.$inferInsert>) =>
			s.ctx.db.update(users).set(values).where(eq(users.id, s.bob.id));
		const due = () => dueDigests(s.ctx, s.ctx.now(), "UTC");

		await updateProfile(s.ctx, as(s.bob.id), {
			notifyPrefs: { digest: { enabled: false } },
		});
		expect(await due()).toEqual([]);
		await set({ digestEnabled: true, emailVerifiedAt: null });
		expect(await due()).toEqual([]);
		await set({ emailVerifiedAt: 1, disabledAt: 1 });
		expect(await due()).toEqual([]);
		await set({ disabledAt: null, email: null });
		expect(await due()).toEqual([]);
		await set({ email: "bob@example.com" });
		expect(await due()).toEqual([s.bob.id]);
	});

	it("already processed today: not due again until tomorrow", async () => {
		const s = await setup();
		await s.ctx.db
			.update(users)
			.set({ digestLastSentOn: "2026-01-01" })
			.where(eq(users.id, s.bob.id));
		at(s.ctx, "2026-01-01T09:00:00Z");
		expect(await dueDigests(s.ctx, s.ctx.now(), "UTC")).toEqual([]);
		at(s.ctx, "2026-01-02T08:00:00Z");
		expect(await dueDigests(s.ctx, s.ctx.now(), "UTC")).toEqual([s.bob.id]);
	});
});

describe("queueDigests (the sweep of each mail pass)", () => {
	it("queues the day's digest at the hour; a second sweep the same day queues nothing", async () => {
		const s = await setup();
		await s.mine({ dueDate: "2026-01-01" });
		at(s.ctx, "2026-01-01T07:59:00Z");
		expect(await queueDigests(s.ctx, s.ctx.now(), "UTC")).toBe(0);
		expect(await outbox(s)).toHaveLength(0);

		s.ctx.advance(60_000);
		expect(await queueDigests(s.ctx, s.ctx.now(), "UTC")).toBe(1);
		const rows = await outbox(s);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			userId: s.bob.id,
			kind: "digest",
			status: "pending",
			refs: JSON.stringify("2026-01-01"),
			sendAfter: s.ctx.now(),
		});
		expect(await lastSentOn(s)).toBe("2026-01-01");

		expect(await queueDigests(s.ctx, s.ctx.now(), "UTC")).toBe(0);
		s.ctx.advance(10 * HOUR);
		expect(await queueDigests(s.ctx, s.ctx.now(), "UTC")).toBe(0);
		expect(await outbox(s)).toHaveLength(1);
	});

	it("the server was off at 8 and is back at 15: the digest goes out that day; the next day again", async () => {
		const s = await setup();
		await s.mine({ dueDate: "2026-01-01" });
		at(s.ctx, "2026-01-01T15:00:00Z");
		expect(await queueDigests(s.ctx, s.ctx.now(), "UTC")).toBe(1);

		at(s.ctx, "2026-01-02T07:59:00Z");
		expect(await queueDigests(s.ctx, s.ctx.now(), "UTC")).toBe(0);
		s.ctx.advance(60_000);
		expect(await queueDigests(s.ctx, s.ctx.now(), "UTC")).toBe(1);
		expect((await outbox(s)).map((r) => r.refs).sort()).toEqual([
			JSON.stringify("2026-01-01"),
			JSON.stringify("2026-01-02"),
		]);
	});

	it("an empty digest is not queued, and that day is not tried again", async () => {
		const s = await setup();
		at(s.ctx, "2026-01-01T08:00:00Z");
		expect(await queueDigests(s.ctx, s.ctx.now(), "UTC")).toBe(0);
		expect(await outbox(s)).toHaveLength(0);
		expect(await lastSentOn(s)).toBe("2026-01-01");

		// Something to say appears later that day: still nothing until tomorrow.
		await s.mine({ dueDate: "2026-01-01" });
		s.ctx.advance(HOUR);
		expect(await queueDigests(s.ctx, s.ctx.now(), "UTC")).toBe(0);
		expect(await outbox(s)).toHaveLength(0);

		at(s.ctx, "2026-01-02T08:00:00Z");
		expect(await queueDigests(s.ctx, s.ctx.now(), "UTC")).toBe(1);
	});

	it("without mail (no mailer, or no configuration): nothing queued and the day stays open", async () => {
		for (const mailer of [
			null,
			{ send: async () => {}, ready: async () => false },
		]) {
			const s = await setup({ mailer });
			await s.mine({ dueDate: "2026-01-01" });
			at(s.ctx, "2026-01-01T09:00:00Z");
			expect(await queueDigests(s.ctx, s.ctx.now(), "UTC")).toBe(0);
			expect(await outbox(s)).toHaveLength(0);
			expect(await lastSentOn(s)).toBeNull();
		}
	});

	it("digest off or unverified email: nothing", async () => {
		const s = await setup();
		await s.mine({ dueDate: "2026-01-01" });
		await updateProfile(s.ctx, as(s.bob.id), {
			notifyPrefs: { digest: { enabled: false } },
		});
		at(s.ctx, "2026-01-01T09:00:00Z");
		expect(await queueDigests(s.ctx, s.ctx.now(), "UTC")).toBe(0);
		await s.ctx.db
			.update(users)
			.set({ digestEnabled: true, emailVerifiedAt: null })
			.where(eq(users.id, s.bob.id));
		expect(await queueDigests(s.ctx, s.ctx.now(), "UTC")).toBe(0);
		expect(await outbox(s)).toHaveLength(0);
		expect(await lastSentOn(s)).toBeNull();
	});

	it("one person failing does not stop the others; one warning per person and day", async () => {
		const s = await setup();
		const cleo = await seedUser(s.ctx, { name: "Cleo" });
		await seedMembership(s.ctx, { workspaceId: s.ws.id, userId: cleo.id });
		for (const id of [s.ana.id, cleo.id]) {
			await s.ctx.db
				.update(users)
				.set({ emailVerifiedAt: 1 })
				.where(eq(users.id, id));
			await updateProfile(s.ctx, as(id), {
				notifyPrefs: { digest: { enabled: true } },
			});
		}
		// The sweep goes in id order: the one in the middle fails.
		const [first, failing, last] = [s.ana.id, s.bob.id, cleo.id].sort();
		if (!first || !failing || !last) throw new Error("three people");
		for (const id of [first, failing, last])
			await s.mine({ dueDate: "2026-01-01" }, id);
		// Reading a project for that person throws (a broken permission rule).
		s.ctx.policies.push(async (q, next) => {
			if (q.actor.kind === "user" && q.actor.userId === failing)
				throw new Error("broken rule");
			return next();
		});
		const before = s.ctx.warnings.length;

		at(s.ctx, "2026-01-01T08:00:00Z");
		expect(await queueDigests(s.ctx, s.ctx.now(), "UTC")).toBe(2);
		expect((await outbox(s)).map((r) => r.userId).sort()).toEqual(
			[first, last].sort(),
		);
		expect(await lastSentOn(s, failing)).toBeNull();
		// Tried again on every pass, but said once that day.
		s.ctx.advance(30_000);
		expect(await queueDigests(s.ctx, s.ctx.now(), "UTC")).toBe(0);
		const warned = s.ctx.warnings.slice(before);
		expect(warned).toHaveLength(1);
		expect(warned[0]).toContain(failing);
		expect(warned[0]).toContain("broken rule");
		expect(warned[0]).not.toContain("@");
		// A new day: said again.
		at(s.ctx, "2026-01-02T08:00:00Z");
		await queueDigests(s.ctx, s.ctx.now(), "UTC");
		expect(s.ctx.warnings.slice(before)).toHaveLength(2);
	});

	it("'due today' and 'overdue' follow the installation's day", async () => {
		// 02:00 UTC on Jan 2 is still Jan 1 (21:00) in Lima.
		for (const [zone, day, list] of [
			["UTC", "2026-01-02", "overdue"],
			[LIMA, "2026-01-01", "dueToday"],
		] as const) {
			const s = await setup();
			await updateProfile(s.ctx, as(s.bob.id), {
				notifyPrefs: { digest: { enabled: true, hour: 0 } },
			});
			const task = await s.mine({ dueDate: "2026-01-01" });
			at(s.ctx, "2026-01-02T02:00:00Z");
			expect(await queueDigests(s.ctx, s.ctx.now(), zone)).toBe(1);
			const [row] = await outbox(s);
			expect(row?.refs).toBe(JSON.stringify(day));
			const content = await buildDigest(s.ctx, s.bob.id, day);
			expect(content?.[list].map((t) => t.id)).toEqual([task.id]);
		}
	});
});

describe("buildDigest", () => {
	const DAY1 = "2026-01-10";

	it("unread notices of the last 24 h, my open tasks due today and overdue", async () => {
		const s = await setup();
		at(s.ctx, "2026-01-09T06:00:00Z");
		// A notice older than 24 h when the digest is built (08:00 on the 10th).
		await createTask(s.ctx, as(s.ana.id), {
			projectId: s.project.id,
			title: "Old",
			assigneeIds: [s.bob.id],
		});
		at(s.ctx, "2026-01-09T09:00:00Z");
		const fresh = await createTask(s.ctx, as(s.ana.id), {
			projectId: s.project.id,
			title: "Nueva",
			assigneeIds: [s.bob.id],
			dueDate: DAY1,
		});
		const read = await createTask(s.ctx, as(s.ana.id), {
			projectId: s.project.id,
			title: "Read already",
			assigneeIds: [s.bob.id],
		});
		const [readNotice] = await s.ctx.db
			.select({ id: notifications.id })
			.from(notifications)
			.where(eq(notifications.taskId, read.id));
		await markNotifications(s.ctx, as(s.bob.id), s.ws.id, {
			ids: [expectDefined(readNotice).id],
		});
		const overdue = await s.mine({ dueDate: "2026-01-08", title: "Overdue" });
		const older = await s.mine({
			dueDate: "2026-01-02",
			title: "More overdue",
		});
		await s.mine({ dueDate: "2026-01-11", title: "Tomorrow" });
		await s.mine({ dueDate: null, title: "No date" });
		await s.mine({
			dueDate: "2026-01-05",
			statusId: s.status("Hecho").id,
			title: "Done one",
		});
		const gone = await s.mine({ dueDate: "2026-01-05", title: "Trashed" });
		await deleteTask(s.ctx, as(s.ana.id), gone.id);
		await s.mine({ dueDate: "2026-01-05", title: "From Ana" }, s.ana.id);

		at(s.ctx, "2026-01-10T08:00:00Z");
		const content = expectDefined(await buildDigest(s.ctx, s.bob.id, DAY1));
		expect(refsOf(content)).toEqual({
			unread: [fresh.ref],
			dueToday: [fresh.ref],
			overdue: [`PUL-${older.number}`, `PUL-${overdue.number}`],
			cyclesEnding: [],
		});
		const line = expectDefined(content.overdue[0]);
		expect(line).toMatchObject({
			title: "More overdue",
			dueDate: "2026-01-02",
			url: `https://pulso.test/w/${s.ws.slug}/t/PUL-${older.number}`,
		});
		expect(expectDefined(content.unread[0])).toMatchObject({
			kind: "assigned",
			actor: "Ana",
		});
	});

	it("nothing to say: null", async () => {
		const s = await setup();
		await s.mine({ dueDate: "2026-01-11" });
		expect(await buildDigest(s.ctx, s.bob.id, DAY1)).toBeNull();
	});

	it("tasks, notices and cycles of an archived project or one I cannot read do not appear", async () => {
		const s = await setup();
		at(s.ctx, "2026-01-10T07:00:00Z");
		const { project: secret, statuses: secretStatuses } = await seedProject(
			s.ctx,
			{ workspaceId: s.ws.id, key: "SEC", visibility: "restricted" },
		);
		const { project: old, statuses: oldStatuses } = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OLD",
		});
		for (const [project, sts] of [
			[secret, secretStatuses],
			[old, oldStatuses],
		] as const) {
			const task = await seedTask(s.ctx, {
				projectId: project.id,
				statusId: expectDefined(sts[0]).id,
				dueDate: "2026-01-01",
			});
			const today = await seedTask(s.ctx, {
				projectId: project.id,
				statusId: expectDefined(sts[0]).id,
				dueDate: DAY1,
			});
			await s.ctx.db.insert(taskAssignees).values([
				{ taskId: task.id, userId: s.bob.id, createdAt: s.ctx.now() },
				{ taskId: today.id, userId: s.bob.id, createdAt: s.ctx.now() },
			]);
			await makeNotification(s.ctx, {
				userId: s.bob.id,
				workspaceId: s.ws.id,
				taskId: task.id,
				createdAt: s.ctx.now(),
			});
			await seedCycle(s.ctx, {
				projectId: project.id,
				startDate: "2026-01-01",
				endDate: DAY1,
			});
			await s.ctx.db.insert(subscriptions).values({
				userId: s.bob.id,
				targetType: "project",
				targetId: project.id,
				state: "following",
				createdAt: s.ctx.now(),
			});
		}
		await s.ctx.db
			.update(projects)
			.set({ archivedAt: 1 })
			.where(eq(projects.id, old.id));
		expect(await buildDigest(s.ctx, s.bob.id, DAY1)).toBeNull();
		// Ana (admin) reads SEC: the restricted project is hidden only from Bob.
		await s.ctx.db
			.update(taskAssignees)
			.set({ userId: s.ana.id })
			.where(eq(taskAssignees.userId, s.bob.id));
		await s.ctx.db
			.update(notifications)
			.set({ userId: s.ana.id })
			.where(eq(notifications.userId, s.bob.id));
		await s.ctx.db
			.update(subscriptions)
			.set({ userId: s.ana.id })
			.where(eq(subscriptions.userId, s.bob.id));
		const ana = expectDefined(await buildDigest(s.ctx, s.ana.id, DAY1));
		expect(ana.overdue.map((t) => t.ref)).toEqual(["SEC-1"]);
		expect(ana.dueToday.map((t) => t.ref)).toEqual(["SEC-2"]);
		expect(ana.unread.map((n) => n.ref)).toEqual(["SEC-1"]);
		expect(ana.cyclesEnding.map((c) => c.projectKey)).toEqual(["SEC"]);
	});

	it("a cycle ending today appears for who follows the project or has an open task in it", async () => {
		const s = await setup();
		const carl = await seedUser(s.ctx, { name: "Carl", emailVerifiedAt: 1 });
		const dora = await seedUser(s.ctx, { name: "Dora", emailVerifiedAt: 1 });
		const emma = await seedUser(s.ctx, { name: "Emma", emailVerifiedAt: 1 });
		for (const u of [carl, dora, emma])
			await seedMembership(s.ctx, { workspaceId: s.ws.id, userId: u.id });
		const ending = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-01-01",
			endDate: DAY1,
		});
		// Not "ending today": one that has not started, and one already closed.
		await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-01-11",
			endDate: "2026-01-20",
		});
		const { project: other, statuses: otherStatuses } = await seedProject(
			s.ctx,
			{ workspaceId: s.ws.id, key: "OTR" },
		);
		await seedCycle(s.ctx, {
			projectId: other.id,
			startDate: "2026-01-01",
			endDate: DAY1,
			closedAt: 1,
		});
		// Bob follows PUL; Carl has an open task in the cycle; Dora an open task
		// of PUL outside any cycle; Emma has an open task only in OTR.
		await s.ctx.db.insert(subscriptions).values([
			{
				userId: s.bob.id,
				targetType: "project",
				targetId: s.project.id,
				state: "following",
				createdAt: 1,
			},
			{
				userId: dora.id,
				targetType: "project",
				targetId: other.id,
				state: "following",
				createdAt: 1,
			},
		]);
		await s.mine({ cycleId: ending.id }, carl.id);
		await s.mine({}, dora.id);
		await s.mine(
			{ projectId: other.id, statusId: expectDefined(otherStatuses[0]).id },
			emma.id,
		);

		const bob = expectDefined(await buildDigest(s.ctx, s.bob.id, DAY1));
		expect(bob.cyclesEnding).toEqual([
			{
				projectKey: "PUL",
				projectName: s.project.name,
				number: ending.number,
				name: null,
				endDate: DAY1,
				url: `https://pulso.test/w/${s.ws.slug}/p/PUL/cycles/${ending.number}`,
			},
		]);
		for (const who of [carl, dora])
			expect(
				refsOf(await buildDigest(s.ctx, who.id, DAY1)).cyclesEnding,
			).toEqual([`PUL/${ending.number}`]);
		expect(await buildDigest(s.ctx, emma.id, DAY1)).toBeNull();
	});

	it("a task done or canceled does not bring the cycle, following the project does", async () => {
		const s = await setup();
		const ending = await seedCycle(s.ctx, {
			projectId: s.project.id,
			startDate: "2026-01-01",
			endDate: DAY1,
		});
		const people = [];
		for (const name of ["Hecho", "Cancelado"]) {
			const u = await seedUser(s.ctx, { name, emailVerifiedAt: 1 });
			await seedMembership(s.ctx, { workspaceId: s.ws.id, userId: u.id });
			// Their only task of PUL, in the very cycle that ends today.
			await s.mine({ cycleId: ending.id, statusId: s.status(name).id }, u.id);
			expect(await buildDigest(s.ctx, u.id, DAY1)).toBeNull();
			people.push(u);
		}
		const [follower] = people;
		await s.ctx.db.insert(subscriptions).values({
			userId: expectDefined(follower).id,
			targetType: "project",
			targetId: s.project.id,
			state: "following",
			createdAt: 1,
		});
		expect(
			refsOf(await buildDigest(s.ctx, expectDefined(follower).id, DAY1))
				.cyclesEnding,
		).toEqual([`PUL/${ending.number}`]);
	});

	it("lists at most 20 of each", async () => {
		const s = await setup();
		expect(DIGEST_MAX_ITEMS).toBe(20);
		at(s.ctx, "2026-01-10T07:00:00Z");
		for (let i = 0; i < 25; i++) {
			const t = await s.mine({ dueDate: "2026-01-05" });
			await s.mine({ dueDate: DAY1 });
			await makeNotification(s.ctx, {
				userId: s.bob.id,
				workspaceId: s.ws.id,
				taskId: t.id,
				createdAt: s.ctx.now(),
			});
		}
		const c = expectDefined(await buildDigest(s.ctx, s.bob.id, DAY1));
		expect(c.unread).toHaveLength(20);
		expect(c.dueToday).toHaveLength(20);
		expect(c.overdue).toHaveLength(20);
	});
});

describe("renderDigest", () => {
	async function queued(s: S) {
		await s.mine({ dueDate: "2026-01-01", title: "Deliver the report" });
		await s.mine({ dueDate: "2025-12-20", title: "Pay the invoice" });
		at(s.ctx, "2026-01-01T08:00:00Z");
		expect(await queueDigests(s.ctx, s.ctx.now(), "UTC")).toBe(1);
		return { userId: s.bob.id, day: "2026-01-01" };
	}

	it("writes the day's digest in the person's language with its sections", async () => {
		const s = await setup();
		const m = expectDefined(await renderDigest(s.ctx, await queued(s)));
		expect(m.to).toBe(s.bob.email);
		expect(m.subject).toBe("Your daily digest · 2026-01-01");
		expect(m.text).toContain("Due today");
		expect(m.text).toContain("PUL-1 · Deliver the report");
		expect(m.text).toContain("Overdue");
		expect(m.text).toContain("PUL-2 · Pay the invoice");
		expect(m.text).not.toContain("Cycles ending today");
		expect(m.html).toContain(`https://pulso.test/w/${s.ws.slug}/t/PUL-1`);

		await s.ctx.db
			.update(users)
			.set({ locale: "es" })
			.where(eq(users.id, s.bob.id));
		const es = expectDefined(
			await renderDigest(s.ctx, { userId: s.bob.id, day: "2026-01-01" }),
		);
		expect(es.subject).toBe("Tu resumen diario · 2026-01-01");
		expect(es.text).toContain("Vencen hoy");
		expect(es.text).toContain("Vencidas");
	});

	it("carries List-Unsubscribe (one click); its link turns off only the digest", async () => {
		const s = await setup();
		await updateProfile(s.ctx, as(s.bob.id), {
			notifyPrefs: { email: { comment: true } },
		});
		const m: MailMessage = expectDefined(
			await renderDigest(s.ctx, await queued(s)),
		);
		expect(m.headers?.["List-Unsubscribe-Post"]).toBe(
			"List-Unsubscribe=One-Click",
		);
		const token = expectDefined(
			m.headers?.["List-Unsubscribe"]?.match(
				/^<https:\/\/pulso\.test\/api\/v1\/unsubscribe\/([\w-]+)>$/,
			)?.[1],
		);
		expect(m.text).toContain(`https://pulso.test/unsubscribe/${token}`);
		const [row] = await s.ctx.db.select().from(unsubscribeTokens);
		expect(row?.what).toBe(JSON.stringify("digest"));

		expect(await confirmUnsubscribe(s.ctx, token)).toEqual({ what: "digest" });
		const prefs = (await getMe(s.ctx, as(s.bob.id))).user.notifyPrefs;
		expect(prefs).toEqual({
			email: { ...DEFAULT_NOTIFY_PREFS.email, comment: true },
			digest: { enabled: false, hour: 8 },
		});
	});

	it("nothing to say when it goes out (all done, digest off, unverified, disabled): null", async () => {
		const s = await setup();
		const row = await queued(s);
		const set = (values: Partial<typeof users.$inferInsert>) =>
			s.ctx.db.update(users).set(values).where(eq(users.id, s.bob.id));

		await set({ digestEnabled: false });
		expect(await renderDigest(s.ctx, row)).toBeNull();
		await set({ digestEnabled: true, emailVerifiedAt: null });
		expect(await renderDigest(s.ctx, row)).toBeNull();
		await set({ emailVerifiedAt: 1, disabledAt: 1 });
		expect(await renderDigest(s.ctx, row)).toBeNull();
		await set({ disabledAt: null });
		expect(await renderDigest(s.ctx, row)).not.toBeNull();
		await runTx(s.ctx, (tx) =>
			tx
				.update(taskAssignees)
				.set({ userId: s.ana.id })
				.where(eq(taskAssignees.userId, s.bob.id)),
		);
		expect(await renderDigest(s.ctx, row)).toBeNull();
	});
});
