import type { Locale } from "@cactusdeck/pulso-shared";
import {
	and,
	asc,
	desc,
	eq,
	gte,
	inArray,
	isNotNull,
	isNull,
	lte,
	ne,
	or,
} from "drizzle-orm";
import type { Ctx, MailMessage } from "../ctx";
import {
	cycles,
	notifications,
	projects,
	statuses,
	subscriptions,
	taskAssignees,
	tasks,
	users,
	workspaces,
} from "../db/schema";
import { runTx } from "../db/tx";
import { mailLocale, mailReady, scrubMailError } from "./mail";
import { enqueueDigest, type OutboxRow } from "./mailOutbox";
import {
	loadMailBrand,
	type MailBlock,
	type MailListItem,
	renderBrandedMail,
} from "./mailTemplates";
import {
	liveNotices,
	type NoticeLine,
	noticeItem,
	projectReader,
} from "./noticeMail";
import { taskRef } from "./realtime";
import { issueUnsubscribe } from "./unsubscribe";

/**
 * The daily digest: once a day, at the hour each person chose in the
 * installation's time zone (`PULSO_TIMEZONE`), a mail with their unread
 * notices of the last 24 hours, their open tasks due today and overdue, and
 * the active cycles that end today in projects they follow or where they have
 * an open task. Only to verified addresses; never of an archived
 * project or one the person cannot read. An empty digest is not sent.
 *
 * The mail pass sweeps (`queueDigests`) with one indexed query; the day is
 * marked on the person (`digest_last_sent_on`) also when the digest was
 * empty, so it is built at most once per person and day. The outbox keeps the
 * day only: `renderDigest` builds the content again when it goes out.
 */

/** Items listed per section of the digest. */
export const DIGEST_MAX_ITEMS = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const OPEN_CATEGORIES = ["unstarted", "started"];
const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** An open task of mine with a due date, as the digest lists it. */
export type TaskLine = {
	id: string;
	ref: string;
	title: string;
	/** `YYYY-MM-DD`. */
	dueDate: string;
	url: string;
};

/** An active cycle that ends on the digest's day. */
export type CycleLine = {
	projectKey: string;
	projectName: string;
	number: number;
	/** `null`: shown as "Ciclo N". */
	name: string | null;
	endDate: string;
	url: string;
};

export type DigestContent = {
	unread: NoticeLine[];
	dueToday: TaskLine[];
	overdue: TaskLine[];
	cyclesEnding: CycleLine[];
};

/**
 * The calendar day (`YYYY-MM-DD`) and the hour (0–23) in an IANA zone at the
 * instant `now` (ms). `Intl` is part of the language: no Node, no DOM.
 */
export function zonedClock(
	timeZone: string,
	now: number,
): { day: string; hour: number } {
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		hourCycle: "h23",
	}).formatToParts(now);
	const part = (type: string) =>
		parts.find((p) => p.type === type)?.value ?? "";
	return {
		day: `${part("year")}-${part("month")}-${part("day")}`,
		hour: Number(part("hour")) % 24,
	};
}

/** Not processed on `day` yet (never, or on another day). */
const notDoneOn = (day: string) =>
	or(isNull(users.digestLastSentOn), ne(users.digestLastSentOn, day));

/**
 * The people whose digest is due at `now` in `timeZone`: digest on, their
 * hour reached, a verified address, an enabled account, and not processed
 * today. One query on the `(digest_enabled, digest_hour)` index.
 */
export async function dueDigests(
	ctx: Ctx,
	now: number,
	timeZone: string,
): Promise<string[]> {
	const { day, hour } = zonedClock(timeZone, now);
	const rows = await ctx.db
		.select({ id: users.id })
		.from(users)
		.where(
			and(
				eq(users.digestEnabled, true),
				lte(users.digestHour, hour),
				notDoneOn(day),
				eq(users.kind, "person"),
				isNotNull(users.email),
				isNotNull(users.emailVerifiedAt),
				isNull(users.disabledAt),
			),
		)
		.orderBy(asc(users.id));
	return rows.map((r) => r.id);
}

