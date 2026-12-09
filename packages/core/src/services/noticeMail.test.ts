import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Ctx, MailMessage } from "../ctx";
import { mailOutbox, projects, users } from "../db/schema";
import { runTx } from "../db/tx";
import {
	expectDefined,
	seedMembership,
	seedProject,
	seedUser,
} from "../testing/fixtures";
import { as, setupTasks } from "../testing/taskFixtures";
import { createComment } from "./comments";
import { NOTICE_DELAY_MS, type OutboxRow, takeDue } from "./mailOutbox";
import { renderNotice } from "./noticeMail";
import { markNotifications } from "./notifications";
import { createTask, deleteTask } from "./tasks";
import { updateProfile } from "./users";

const verify = (ctx: Pick<Ctx, "db">, userId: string) =>
	ctx.db.update(users).set({ emailVerifiedAt: 1 }).where(eq(users.id, userId));

/** Ana (admin, verified by setup), Bob (member, verified, English), project PUL. */
async function setup(overrides: Partial<Pick<Ctx, "mailer">> = {}) {
	const s = await setupTasks();
	const ctx = Object.assign(s.ctx, overrides);
	await verify(ctx, s.bob.id);
	const assign = (title: string, userId = s.bob.id, projectId = s.project.id) =>
		createTask(ctx, as(s.ana.id), {
			projectId,
			title,
			assigneeIds: [userId],
		});
	return { ...s, ctx, assign };
}
type S = Awaited<ReturnType<typeof setup>>;

const outbox = (s: S) => s.ctx.db.select().from(mailOutbox);

/** Waits out the grouping delay and claims the one notice row due. */
async function due(s: S): Promise<Extract<OutboxRow, { kind: "notice" }>> {
	s.ctx.advance(NOTICE_DELAY_MS);
	const rows = await takeDue(s.ctx);
	expect(rows).toHaveLength(1);
	const row = expectDefined(rows[0]);
	if (row.kind !== "notice") throw new Error("not a notice row");
	return row;
}

async function render(s: S): Promise<MailMessage> {
	return expectDefined(await renderNotice(s.ctx, await due(s)), "message");
}

const items = (m: MailMessage) => (m.html.match(/<li /g) ?? []).length;

describe("queueing a notice mail", () => {
	it("a kind with mail on and a verified email: one pending row with the notice", async () => {
		const s = await setup();
		const task = await s.assign("First");
		const rows = await outbox(s);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			userId: s.bob.id,
			kind: "notice",
			status: "pending",
			sendAfter: s.ctx.now() + NOTICE_DELAY_MS,
		});
		expect(JSON.parse(expectDefined(rows[0]).refs)).toHaveLength(1);
		expect(task.ref).toBe("PUL-1");
	});

	it("a kind with mail off (comment, by default) queues nothing", async () => {
		const s = await setup();
		const task = await createTask(s.ctx, as(s.bob.id), {
			projectId: s.project.id,
			title: "From Bob",
		});
		await runTx(s.ctx, (tx) => tx.delete(mailOutbox));
		await createComment(s.ctx, as(s.ana.id), task.id, { body: "hello" });
		expect(await outbox(s)).toHaveLength(0);
		await updateProfile(s.ctx, as(s.bob.id), {
			notifyPrefs: { email: { comment: true } },
		});
		await createComment(s.ctx, as(s.ana.id), task.id, { body: "another" });
		expect(await outbox(s)).toHaveLength(1);
	});

	it("an unverified email queues nothing", async () => {
		const s = await setup();
		await s.ctx.db
			.update(users)
			.set({ emailVerifiedAt: null })
			.where(eq(users.id, s.bob.id));
		await s.assign("Unverified");
		expect(await outbox(s)).toHaveLength(0);
	});

	it("without mail (no mailer, or no configuration) nothing is queued", async () => {
		for (const mailer of [
			null,
			{ send: async () => {}, ready: async () => false },
		]) {
			const s = await setup({ mailer });
			await s.assign("No email");
			expect(await outbox(s)).toHaveLength(0);
		}
	});

	it("a mention and an assignment of the same task join the same row", async () => {
		const s = await setup();
		const task = await s.assign("Doble");
		await createComment(s.ctx, as(s.ana.id), task.id, {
			body: `look <@${s.bob.id}>`,
		});
		const rows = await outbox(s);
		expect(rows).toHaveLength(1);
		expect(JSON.parse(expectDefined(rows[0]).refs)).toHaveLength(2);
		const m = await render(s);
		expect(items(m)).toBe(2);
	});
});

