import {
	type ActivityItemDTO,
	ActivityQuery,
	type CommentDTO,
	CreateCommentInput,
	extractMentionIds,
	MAX_MENTIONS_PER_COMMENT,
	type ProjectDTO,
	REACTIONS,
	ReactionEmoji,
	type TaskSummaryDTO,
	UpdateCommentInput,
} from "@ocicat/shared";
import { delay, HttpResponse, http } from "msw";
import type { FakeDb } from "./handlers";
import { autoFollow } from "./subscriptionHandlers";
import type { TaskHandlerHelpers } from "./taskHandlers";

const BASE = "/api/v1";

export type ActivityHandlerHelpers = TaskHandlerHelpers & {
	canReadAs(project: ProjectDTO, userId: string): boolean;
};

const encodeCursor = (t: number, id: string) =>
	btoa(JSON.stringify({ t, id }))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");

function decodeCursor(cursor: string): { t: number; id: string } | null {
	try {
		const parsed: unknown = JSON.parse(
			atob(cursor.replace(/-/g, "+").replace(/_/g, "/")),
		);
		const p = parsed as { t?: unknown; id?: unknown };
		return typeof p.t === "number" && typeof p.id === "string"
			? { t: p.t, id: p.id }
			: null;
	} catch {
		return null;
	}
}

/** Newest first: later instant, then later id. */
const newerFirst = (
	a: { createdAt: number; id: string },
	b: { createdAt: number; id: string },
) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