/**
 * The digest sweep of a mail pass: for each person due, marks the day and,
 * when the digest has something to say, queues it (both in one transaction,
 * so a second sweep the same day finds nothing). Returns how many were
 * queued. Without mail configured nothing is queued nor marked. A person
 * whose digest fails is skipped (a warning with their id, once a day) and the
 * sweep goes on with the next.
 */
export async function queueDigests(
	ctx: Ctx,
	now: number,
	timeZone: string,
): Promise<number> {
	if (!(await mailReady(ctx))) return 0;
	const { day } = zonedClock(timeZone, now);
	let queued = 0;
	for (const userId of await dueDigests(ctx, now, timeZone)) {
		try {
			if (await queueDigest(ctx, userId, day)) queued++;
		} catch (e) {
			// One person's failure must not hold back the people after them. Not
			// marked: tried again on the next pass, but said once a day.
			if (firstFailureToday(ctx, userId, day))
				ctx.log.warn(
					`Correo: no se pudo preparar el resumen diario de ${userId}: ${scrubMailError(e instanceof Error ? e.message : String(e))}`,
				);
		}
	}
	return queued;
}

/** Marks the day for one person and queues their digest if it says something. */
async function queueDigest(
	ctx: Ctx,
	userId: string,
	day: string,
): Promise<boolean> {
	const content = await buildDigest(ctx, userId, day);
	return runTx(ctx, async (tx) => {
		const [claimed] = await tx
			.update(users)
			.set({ digestLastSentOn: day })
			.where(
				and(
					eq(users.id, userId),
					eq(users.digestEnabled, true),
					notDoneOn(day),
				),
			)
			.returning({ id: users.id });
		if (!claimed || content === null) return false;
		await enqueueDigest(ctx, tx, userId, day);
		return true;
	});
}

/** The people whose digest failed on a day, per installation (in memory). */
const failedToday = new WeakMap<Ctx, { day: string; ids: Set<string> }>();

/** True the first time `userId`'s digest fails on `day`. */
function firstFailureToday(ctx: Ctx, userId: string, day: string): boolean {
	let seen = failedToday.get(ctx);
	if (!seen || seen.day !== day) {
		seen = { day, ids: new Set() };
		failedToday.set(ctx, seen);
	}
	if (seen.ids.has(userId)) return false;
	seen.ids.add(userId);
	return true;
}

/** My open tasks (assigned to me) due on or before `day`, that I may read. */
async function myDueTasks(
	ctx: Ctx,
	userId: string,
	day: string,
	canRead: ReturnType<typeof projectReader>,
): Promise<TaskLine[]> {
	const rows = await ctx.db
		.select({
			id: tasks.id,
			number: tasks.number,
			title: tasks.title,
			dueDate: tasks.dueDate,
			project: projects,
			slug: workspaces.slug,
		})
		.from(taskAssignees)
		.innerJoin(tasks, eq(tasks.id, taskAssignees.taskId))
		.innerJoin(projects, eq(projects.id, tasks.projectId))
		.innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
		.innerJoin(statuses, eq(statuses.id, tasks.statusId))
		.where(
			and(
				eq(taskAssignees.userId, userId),
				isNull(tasks.deletedAt),
				isNull(projects.archivedAt),
				inArray(statuses.category, OPEN_CATEGORIES),
				lte(tasks.dueDate, day),
			),
		)
		.orderBy(asc(tasks.dueDate), asc(projects.key), asc(tasks.number));
	const out: TaskLine[] = [];
	for (const r of rows) {
		if (r.dueDate === null || !(await canRead(r.project))) continue;
		const ref = taskRef(r, r.project);
		out.push({
			id: r.id,
			ref,
			title: r.title,
			dueDate: r.dueDate,
			url: `${ctx.publicUrl}/w/${encodeURIComponent(r.slug)}/t/${encodeURIComponent(ref)}`,
		});
	}
	return out;
}

