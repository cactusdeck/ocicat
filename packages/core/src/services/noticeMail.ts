import {
	type Locale,
	NOTIFICATION_KINDS,
	type NotificationKind,
} from "@cactusdeck/pulso-shared";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Actor, Ctx, MailMessage } from "../ctx";
import {
	notifications,
	projects,
	statuses,
	tasks,
	users,
	workspaces,
} from "../db/schema";
import { type AccessMemo, can, createAccessMemo } from "../policy";
import { mailLocale } from "./mail";
import type { OutboxRow } from "./mailOutbox";
import {
	loadMailBrand,
	type MailBlock,
	type MailListItem,
	renderBrandedMail,
} from "./mailTemplates";
import { wantsMail } from "./notifyPrefs";
import { type ProjectRow, projectResource } from "./projects";
import { taskRef } from "./realtime";
import { issueUnsubscribe } from "./unsubscribe";

/**
 * The mail of a person's queued notices, written when it goes out (the outbox
 * keeps references only). Everything is read again now: a notice already read
 * in the inbox, of a task deleted or of a project the person can no longer
 * read, or of a kind they no longer want by mail, is left out; so is a person
 * disabled or whose address is not verified. Never the text of a comment:
 * only who did what on which task.
 */

/** Notices listed in one mail; the rest are counted ("and 30 more"). */
export const NOTICE_MAIL_MAX_ITEMS = 20;
const CHUNK = 500;
const KNOWN_KINDS: string[] = [...NOTIFICATION_KINDS];

type Verb = NotificationKind | "status.done" | "status.canceled";

type Words = {
	someone: string;
	verb: Record<Verb, string>;
	heading: string;
	subjectMany: (n: number, place: string) => string;
	more: (n: number) => string;
	inbox: string;
};

const WORDS: Record<Locale, Words> = {
	es: {
		someone: "Alguien",
		verb: {
			mention: "te mencionó en un comentario",
			assigned: "te asignó la tarea",
			comment: "comentó",
			created: "creó la tarea",
			status: "cambió el estado",
			"status.done": "cerró la tarea",
			"status.canceled": "canceló la tarea",
		},
		heading: "Tienes avisos nuevos",
		subjectMany: (n: number, place: string) => `${n} avisos nuevos en ${place}`,
		more: (n: number) => `y ${n} más`,
		inbox: "Abrir la bandeja",
	},
	en: {
		someone: "Someone",
		verb: {
			mention: "mentioned you in a comment",
			assigned: "assigned it to you",
			comment: "commented",
			created: "created it",
			status: "changed its status",
			"status.done": "closed it",
			"status.canceled": "canceled it",
		},
		heading: "You have new notifications",
		subjectMany: (n: number, place: string) =>
			`${n} new notifications on ${place}`,
		more: (n: number) => `and ${n} more`,
		inbox: "Open your inbox",
	},
};

const asUser = (userId: string): Actor => ({
	kind: "user",
	userId,
	via: "web",
});

/** One notice as a mail lists it (also in the daily digest). */
export type NoticeLine = {
	id: string;
	kind: NotificationKind;
	ref: string;
	title: string;
	url: string;
	inboxUrl: string;
	actor: string | null;
	category: string | null;
};

function verbOf(n: NoticeLine): Verb {
	if (n.kind !== "status") return n.kind;
	return n.category === "done" || n.category === "canceled"
		? `status.${n.category}`
		: "status";
}

/**
 * Whether the person may read a project now (`project.read`), with one access
 * memo per workspace and one answer per project for all the calls of one mail.
 */
export function projectReader(
	ctx: Ctx,
	userId: string,
): (project: ProjectRow) => Promise<boolean> {
	const reader = asUser(userId);
	const memos = new Map<string, AccessMemo>();
	const readable = new Map<string, boolean>();
	return async (project) => {
		let ok = readable.get(project.id);
		if (ok === undefined) {
			let memo = memos.get(project.workspaceId);
			if (!memo) {
				memo = createAccessMemo(ctx, reader, project.workspaceId);
				memos.set(project.workspaceId, memo);
			}
			ok = await can(
				ctx,
				reader,
				"project.read",
				projectResource(project),
				ctx.db,
				memo,
			);
			readable.set(project.id, ok);
		}
		return ok;
	};
}

/**
 * The person's live notices among `ids`, newest first, that they may still
 * read; with `activeProjectsOnly`, none of an archived project (the digest).
 */