/** Comments, reactions and history, as `apps/server/src/http/routes/{comments,tasks}.ts` answer them. */
export function activityHandlers(db: FakeDb, h: ActivityHandlerHelpers) {
	const { err } = h;
	const taskOf = (id: unknown): TaskSummaryDTO | undefined =>
		db.tasks.find((x) => x.id === id);
	const projectOf = (task: TaskSummaryDTO) =>
		db.projects.find((p) => p.id === task.projectId);
	const notFoundTask = () => err(404, "not_found", "No encontramos esa tarea");
	const notFoundComment = () =>
		err(404, "not_found", "No encontramos ese comentario");

	/** `loadTaskFor`: 404 for whoever cannot read it; commenting also needs an unarchived project. */
	const loadTask = (
		task: TaskSummaryDTO | undefined,
		opts: { comment?: boolean } = {},
	): { task: TaskSummaryDTO; project: ProjectDTO } | { reply: Response } => {
		const project = task && projectOf(task);
		if (!task || !project || !h.canRead(project))
			return { reply: notFoundTask() };
		if (opts.comment && !h.canComment(project)) return { reply: h.forbidden() };
		if (opts.comment && project.archivedAt !== null)
			return { reply: err(409, "conflict", "El proyecto está archivado") };
		return { task, project };
	};
	const loadComment = (id: unknown) => {
		const comment = db.comments.find((c) => c.id === id);
		if (!comment) return { reply: notFoundComment() };
		const found = loadTask(taskOf(comment.taskId), { comment: true });
		if ("reply" in found)
			return {
				reply: found.reply.status === 404 ? notFoundComment() : found.reply,
			};
		return { comment, ...found };
	};

	const parseBody = (
		schema: typeof CreateCommentInput | typeof UpdateCommentInput,
		raw: unknown,
	) => {
		const result = schema.safeParse(raw);
		if (result.success) return { body: result.data.body };
		return {
			reply: err(
				422,
				"validation",
				`Valor no válido en «body»: ${result.error.issues[0]?.message ?? ""}`,
				{ field: "body" },
			),
		};
	};
	/** Like the server: at most 50 distinct mentions; mentions the comment already had are not checked again. */
	const badMentions = (
		project: ProjectDTO,
		body: string,
		stored: readonly string[] = [],
	) => {
		const ids = extractMentionIds(body);
		if (ids.length > MAX_MENTIONS_PER_COMMENT)
			return err(
				422,
				"validation",
				`Un comentario admite como máximo ${MAX_MENTIONS_PER_COMMENT} menciones distintas`,
				{ field: "body", limit: MAX_MENTIONS_PER_COMMENT },
			);
		const invalid = ids.filter(
			(id) => !stored.includes(id) && !h.canReadAs(project, id),
		);
		return invalid.length > 0
			? err(
					422,
					"validation",
					"Solo puedes mencionar a personas con acceso a este proyecto",
					{ field: "body", invalidMentions: invalid },
				)
			: null;
	};

	const setComment = (next: CommentDTO) => {
		db.comments = db.comments.map((c) => (c.id === next.id ? next : c));
		return next;
	};

	return [
		http.get(`${BASE}/tasks/:id/activity`, async ({ request, params }) => {
			const url = new URL(request.url);
			db.reads.push(`/tasks/${params.id}/activity${url.search}`);
			if (!h.me()) return h.unauth();
			const query = ActivityQuery.safeParse(
				Object.fromEntries(url.searchParams),
			);
			if (!query.success) {
				const field = query.error.issues[0]?.path.join(".") ?? "";
				return err(422, "validation", `Valor no válido en «${field}»`, {
					field,
				});
			}
			const found = loadTask(taskOf(params.id));
			if ("reply" in found) return found.reply;
			const bad = h.failure("GET", `/tasks/${found.task.id}/activity`);
			if (bad) return bad;
			const rawCursor = query.data.cursor;
			const cursor = rawCursor === undefined ? null : decodeCursor(rawCursor);
			if (rawCursor !== undefined && !cursor)
				return err(422, "validation", "El cursor no es válido", {
					field: "cursor",
				});
			if (db.latency > 0) await delay(db.latency);
			const only = query.data.type;
			const merged = [
				...db.events
					.filter((e) => only !== "comment" && e.taskId === found.task.id)
					.map((event) => ({ row: event, item: { type: "event", event } })),
				...db.comments
					.filter((c) => only !== "event" && c.taskId === found.task.id)
					.map((comment) => ({
						row: comment,
						item: { type: "comment", comment },
					})),
			]
				.sort((a, b) => newerFirst(a.row, b.row))
				.filter(
					({ row }) =>
						!cursor ||
						row.createdAt < cursor.t ||
						(row.createdAt === cursor.t && row.id < cursor.id),
				);
			const page = merged.slice(0, query.data.limit);
			const last = page.at(-1);
			return HttpResponse.json({
				items: page.map((m) => m.item) as ActivityItemDTO[],
				nextCursor:
					merged.length > query.data.limit && last
						? encodeCursor(last.row.createdAt, last.row.id)
						: null,
			});
		}),

		http.post(`${BASE}/tasks/:id/comments`, async ({ request, params }) => {
			const raw = await h.rec("POST", request);
			if (!h.me()) return h.unauth();
			const parsed = parseBody(CreateCommentInput, raw);
			if ("reply" in parsed) return parsed.reply;
			const found = loadTask(taskOf(params.id), { comment: true });
			if ("reply" in found) return found.reply;
			const mentions = badMentions(found.project, parsed.body);
			if (mentions) return mentions;
			const bad = h.failure("POST", `/tasks/${found.task.id}/comments`);
			if (bad) return bad;
			if (db.latency > 0) await delay(db.latency);
			const comment: CommentDTO = {
				id: `c${String(db.nextId++).padStart(6, "0")}`,
				taskId: found.task.id,
				authorId: db.session,
				body: parsed.body,
				createdAt: Date.now(),
				editedAt: null,
				mentionIds: extractMentionIds(parsed.body),
				reactions: [],
			};
			db.comments.push(comment);
			// The server's `autoFollow`: the author and who they mention follow the task.
			autoFollow(db, [comment.authorId, ...comment.mentionIds], found.task.id);
			return HttpResponse.json(comment, { status: 201 });
		}),

		http.patch(`${BASE}/comments/:id`, async ({ request, params }) => {
			const raw = await h.rec("PATCH", request);
			if (!h.me()) return h.unauth();
			const parsed = parseBody(UpdateCommentInput, raw);
			if ("reply" in parsed) return parsed.reply;
			const found = loadComment(params.id);
			if ("reply" in found) return found.reply;
			if (found.comment.authorId !== db.session)
				return err(
					403,
					"forbidden",
					"Solo quien escribió el comentario puede editarlo",
				);
			const mentions = badMentions(
				found.project,
				parsed.body,
				found.comment.mentionIds,
			);
			if (mentions) return mentions;
			const bad = h.failure("PATCH", `/comments/${found.comment.id}`);
			if (bad) return bad;
			if (db.latency > 0) await delay(db.latency);
			const mentionIds = extractMentionIds(parsed.body);
			// Who is newly mentioned follows the task.
			autoFollow(
				db,
				mentionIds.filter((x) => !found.comment.mentionIds.includes(x)),
				found.comment.taskId,
			);
			return HttpResponse.json(
				setComment({
					...found.comment,
					body: parsed.body,
					editedAt: Date.now(),
					mentionIds,
				}),
			);
		}),

		http.delete(`${BASE}/comments/:id`, async ({ request, params }) => {
			await h.rec("DELETE", request);
			if (!h.me()) return h.unauth();
			const found = loadComment(params.id);
			if ("reply" in found) return found.reply;
			const own = found.comment.authorId === db.session;
			if (!own && h.roleIn(found.project.workspaceId) !== "admin")
				return err(
					403,
					"forbidden",
					"Solo quien escribió el comentario o quien administra el espacio puede borrarlo",
				);
			const bad = h.failure("DELETE", `/comments/${found.comment.id}`);
			if (bad) return bad;
			if (db.latency > 0) await delay(db.latency);
			db.comments = db.comments.filter((c) => c.id !== found.comment.id);
			return new HttpResponse(null, { status: 204 });
		}),

		...(["put", "delete"] as const).map((method) =>
			http[method](
				`${BASE}/comments/:id/reactions/:reaction`,
				async ({ request, params }) => {
					await h.rec(method.toUpperCase(), request);
					if (!h.me()) return h.unauth();
					// The route validates the parameter before the service looks anything up.
					const reaction = ReactionEmoji.safeParse(params.reaction);
					if (!reaction.success)
						return err(422, "validation", "Valor no válido en «reaction»", {
							field: "reaction",
							valid: REACTIONS,
						});
					const found = loadComment(params.id);
					if ("reply" in found) return found.reply;
					const bad = h.failure(
						method.toUpperCase(),
						`/comments/${found.comment.id}/reactions/${encodeURIComponent(reaction.data)}`,
					);
					if (bad) return bad;
					if (db.latency > 0) await delay(db.latency);
					const me = db.session as string;
					const list = found.comment.reactions.map((r) => ({
						reaction: r.reaction,
						userIds: [...r.userIds],
					}));
					const row = list.find((r) => r.reaction === reaction.data);
					if (method === "put") {
						if (!row) list.push({ reaction: reaction.data, userIds: [me] });
						else if (!row.userIds.includes(me)) row.userIds.push(me);
					} else if (row) {
						row.userIds = row.userIds.filter((u) => u !== me);
					}
					const ordered = REACTIONS.flatMap((name) => {
						const found = list.find((r) => r.reaction === name);
						return found && found.userIds.length > 0 ? [found] : [];
					});
					return HttpResponse.json(
						setComment({ ...found.comment, reactions: ordered }),
					);
				},
			),
		),
	];
}