/** Active cycles ending on `day` in projects I follow or where I have an open task. */
async function cyclesEndingOn(
	ctx: Ctx,
	userId: string,
	day: string,
	canRead: ReturnType<typeof projectReader>,
): Promise<CycleLine[]> {
	const followed = ctx.db
		.select({ id: subscriptions.targetId })
		.from(subscriptions)
		.where(
			and(
				eq(subscriptions.userId, userId),
				eq(subscriptions.targetType, "project"),
				eq(subscriptions.state, "following"),
			),
		);
	// In any cycle or none: an open task of mine makes the project mine.
	const withMyOpenTasks = ctx.db
		.select({ id: tasks.projectId })
		.from(taskAssignees)
		.innerJoin(tasks, eq(tasks.id, taskAssignees.taskId))
		.innerJoin(statuses, eq(statuses.id, tasks.statusId))
		.where(
			and(
				eq(taskAssignees.userId, userId),
				isNull(tasks.deletedAt),
				inArray(statuses.category, OPEN_CATEGORIES),
			),
		);
	const rows = await ctx.db
		.select({ cycle: cycles, project: projects, slug: workspaces.slug })
		.from(cycles)
		.innerJoin(projects, eq(projects.id, cycles.projectId))
		.innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
		.where(
			and(
				eq(cycles.endDate, day),
				lte(cycles.startDate, day),
				isNull(cycles.closedAt),
				isNull(projects.archivedAt),
				or(
					inArray(cycles.projectId, followed),
					inArray(cycles.projectId, withMyOpenTasks),
				),
			),
		)
		.orderBy(asc(projects.name), asc(projects.key), asc(cycles.number));
	const out: CycleLine[] = [];
	for (const { cycle, project, slug } of rows) {
		if (!(await canRead(project))) continue;
		out.push({
			projectKey: project.key,
			projectName: project.name,
			number: cycle.number,
			name: cycle.name,
			endDate: cycle.endDate,
			url: `${ctx.publicUrl}/w/${encodeURIComponent(slug)}/p/${encodeURIComponent(project.key)}/cycles/${cycle.number}`,
		});
	}
	return out;
}

/**
 * What the digest of `day` (the installation's `YYYY-MM-DD`) says to a
 * person, read now; `null` when every list is empty. At most 20 per list.
 */
export async function buildDigest(
	ctx: Ctx,
	userId: string,
	day: string,
): Promise<DigestContent | null> {
	const recent = await ctx.db
		.select({ id: notifications.id })
		.from(notifications)
		.where(
			and(
				eq(notifications.userId, userId),
				isNull(notifications.readAt),
				gte(notifications.createdAt, ctx.now() - DAY_MS),
			),
		)
		.orderBy(desc(notifications.id));
	const unread = await liveNotices(
		ctx,
		userId,
		recent.map((r) => r.id),
		{ activeProjectsOnly: true },
	);
	const canRead = projectReader(ctx, userId);
	const due = await myDueTasks(ctx, userId, day, canRead);
	const cyclesEnding = await cyclesEndingOn(ctx, userId, day, canRead);
	const content: DigestContent = {
		unread: unread.slice(0, DIGEST_MAX_ITEMS),
		dueToday: due.filter((t) => t.dueDate === day).slice(0, DIGEST_MAX_ITEMS),
		overdue: due.filter((t) => t.dueDate < day).slice(0, DIGEST_MAX_ITEMS),
		cyclesEnding: cyclesEnding.slice(0, DIGEST_MAX_ITEMS),
	};
	const empty =
		content.unread.length === 0 &&
		content.dueToday.length === 0 &&
		content.overdue.length === 0 &&
		content.cyclesEnding.length === 0;
	return empty ? null : content;
}

