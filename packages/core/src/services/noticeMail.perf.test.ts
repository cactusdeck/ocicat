import { normalizeSearch } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Ctx, Mailer } from "../ctx";
import { mailOutbox, notifications, tasks, users } from "../db/schema";
import { seedMembership, seedUser } from "../testing/fixtures";
import { STRICT_PERF } from "../testing/perf";
import { as, setupTasks } from "../testing/taskFixtures";
import { storedSmtpSettings, updateSmtpSettings } from "./mailSettings";
import { setSubscription } from "./subscriptions";
import { updateTasks } from "./tasks";
import { updateProfile } from "./users";

/**
 * R1 (E2 · plan 04): a `bulk_update` of 200 tasks (two calls of 100, the MCP
 * maximum) that assigns Bob and closes them all. Each task notifies Bob
 * (`assigned`, mail on) and Cat, who follows the project (`status`, mail on),
 * so the change reads the mail settings and the people's preferences and
 * queues mail inside its transaction 400 times. The mailer's `ready()` reads
 * the saved SMTP settings like the server's does. Compared with the same
 * change on an installation without mail.
 */
const TASKS = 200;
const BATCH = 100;
// A regression ceiling only: the figure itself goes to the task report.
const BUDGET_MS = STRICT_PERF ? 5000 : 20000;

/** A mailer whose `ready()` reads `instance_settings` like the server's. */
const savedSettingsMailer = (ctx: Pick<Ctx, "db">): Mailer => ({
	send: async () => {},
	ready: async (db = ctx.db) => (await storedSmtpSettings(db)) !== null,
});

async function run(withMail: boolean): Promise<{ ms: number; rows: number }> {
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
				rank: `a${String(i + 1).padStart(6, "0")}`,
				createdBy: s.ana.id,
				createdAt: 1,
				updatedAt: 1,
			};
		}),
	);
	const ids = Array.from({ length: TASKS }, (_, i) => `r1-${i + 1}`);
	const patch = {
		addAssigneeIds: [s.bob.id],
		statusId: s.status("Hecho").id,
	};
	const t0 = performance.now();
	for (let i = 0; i < TASKS; i += BATCH)
		await updateTasks(s.ctx, as(s.ana.id), ids.slice(i, i + BATCH), patch);
	const ms = performance.now() - t0;
	expect(await s.ctx.db.select().from(notifications)).toHaveLength(2 * TASKS);
	const rows = await s.ctx.db.select().from(mailOutbox);
	return { ms, rows: rows.length };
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
				`R1 bulk_update ${TASKS} tasks: without mail ${off.ms.toFixed(0)} ms, with mail ${on.ms.toFixed(0)} ms`,
			);
		expect(on.ms).toBeLessThan(BUDGET_MS);
	}, 120_000);
});
