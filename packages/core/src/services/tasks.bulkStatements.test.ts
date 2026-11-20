import {
	generateNKeysBetween,
	normalizeSearch,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Ctx, Mailer } from "../ctx";
import { tasks, users } from "../db/schema";
import { expectDefined, seedMembership, seedUser } from "../testing/fixtures";
import { txStatements } from "../testing/queryCount";
import { as, setupTasks } from "../testing/taskFixtures";
import { storedSmtpSettings, updateSmtpSettings } from "./mailSettings";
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
async function bulkStatements(n: number): Promise<string[]> {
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
	return txStatements(s.ctx, () =>
		updateTasks(s.ctx, as(s.bob.id), ids, {
			addAssigneeIds: [cat.id],
			statusId: s.status("Hecho").id,
		}),
	);
}

const matching = (sqls: string[], re: RegExp) =>
	sqls.filter((q) => re.test(q)).length;

/** Reads that only check who may do what: the actor's, and whether a person may be assigned or told. */
const ACCESS =
	/"is_instance_admin"|from "memberships"|from "projects"|from "project_members"|from "project_teams"/;
/** The full row of one task, by id. */
const TASK_ROW = /from "tasks" where "tasks"\."id" = /;

describe("updateTasks: statements that do not grow with the tasks", () => {
	it("checks access once per call, and reads each task's row once", async () => {
		const ten = await bulkStatements(10);
		const twenty = await bulkStatements(20);
		expect(matching(twenty, ACCESS)).toBe(matching(ten, ACCESS));
		expect(matching(twenty, TASK_ROW) - matching(ten, TASK_ROW)).toBe(10);
	});
});
