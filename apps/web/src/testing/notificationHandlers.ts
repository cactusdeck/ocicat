import {
	ListNotificationsQuery,
	MarkNotificationsInput,
	type NotificationDTO,
	type NotificationKind,
	type NotificationPageDTO,
	type ProjectDTO,
} from "@cactusdeck/pulso-shared";
import { HttpResponse, http } from "msw";
import type { FakeDb } from "./handlers";
import type { TaskHandlerHelpers } from "./taskHandlers";

const BASE = "/api/v1";

/** A notice as the server stores it: ids of what it points at; the DTO is built when it is served. */
export interface FakeNotice {
	/** Ordered text id: newer ids sort later. */
	id: string;
	userId: string;
	workspaceId: string;
	kind: NotificationKind;
	taskId: string;
	/** Null when the author was deleted or disabled. */
	actorId: string | null;
	commentId: string | null;
	createdAt: number;
	readAt: number | null;
}

export type NotificationHandlerHelpers = TaskHandlerHelpers & {
	canReadAs(project: ProjectDTO, userId: string): boolean;
};

const encodeCursor = (id: string) =>
	btoa(id).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const decodeCursor = (cursor: string): string | null => {
	try {
		return atob(cursor.replace(/-/g, "+").replace(/_/g, "/"));
	} catch {
		return null;
	}
};

/** The fake of the inbox routes, copied from `apps/server/src/http/routes/notifications.ts` and core's `notifications.ts`. */
export function notificationHandlers(
	db: FakeDb,
	h: NotificationHandlerHelpers,
) {
	const { err } = h;
	const meId = () => (h.me() as { id: string } | null)?.id ?? null;
	const validation = (field: string) =>
		err(422, "validation", "Revisa los datos", { field });

	/** 401 without a session, 404 for an unknown space or a person who is not in it (even an installation admin). */
	const gate = (
		ref: string | readonly string[] | undefined,
	): { wsId: string; userId: string } | { reply: Response } => {
		const userId = meId();
		if (!userId) return { reply: h.unauth() };
		const workspace = h.ws(ref);
		const isMember = workspace
			? db.members[workspace.id]?.some((m) => m.user.id === userId)
			: false;
		if (!workspace || !isMember)
			return { reply: err(404, "not_found", "No encontramos ese espacio") };
		return { wsId: workspace.id, userId };
	};

	/** Like core: the category of the task's status now, only when it is done or canceled. */
	const statusCategoryOf = (statusId: string) => {
		const c = db.statuses.find((x) => x.id === statusId)?.category;
		return c === "done" || c === "canceled" ? c : null;
	};

	/** What the signed-in person may see of a notice: a task they can no longer read comes without task, author or comment. */
	const toDto = (n: FakeNotice): NotificationDTO => {
		const task = db.tasks.find((x) => x.id === n.taskId);
		const project = task && db.projects.find((p) => p.id === task.projectId);
		const visible = Boolean(task && project && h.canRead(project));
		const author = visible
			? db.users.find((u) => u.id === n.actorId && !u.disabled)
			: undefined;
		return {
			id: n.id,
			kind: n.kind,
			workspaceId: n.workspaceId,
			task:
				visible && task && project
					? {
							id: task.id,
							ref: task.ref,
							title: task.title,
							statusCategory: statusCategoryOf(task.statusId),
							project: {
								id: project.id,
								key: project.key,
								name: project.name,
								color: project.color,
								icon: project.icon,
							},
						}
					: null,
			actor: author
				? { id: author.id, name: author.name, avatarUrl: author.avatarUrl }
				: null,
			commentId: visible ? n.commentId : null,
			createdAt: n.createdAt,
			readAt: n.readAt,
		};
	};
	const mine = (wsId: string, userId: string) =>
		db.notices
			.filter((n) => n.workspaceId === wsId && n.userId === userId)
			.sort((a, b) => (a.id < b.id ? 1 : -1))
			.map(toDto);
	/** Only unread notices of tasks the person can still read count (the list with `unread=1` shows exactly those). */
	const unreadOf = (wsId: string, userId: string) =>
		mine(wsId, userId).filter((n) => n.readAt === null && n.task !== null)
			.length;

	return [
		http.get(`${BASE}/workspaces/:ws/notifications`, ({ params, request }) => {
			const g = gate(params.ws);
			if ("reply" in g) return g.reply;
			db.reads.push(new URL(request.url).pathname.slice(BASE.length));
			const bad = h.failure("GET", `/workspaces/${g.wsId}/notifications`);
			if (bad) return bad;
			const q = Object.fromEntries(new URL(request.url).searchParams);
			const parsed = ListNotificationsQuery.safeParse(q);
			if (!parsed.success)
				return validation(String(parsed.error.issues[0]?.path[0] ?? ""));
			const { unread, cursor, limit } = parsed.data;
			let items = mine(g.wsId, g.userId);
			if (unread === true)
				items = items.filter((n) => n.readAt === null && n.task !== null);
			if (cursor !== undefined) {
				const after = decodeCursor(cursor);
				if (after === null) return validation("cursor");
				items = items.filter((n) => n.id < after);
			}
			const page = items.slice(0, limit);
			const last = page[page.length - 1];
			const body: NotificationPageDTO = {
				items: page,
				unread: unreadOf(g.wsId, g.userId),
				nextCursor:
					items.length > limit && last !== undefined
						? encodeCursor(last.id)
						: null,
			};
			return HttpResponse.json(body);
		}),
		http.get(
			`${BASE}/workspaces/:ws/notifications/unread`,
			({ params, request }) => {
				const g = gate(params.ws);
				if ("reply" in g) return g.reply;
				db.reads.push(new URL(request.url).pathname.slice(BASE.length));
				const bad = h.failure(
					"GET",
					`/workspaces/${g.wsId}/notifications/unread`,
				);
				if (bad) return bad;
				return HttpResponse.json({ unread: unreadOf(g.wsId, g.userId) });
			},
		),
		http.post(
			`${BASE}/workspaces/:ws/notifications/read`,
			async ({ params, request }) => {
				const g = gate(params.ws);
				if ("reply" in g) return g.reply;
				const body = await h.rec("POST", request);
				const bad = h.failure(
					"POST",
					`/workspaces/${g.wsId}/notifications/read`,
				);
				if (bad) return bad;
				const parsed = MarkNotificationsInput.safeParse(body);
				if (!parsed.success) return validation("");
				const now = Date.now();
				for (const n of db.notices) {
					if (n.workspaceId !== g.wsId || n.userId !== g.userId) continue;
					// Other people's ids are ignored by the filter above; already-read ones keep their first instant.
					if ("all" in parsed.data || parsed.data.ids.includes(n.id))
						n.readAt ??= now;
				}
				return HttpResponse.json({ unread: unreadOf(g.wsId, g.userId) });
			},
		),
	];
}