export async function liveNotices(
	ctx: Ctx,
	userId: string,
	ids: string[],
	opts: { activeProjectsOnly?: boolean } = {},
): Promise<NoticeLine[]> {
	const found = [];
	for (let i = 0; i < ids.length; i += CHUNK) {
		const rows = await ctx.db
			.select({
				id: notifications.id,
				kind: notifications.kind,
				number: tasks.number,
				title: tasks.title,
				project: projects,
				slug: workspaces.slug,
				category: statuses.category,
				actorName: users.name,
				actorDisabledAt: users.disabledAt,
			})
			.from(notifications)
			.innerJoin(tasks, eq(tasks.id, notifications.taskId))
			.innerJoin(projects, eq(projects.id, tasks.projectId))
			.innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
			.leftJoin(statuses, eq(statuses.id, tasks.statusId))
			.leftJoin(users, eq(users.id, notifications.actorId))
			.where(
				and(
					inArray(notifications.id, ids.slice(i, i + CHUNK)),
					eq(notifications.userId, userId),
					isNull(notifications.readAt),
					inArray(notifications.kind, KNOWN_KINDS),
					isNull(tasks.deletedAt),
					opts.activeProjectsOnly ? isNull(projects.archivedAt) : undefined,
				),
			)
			.orderBy(desc(notifications.id));
		found.push(...rows);
	}
	found.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

	const canRead = projectReader(ctx, userId);
	const out: NoticeLine[] = [];
	for (const r of found) {
		if (!(await canRead(r.project))) continue;
		const ref = taskRef(r, r.project);
		const base = `${ctx.publicUrl}/w/${encodeURIComponent(r.slug)}`;
		out.push({
			id: r.id,
			kind: r.kind as NotificationKind,
			ref,
			title: r.title,
			url: `${base}/t/${encodeURIComponent(ref)}`,
			inboxUrl: `${base}/inbox`,
			actor:
				r.actorName !== null && r.actorDisabledAt === null ? r.actorName : null,
			category: r.category,
		});
	}
	return out;
}

/** A notice as a list item: the task (linked) and who did what. */
export function noticeItem(n: NoticeLine, locale: Locale): MailListItem {
	const words = WORDS[locale];
	return {
		text: `${n.ref} · ${n.title}`,
		url: n.url,
		meta: `${n.actor ?? words.someone} ${words.verb[verbOf(n)]}`,
	};
}

/**
 * The message for a claimed `notice` row of the outbox, or `null` when nothing
 * is left to say (the row is then skipped). Ids of notices that no longer
 * exist are ignored. Issues the mail's unsubscribe link (outside any
 * transaction), for the kinds this mail carries.
 */
export async function renderNotice(
	ctx: Ctx,
	row: Pick<
		Extract<OutboxRow, { kind: "notice" }>,
		"userId" | "notificationIds"
	>,
): Promise<MailMessage | null> {
	const [person] = await ctx.db
		.select()
		.from(users)
		.where(eq(users.id, row.userId))
		.limit(1);
	if (
		person?.kind !== "person" ||
		person.email === null ||
		person.emailVerifiedAt === null ||
		person.disabledAt !== null ||
		row.notificationIds.length === 0
	)
		return null;
	const notices = (
		await liveNotices(ctx, person.id, row.notificationIds)
	).filter((n) => wantsMail(person, n.kind));
	const first = notices[0];
	if (!first) return null;

	const locale = mailLocale(person.locale);
	const words = WORDS[locale];
	const brand = await loadMailBrand(ctx, locale);
	const listed = notices.slice(0, NOTICE_MAIL_MAX_ITEMS);
	const rest = notices.length - listed.length;
	const items = listed.map((n) => noticeItem(n, locale));
	const body: MailBlock[] = [
		{ kind: "heading", text: words.heading },
		{ kind: "list", items },
		...(rest > 0
			? [{ kind: "paragraph" as const, text: words.more(rest) }]
			: []),
		{ kind: "button", text: words.inbox, url: first.inboxUrl },
	];

	const kinds = NOTIFICATION_KINDS.filter((k) =>
		notices.some((n) => n.kind === k),
	);
	const token = await issueUnsubscribe(ctx, person.id, kinds);
	const unsubscribeUrl = `${ctx.publicUrl}/unsubscribe/${token}`;
	const mail = await renderBrandedMail(
		ctx,
		"notice",
		brand,
		locale,
		body,
		{ unsubscribeUrl },
		// Built only for a module's template.
		() => ({
			items: JSON.stringify(items),
			more: String(rest),
			inboxUrl: first.inboxUrl,
			unsubscribeUrl,
		}),
	);
	return {
		to: person.email,
		subject:
			notices.length === 1
				? `${first.ref}: ${first.title}`
				: words.subjectMany(notices.length, brand.instanceName),
		...mail,
		headers: {
			"List-Unsubscribe": `<${ctx.publicUrl}/api/v1/unsubscribe/${token}>`,
			"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
		},
	};
}
