import type {
	ProjectDTO,
	SubscriptionState,
	TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import { delay, HttpResponse, http } from "msw";
import type { FakeDb } from "./handlers";

const BASE = "/api/v1";

/** One row of the server's `subscriptions` table. */
export interface FakeSubscription {
	userId: string;
	targetType: "task" | "project";
	targetId: string;
	state: "following" | "muted";
}

export interface SubscriptionHandlerHelpers {
	err(
		status: number,
		code: string,
		message: string,
		details?: unknown,
	): Response;
	rec(
		method: string,
		request: Request,
	): Promise<Record<string, unknown> | undefined>;
	failure(method: string, path: string): Response | null;
	me(): { id: string } | null;
	unauth(): Response;
	canRead(project: ProjectDTO): boolean;
}

const rowOf = (
	db: FakeDb,
	userId: string,
	targetType: FakeSubscription["targetType"],
	targetId: string,
) =>
	db.subscriptions.find(
		(s) =>
			s.userId === userId &&
			s.targetType === targetType &&
			s.targetId === targetId,
	);

/**
 * The server's `followsTask`: the person's row says so (`following` or `muted`); without a row,
 * being its creator or an assignee is following.
 */
export function followsTask(
	db: FakeDb,
	task: TaskSummaryDTO,
	createdBy: string | null,
): boolean {
	const userId = db.session;
	if (userId === null) return false;
	const row = rowOf(db, userId, "task", task.id);
	if (row) return row.state === "following";
	return createdBy === userId || task.assigneeIds.includes(userId);
}

/** The server's `followsProject`: only a row says so. */
export function followsProject(db: FakeDb, projectId: string): boolean {
	const userId = db.session;
	if (userId === null) return false;
	return rowOf(db, userId, "project", projectId)?.state === "following";
}

/**
 * The server's `autoFollow`: who creates a task, is assigned, comments or is mentioned is left
 * following it; a row already there (`following` or `muted`) is kept.
 */
export function autoFollow(
	db: FakeDb,
	userIds: (string | null | undefined)[],
	taskId: string,
): void {
	for (const userId of new Set(userIds)) {
		if (typeof userId !== "string" || rowOf(db, userId, "task", taskId))
			continue;
		db.subscriptions.push({
			userId,
			targetType: "task",
			targetId: taskId,
			state: "following",
		});
	}
}

/**
 * `PUT|DELETE /tasks/:id/subscription` and `/projects/:id/subscription`, as
 * `apps/server/src/http/routes/subscriptions.ts` answers them: session (401), then who can read
 * the task or project (404, the same body as one that does not exist; guests and archived
 * projects included: following is reading). PUT follows; DELETE leaves a task `muted` and
 * removes a project's row. The answer is `{ state }`.
 */
export function subscriptionHandlers(
	db: FakeDb,
	h: SubscriptionHandlerHelpers,
) {
	const set = async (
		request: Request,
		targetType: FakeSubscription["targetType"],
		id: string,
		follow: boolean,
	) => {
		const method = follow ? "PUT" : "DELETE";
		await h.rec(method, request);
		const user = h.me();
		if (!user) return h.unauth();
		const projectId =
			targetType === "task" ? db.tasks.find((t) => t.id === id)?.projectId : id;
		const project = db.projects.find((p) => p.id === projectId);
		if (!project || !h.canRead(project))
			return targetType === "task"
				? h.err(404, "not_found", "No encontramos esa tarea")
				: h.err(404, "not_found", "No encontramos ese proyecto");
		const bad = h.failure(method, `/${targetType}s/${id}/subscription`);
		if (bad) return bad;
		if (db.latency > 0) await delay(db.latency);
		const existing = rowOf(db, user.id, targetType, id);
		let state: SubscriptionState;
		if (targetType === "project" && !follow) {
			db.subscriptions = db.subscriptions.filter((s) => s !== existing);
			state = "none";
		} else {
			state = follow ? "following" : "muted";
			if (existing) existing.state = state;
			else
				db.subscriptions.push({
					userId: user.id,
					targetType,
					targetId: id,
					state,
				});
		}
		return HttpResponse.json({ state });
	};
	return [
		http.put(`${BASE}/tasks/:id/subscription`, ({ request, params }) =>
			set(request, "task", String(params.id), true),
		),
		http.delete(`${BASE}/tasks/:id/subscription`, ({ request, params }) =>
			set(request, "task", String(params.id), false),
		),
		http.put(`${BASE}/projects/:id/subscription`, ({ request, params }) =>
			set(request, "project", String(params.id), true),
		),
		http.delete(`${BASE}/projects/:id/subscription`, ({ request, params }) =>
			set(request, "project", String(params.id), false),
		),
	];
}
