import {
	generateNKeysBetween,
	normalizeSearch,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Ctx, Mailer } from "../ctx";
import {
	mailOutbox,
	notifications,
	projects,
	tasks,
	users,
} from "../db/schema";
import { expectDefined, seedMembership, seedUser } from "../testing/fixtures";
import { STRICT_PERF } from "../testing/perf";
import { as, setupTasks } from "../testing/taskFixtures";
import { storedSmtpSettings, updateSmtpSettings } from "./mailSettings";
import { setSubscription } from "./subscriptions";
import { createTask, updateTasks } from "./tasks";
import { updateProfile } from "./users";

/**
 * R1 (E2 · plan 04): a `bulk_update` of 200 tasks (two calls of 100, the MCP
 * maximum) that assigns Bob and closes them all. Each task notifies Bob
 * (`assigned`, mail on) and Cat, who follows the project (`status`, mail on),
 * so the change reads the mail settings and the people's preferences and
 * queues mail inside its transaction 400 times. The mailer's `ready()` reads
 * the saved SMTP settings like the server's does. Compared with the same
 * change on an installation without mail. While the second call runs, a
 * `createTask` waits behind it in the single writer queue: how long it takes
 * is how long one bulk call holds everyone else.
 */
const TASKS = 200;
const BATCH = 100;
// A regression ceiling only: the figure itself goes to the task report.
const BUDGET_MS = STRICT_PERF ? 5000 : 20000;
/** A write queued behind one call of 100 tasks finishes within this. */
const HOLD_MS = STRICT_PERF ? 2000 : 20000;

/** A mailer whose `ready()` reads `instance_settings` like the server's. */
const savedSettingsMailer = (ctx: Pick<Ctx, "db">): Mailer => ({
	send: async () => {},
	ready: async (db = ctx.db) => (await storedSmtpSettings(db)) !== null,
});

async function run(
	withMail: boolean,
): Promise<{ ms: number; rows: number; held: number }> {
	const s = await setupTasks();
	if (withMail) {
		s.ctx.mailer = savedSettingsMailer(s.ctx);
		await updateSmtpSettings(s.ctx, as(s.ana.id), {
			host: "smtp.example.com",
			port: 587,
			security: "starttls",
			fromAddress: "pulso@example.com",
		});
	} else s.ctx.mailer = null;
	const cat = await seedUser(s.ctx, { name: "Cat", emailVerifiedAt: 1 });
	await seedMembership(s.ctx, { workspaceId: s.ws.id, userId: cat.id });
	await s.ctx.db
		.update(users)
		.set({ emailVerifiedAt: 1 })
		.where(eq(users.id, s.bob.id));
	await updateProfile(s.ctx, as(cat.id), {
		notifyPrefs: { email: { status: true } },
	});
	await setSubscription(
		s.ctx,
		as(cat.id),
		{ type: "project", id: s.project.id },
		true,
	);
	const ranks = generateNKeysBetween(null, null, TASKS);
	await s.ctx.db.insert(tasks).values(
		Array.from({ length: TASKS }, (_, i) => {
			const title = `Tarea ${i + 1}`;
			return {
				id: `r1-${i + 1}`,
				projectId: s.project.id,
				number: i + 1,
				title,
				searchText: normalizeSearch(title),
				statusId: s.status("Por hacer").id,
				priority: "none",
				rank: expectDefined(ranks[i]),
				createdBy: s.ana.id,
				createdAt: 1,
				updatedAt: 1,
			};
		}),
	);
	await s.ctx.db
		.update(projects)
		.set({ nextNumber: TASKS + 1 })
		.where(eq(projects.id, s.project.id));
	const ids = Array.from({ length: TASKS }, (_, i) => `r1-${i + 1}`);
	const patch = {
		addAssigneeIds: [s.bob.id],
		statusId: s.status("Hecho").id,
	};
	const t0 = performance.now();
	let held = 0;
	for (let i = 0; i < TASKS; i += BATCH) {
		const bulk = updateTasks(
			s.ctx,
			as(s.ana.id),
			ids.slice(i, i + BATCH),
			patch,
		);
		if (i + BATCH >= TASKS) {
			// Queued right behind the last call: it waits for all of it.
			const queued = performance.now();
			const other = createTask(s.ctx, as(s.bob.id), {
				projectId: s.project.id,
				title: "In the meantime",
			}).then(() => performance.now() - queued);
			await bulk;
			held = await other;
		} else await bulk;
	}
	const ms = performance.now() - t0;
	// Bob's task tells Cat (`created`) too.
	const told = await s.ctx.db.select().from(notifications);
	expect(told.filter((n) => n.kind !== "created")).toHaveLength(2 * TASKS);
	const rows = await s.ctx.db.select().from(mailOutbox);
	return { ms, rows: rows.length, held };
}

describe("R1: queueing notice mail inside a bulk_update of 200 tasks", () => {
	it("stays within budget, and every notice joins one row per person", async () => {
		const off = await run(false);
		const on = await run(true);
		expect(off.rows).toBe(0);
		expect(on.rows).toBe(2);
		// The figure is printed only by `pnpm check:perf:core` (the full suite stays quiet).
		if (STRICT_PERF)
			console.info(
				`R1 bulk_update ${TASKS} tasks: without mail ${off.ms.toFixed(0)} ms, with mail ${on.ms.toFixed(0)} ms; a createTask queued behind a call of ${BATCH} took ${on.held.toFixed(0)} ms`,
			);
		expect(on.ms).toBeLessThan(BUDGET_MS);
		expect(on.held).toBeLessThan(HOLD_MS);
	}, 120_000);
});