type Words = {
	subject: (day: string) => string;
	heading: string;
	unread: string;
	dueToday: string;
	overdue: string;
	wasDue: (day: string) => string;
	cyclesEnding: string;
	cycle: (n: number) => string;
	open: (place: string) => string;
};

const WORDS: Record<Locale, Words> = {
	es: {
		subject: (day) => `Tu resumen diario · ${day}`,
		heading: "Tu resumen del día",
		unread: "Avisos sin leer (últimas 24 h)",
		dueToday: "Vencen hoy",
		overdue: "Vencidas",
		wasDue: (day) => `Vencía el ${day}`,
		cyclesEnding: "Ciclos que terminan hoy",
		cycle: (n) => `Ciclo ${n}`,
		open: (place) => `Abrir ${place}`,
	},
	en: {
		subject: (day) => `Your daily digest · ${day}`,
		heading: "Your day at a glance",
		unread: "Unread notifications (last 24 h)",
		dueToday: "Due today",
		overdue: "Overdue",
		wasDue: (day) => `Was due ${day}`,
		cyclesEnding: "Cycles ending today",
		cycle: (n) => `Cycle ${n}`,
		open: (place) => `Open ${place}`,
	},
};

const taskItem = (t: TaskLine): MailListItem => ({
	text: `${t.ref} · ${t.title}`,
	url: t.url,
});

/**
 * The message for a claimed `digest` row of the outbox, or `null` when there
 * is nothing to send (the row is then skipped): the person turned the digest
 * off, is disabled or unverified, or every list is empty by now. Issues the
 * mail's unsubscribe link, which turns off the digest only (outside any
 * transaction).
 */
export async function renderDigest(
	ctx: Ctx,
	row: Pick<Extract<OutboxRow, { kind: "digest" }>, "userId" | "day">,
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
		!person.digestEnabled ||
		!CALENDAR_DAY.test(row.day)
	)
		return null;
	const content = await buildDigest(ctx, person.id, row.day);
	if (content === null) return null;

	const locale = mailLocale(person.locale);
	const words = WORDS[locale];
	const brand = await loadMailBrand(ctx, locale);
	const section = (title: string, items: MailListItem[]): MailBlock[] =>
		items.length === 0
			? []
			: [
					{ kind: "paragraph", text: title },
					{ kind: "list", items },
				];
	const unread = content.unread.map((n) => noticeItem(n, locale));
	const dueToday = content.dueToday.map(taskItem);
	const overdue = content.overdue.map((t) => ({
		...taskItem(t),
		meta: words.wasDue(t.dueDate),
	}));
	const cyclesEnding = content.cyclesEnding.map((c) => ({
		text: `${c.projectName} · ${c.name ?? words.cycle(c.number)}`,
		url: c.url,
	}));
	const body: MailBlock[] = [
		{ kind: "heading", text: words.heading },
		...section(words.unread, unread),
		...section(words.dueToday, dueToday),
		...section(words.overdue, overdue),
		...section(words.cyclesEnding, cyclesEnding),
		{
			kind: "button",
			text: words.open(brand.instanceName),
			url: ctx.publicUrl,
		},
	];

	const token = await issueUnsubscribe(ctx, person.id, "digest");
	const unsubscribeUrl = `${ctx.publicUrl}/unsubscribe/${token}`;
	const mail = await renderBrandedMail(
		ctx,
		"digest",
		brand,
		locale,
		body,
		{ unsubscribeUrl },
		// Built only for a module's template.
		() => ({
			day: row.day,
			unread: JSON.stringify(unread),
			dueToday: JSON.stringify(dueToday),
			overdue: JSON.stringify(overdue),
			cyclesEnding: JSON.stringify(cyclesEnding),
			unsubscribeUrl,
		}),
	);
	return {
		to: person.email,
		subject: words.subject(row.day),
		...mail,
		headers: {
			"List-Unsubscribe": `<${ctx.publicUrl}/api/v1/unsubscribe/${token}>`,
			"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
		},
	};
}