describe("renderNotice", () => {
	it("the mail names the task, its ref, who and what, and links to it", async () => {
		const s = await setup();
		await s.assign("Fix the login");
		const m = await render(s);
		expect(m.to).toBe(s.bob.email);
		expect(m.subject).toContain("PUL-1");
		expect(m.subject).toContain("Fix the login");
		expect(m.text).toContain("Ana assigned it to you");
		expect(m.text).toContain(`https://ocicat.test/w/${s.ws.slug}/t/PUL-1`);
		expect(m.html).toContain(`https://ocicat.test/w/${s.ws.slug}/t/PUL-1`);
	});

	it("in the person's language", async () => {
		const s = await setup();
		await updateProfile(s.ctx, as(s.bob.id), { locale: "es" });
		await s.assign("Fix the login");
		const m = await render(s);
		expect(m.text).toContain("Ana te asignó la tarea");
		expect(m.html).toContain('lang="es"');
		expect(m.text).toContain("Dejar de recibir estos correos");
	});

	it("read before it goes out: nothing left to say (null)", async () => {
		const s = await setup();
		await s.assign("Read already");
		await markNotifications(s.ctx, as(s.bob.id), s.ws.id, { all: true });
		expect(await renderNotice(s.ctx, await due(s))).toBeNull();
	});

	it("losing access before it goes out drops that notice; when it was the only one, null", async () => {
		const s = await setup();
		const { project: other } = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTR",
		});
		await s.assign("Visible");
		await s.assign("Classified", s.bob.id, other.id);
		await s.ctx.db
			.update(projects)
			.set({ visibility: "restricted" })
			.where(eq(projects.id, other.id));
		const m = await render(s);
		expect(items(m)).toBe(1);
		expect(m.text).toContain("Visible");
		expect(m.text).not.toContain("Classified");
		expect(m.text).not.toContain("OTR-1");
	});

	it("when the only notice is of a project the person lost, null", async () => {
		const s = await setup();
		await s.assign("Classified");
		await s.ctx.db
			.update(projects)
			.set({ visibility: "restricted" })
			.where(eq(projects.id, s.project.id));
		expect(await renderNotice(s.ctx, await due(s))).toBeNull();
	});

	it("a deleted task, or notices that no longer exist, are left out", async () => {
		const s = await setup();
		const gone = await s.assign("Trashed");
		await s.assign("Viva");
		await deleteTask(s.ctx, as(s.ana.id), gone.id);
		const row = await due(s);
		const m = expectDefined(
			await renderNotice(s.ctx, {
				...row,
				notificationIds: ["no-such-notice", ...row.notificationIds],
			}),
		);
		expect(items(m)).toBe(1);
		expect(m.text).toContain("Viva");
		expect(m.text).not.toContain("Trashed");
	});

	it("a person disabled, unverified or without mail for that kind since: null", async () => {
		const s = await setup();
		await s.assign("One more");
		const row = await due(s);
		await updateProfile(s.ctx, as(s.bob.id), {
			notifyPrefs: { email: { assigned: false } },
		});
		expect(await renderNotice(s.ctx, row)).toBeNull();
		await updateProfile(s.ctx, as(s.bob.id), {
			notifyPrefs: { email: { assigned: true } },
		});
		expect(await renderNotice(s.ctx, row)).not.toBeNull();
		await s.ctx.db
			.update(users)
			.set({ emailVerifiedAt: null })
			.where(eq(users.id, s.bob.id));
		expect(await renderNotice(s.ctx, row)).toBeNull();
		await verify(s.ctx, s.bob.id);
		await s.ctx.db
			.update(users)
			.set({ disabledAt: 1 })
			.where(eq(users.id, s.bob.id));
		expect(await renderNotice(s.ctx, row)).toBeNull();
	});

	it("50 notices in a minute: one mail listing 20 and «and 30 more»", async () => {
		const s = await setup();
		for (let i = 1; i <= 50; i++) await s.assign(`Task ${i}`);
		expect(await outbox(s)).toHaveLength(1);
		const m = await render(s);
		expect(items(m)).toBe(20);
		expect(m.text).toContain("and 30 more");
		expect(m.html).toContain("and 30 more");
		expect(m.subject).toContain("50");
	});

	it("carries List-Unsubscribe (one click) and the footer link", async () => {
		const s = await setup();
		await s.assign("Opted out");
		const m = await render(s);
		const header = expectDefined(m.headers?.["List-Unsubscribe"]);
		expect(header).toMatch(
			/^<https:\/\/ocicat\.test\/api\/v1\/unsubscribe\/[\w-]+>$/,
		);
		expect(m.headers?.["List-Unsubscribe-Post"]).toBe(
			"List-Unsubscribe=One-Click",
		);
		const token = expectDefined(header.match(/unsubscribe\/([\w-]+)>/)?.[1]);
		expect(m.text).toContain(`https://ocicat.test/unsubscribe/${token}`);
		expect(m.html).toContain(`https://ocicat.test/unsubscribe/${token}`);
	});

	it("never carries the text of a comment, only who commented and on which task", async () => {
		const s = await setup();
		const task = await s.assign("With a comment");
		await updateProfile(s.ctx, as(s.bob.id), {
			notifyPrefs: { email: { comment: true } },
		});
		await createComment(s.ctx, as(s.ana.id), task.id, {
			body: "the secret-xyz text of the comment",
		});
		await createComment(s.ctx, as(s.ana.id), task.id, {
			body: `another secret-abc <@${s.bob.id}>`,
		});
		const m = await render(s);
		expect(items(m)).toBe(3);
		for (const part of [m.subject, m.text, m.html]) {
			expect(part).not.toContain("secret-xyz");
			expect(part).not.toContain("secret-abc");
		}
		expect(m.text).toContain("Ana commented");
		expect(m.text).toContain("Ana mentioned you in a comment");
	});

	it("only the person's own notices are read", async () => {
		const s = await setup();
		const cat = await seedUser(s.ctx, { name: "Cat" });
		await seedMembership(s.ctx, { workspaceId: s.ws.id, userId: cat.id });
		await verify(s.ctx, cat.id);
		await s.assign("From Cat", cat.id);
		await s.assign("From Bob");
		s.ctx.advance(NOTICE_DELAY_MS);
		const rows = await takeDue(s.ctx);
		const ofBob = expectDefined(rows.find((r) => r.userId === s.bob.id));
		const ofCat = expectDefined(rows.find((r) => r.userId === cat.id));
		if (ofBob.kind !== "notice" || ofCat.kind !== "notice") throw new Error();
		const m = expectDefined(
			await renderNotice(s.ctx, {
				...ofBob,
				notificationIds: [...ofCat.notificationIds, ...ofBob.notificationIds],
			}),
		);
		expect(items(m)).toBe(1);
		expect(m.text).not.toContain("From Cat");
	});
});
