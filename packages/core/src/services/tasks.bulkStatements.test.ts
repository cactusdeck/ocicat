import {
	generateNKeysBetween,
	normalizeSearch,
} from "@cactusdeck/pulso-shared";
import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Ctx, Mailer } from "../ctx";
import { mailOutbox, notifications, tasks, users } from "../db/schema";
import { expectDefined, seedMembership, seedUser } from "../testing/fixtures";
import { txStatements } from "../testing/queryCount";
import { as, setupTasks } from "../testing/taskFixtures";
import { storedSmtpSettings, updateSmtpSettings } from "./mailSettings";
import { unreadCount } from "./notifications";
import { setSubscription } from "./subscriptions";
import { updateTasks } from "./tasks";
import { updateProfile } from "./users";

// On a real PostgreSQL every statement of a write is a round trip while the
// single writer queue waits, so a bulk change must not repeat per task what it
// can read once. These tests count the statements of one `updateTasks` call
// with N and 2N tasks: whatever does not depend on the task must not grow.

/** A mailer whose `ready()` reads the saved settings, like the server's. */
const savedSettingsMailer = (ctx: Pick<Ctx, "db">): Mailer => ({
	send: async () => {},
	ready: async (db = ctx.db) => (await storedSmtpSettings(db)) !== null,
});

/**
 * Bob (a member, not an admin) assigns Cat and closes `n` tasks created by
 * Ana. Cat follows the project and wants mail for both kinds; mail is on.
 */
async function bulkWorld(n: number) {
	const s = await setupTasks();
	s.ctx.mailer = savedSettingsMailer(s.ctx);
	await updateSmtpSettings(s.ctx, as(s.ana.id), {
		host: "smtp.example.com",
		port: 587,
		security: "starttls",
		fromAddress: "pulso@example.com",
	});
	const cat = await seedUser(s.ctx, { name: "Cat", emailVerifiedAt: 1 });
	await seedMembership(s.ctx, { workspaceId: s.ws.id, userId: cat.id });
	await s.ctx.db
		.update(users)
		.set({ emailVerifiedAt: 1 })
		.where(eq(users.id, s.ana.id));
	await updateProfile(s.ctx, as(cat.id), {
		notifyPrefs: { email: { status: true } },
	});
	await updateProfile(s.ctx, as(s.ana.id), {
		notifyPrefs: { email: { status: true } },
	});
	await setSubscription(
		s.ctx,
		as(cat.id),
		{ type: "project", id: s.project.id },
		true,
	);
	const ranks = generateNKeysBetween(null, null, n);
	await s.ctx.db.insert(tasks).values(
		Array.from({ length: n }, (_, i) => ({
			id: `bulk-${i}`,
			projectId: s.project.id,
			number: i + 1,
			title: `Tarea ${i}`,
			searchText: normalizeSearch(`Tarea ${i}`),
			statusId: s.status("Por hacer").id,
			priority: "none",
			rank: expectDefined(ranks[i]),
			createdBy: s.ana.id,
			createdAt: 1,
			updatedAt: 1,
		})),
	);
	const ids = Array.from({ length: n }, (_, i) => `bulk-${i}`);
	const run = () =>
		updateTasks(s.ctx, as(s.bob.id), ids, {
			addAssigneeIds: [cat.id],
			statusId: s.status("Hecho").id,
		});
	return { ...s, cat, ids, run };
}

async function bulkStatements(n: number): Promise<string[]> {
	const w = await bulkWorld(n);
	return txStatements(w.ctx, w.run);
}

const matching = (sqls: string[], re: RegExp) =>
	sqls.filter((q) => re.test(q)).length;

/** Reads that only check who may do what: the actor's, and whether a person may be assigned or told. */
const ACCESS =
	/"is_instance_admin"|from "memberships"|from "projects"|from "project_members"|from "project_teams"/;
/** The notice pipeline: notices and their dedup, the mail queue and settings, the people's preferences, followers. */
const NOTICES =
	/"notifications"|"mail_outbox"|"instance_settings"|"notify_prefs"|from "subscriptions"/;
const ASSIGNEES = /from "task_assignees"/;
/** The full row of one task, by id. */
const TASK_ROW = /from "tasks" where "tasks"\."id" = /;

describe("updateTasks: statements that do not grow with the tasks", () => {
	it("checks access once per call, and reads each task's row once", async () => {
		const ten = await bulkStatements(10);
		const twenty = await bulkStatements(20);
		expect(matching(twenty, ACCESS)).toBe(matching(ten, ACCESS));
		expect(matching(twenty, TASK_ROW) - matching(ten, TASK_ROW)).toBe(10);
	});

	it("tells everyone in one pass after the tasks are changed", async () => {
		const ten = await bulkStatements(10);
		const twenty = await bulkStatements(20);
		expect(matching(twenty, NOTICES)).toBe(matching(ten, NOTICES));
		// Each task reads its own assignees once; the followers of all of them come in one read.
		expect(matching(twenty, ASSIGNEES) - matching(ten, ASSIGNEES)).toBe(10);
	});

	it("reads each project's statuses and who of the assignees is an agent once", async () => {
		const ten = await bulkStatements(10);
		const twenty = await bulkStatements(20);
		expect(matching(twenty, /from "statuses"/)).toBe(
			matching(ten, /from "statuses"/),
		);
		expect(matching(twenty, /"agent_webhooks"/)).toBe(
			matching(ten, /"agent_webhooks"/),
		);
		// What is left per task: its row, assignees and labels, the update, the new
		// assignee, the follow and the released claims.
		expect((twenty.length - ten.length) / 10).toBeLessThanOrEqual(7);
	});
});

describe("updateTasks: the notices of a bulk change", () => {
	it("one live count per person (the final one), and every notice joins one mail per person, in order", async () => {
		const w = await bulkWorld(3);
		w.ctx.published.length = 0;
		await w.run();
		const sent = w.ctx.published.filter((i) => i.event.type === "notification");
		// Cat is assigned the three tasks; Ana created them and is told they closed.
		expect(sent.map((i) => i.to).sort()).toEqual([w.ana.id, w.cat.id].sort());
		for (const i of sent)
			expect(i.event).toMatchObject({
				unread: await unreadCount(w.ctx, as(i.to ?? ""), w.ws.id),
			});
		expect(sent.map((i) => (i.event as { unread: number }).unread)).toEqual([
			3, 3,
		]);
		const notices = await w.ctx.db
			.select()
			.from(notifications)
			.orderBy(asc(notifications.id));
		expect(notices.map((n) => [n.taskId, n.userId, n.kind])).toEqual(
			w.ids.flatMap((id) => [
				[id, w.cat.id, "assigned"],
				[id, w.ana.id, "status"],
			]),
		);
		const mail = await w.ctx.db.select().from(mailOutbox);
		expect(mail).toHaveLength(2);
		for (const userId of [w.cat.id, w.ana.id]) {
			const row = mail.find((m) => m.userId === userId);
			expect(JSON.parse(row?.refs ?? "[]")).toEqual(
				notices.filter((n) => n.userId === userId).map((n) => n.id),
			);
		}
	});
});
