import { eq } from "drizzle-orm";
import type { MailMessage } from "../ctx";
import { notifications, users } from "../db/schema";
import { renderDigest } from "../services/digest";
import { requestEmailVerification } from "../services/emailVerification";
import { createInvitation } from "../services/invitations";
import { sendTestMail } from "../services/mailSettings";
import { renderNotice } from "../services/noticeMail";
import { requestPasswordReset } from "../services/passwordReset";
import { createTask } from "../services/tasks";
import { updateProfile } from "../services/users";
import { expectDefined, seedUser, waitForMail } from "./fixtures";
import { as, setupTasks } from "./taskFixtures";

/** The day `renderDigest` is asked for: the one the test clock starts on. */
export const MAIL_DAY = "2026-01-01";

/**
 * A world where each of the six mails Ocicat writes has something to say, all
 * in `locale`: Ana (admin) assigns Bob a task due today, and Cyra has an
 * address to verify. Each entry of `send` makes one and answers it.
 */
export async function mailWorld(
	locale: "es" | "en" = "es",
	title = "Deliver the report",
) {
	const s = await setupTasks();
	const { ctx, ana, bob, ws, project } = s;
	const cyra = await seedUser(ctx, {
		name: "Cyra",
		email: "cyra@ocicat.test",
		emailVerifiedAt: null,
	});
	await ctx.db.update(users).set({ locale });
	await ctx.db
		.update(users)
		.set({ emailVerifiedAt: 1 })
		.where(eq(users.id, bob.id));
	await updateProfile(ctx, as(bob.id), {
		notifyPrefs: { digest: { enabled: true } },
	});
	await createTask(ctx, as(ana.id), {
		projectId: project.id,
		title,
		dueDate: MAIL_DAY,
		assigneeIds: [bob.id],
	});
	/** What `work` handed to the mailer. */
	const mailed = async (work: () => Promise<unknown>): Promise<MailMessage> => {
		const before = ctx.sent.length;
		await work();
		await waitForMail(ctx, before + 1);
		return expectDefined(ctx.sent[before], "mail");
	};
	const send = {
		invitation: () =>
			mailed(() =>
				createInvitation(ctx, as(ana.id), ws.id, {
					email: "new@ocicat.test",
					role: "member",
					teamIds: [],
				}),
			),
		notice: async () => {
			const rows = await ctx.db
				.select({ id: notifications.id })
				.from(notifications)
				.where(eq(notifications.userId, bob.id));
			return expectDefined(
				await renderNotice(ctx, {
					userId: bob.id,
					notificationIds: rows.map((r) => r.id),
				}),
				"notice",
			);
		},
		digest: async () =>
			expectDefined(
				await renderDigest(ctx, { userId: bob.id, day: MAIL_DAY }),
				"digest",
			),
		verify_email: () =>
			mailed(() => requestEmailVerification(ctx, as(cyra.id))),
		password_reset: () =>
			mailed(() =>
				requestPasswordReset(ctx, { email: expectDefined(bob.email) }),
			),
		test: () => mailed(() => sendTestMail(ctx, as(ana.id))),
	};
	return { ...s, cyra, send };
}
