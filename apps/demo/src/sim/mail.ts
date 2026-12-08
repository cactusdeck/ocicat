// "Sent mail": the notices core queued for the mailer. Nothing takes them out
// of the outbox in the demo; this only reads them (no unsubscribe link is
// issued, unlike a real send).
import {
	type Ctx,
	mailOutbox,
	notifications,
	projects,
	tasks,
	users,
} from "@cactusdeck/pulso-core";
import { desc, eq, inArray } from "drizzle-orm";

export type SentMail = {
	id: string;
	/** The subject a real installation would send for one notice; null for several. */
	subject: string | null;
	/** How many notices the mail gathers. */
	notices: number;
	name: string;
	email: string;
	createdAt: number;
};

const LIMIT = 30;

/** The ids of the notices a `notice` row refers to (a JSON array). */
function noticeIds(refs: string): string[] {
	const parsed: unknown = JSON.parse(refs);
	return Array.isArray(parsed)
		? parsed.filter((id): id is string => typeof id === "string")
		: [];
}

export async function listSentMail(ctx: Ctx): Promise<SentMail[]> {
	const rows = await ctx.db
		.select({
			id: mailOutbox.id,
			refs: mailOutbox.refs,
			createdAt: mailOutbox.createdAt,
			name: users.name,
			email: users.email,
		})
		.from(mailOutbox)
		.innerJoin(users, eq(users.id, mailOutbox.userId))
		.where(eq(mailOutbox.kind, "notice"))
		.orderBy(desc(mailOutbox.createdAt), desc(mailOutbox.id))
		.limit(LIMIT);
	const out: SentMail[] = [];
	for (const row of rows) {
		const ids = noticeIds(row.refs);
		const found =
			ids.length === 0
				? []
				: await ctx.db
						.select({
							key: projects.key,
							number: tasks.number,
							title: tasks.title,
						})
						.from(notifications)
						.innerJoin(tasks, eq(tasks.id, notifications.taskId))
						.innerJoin(projects, eq(projects.id, tasks.projectId))
						.where(inArray(notifications.id, ids));
		const [first] = found;
		if (!first || row.email === null) continue;
		out.push({
			id: row.id,
			subject:
				found.length === 1
					? `${first.key}-${first.number}: ${first.title}`
					: null,
			notices: found.length,
			name: row.name,
			email: row.email,
			createdAt: row.createdAt,
		});
	}
	return out;
}
