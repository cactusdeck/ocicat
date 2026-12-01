import type {
	AgentSessionDTO,
	TaskEventDTO,
	TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import {
	UNDO_SESSION_MAX,
	UNDOABLE_EVENT_KINDS,
} from "@cactusdeck/pulso-shared";
import { HttpResponse, http } from "msw";
import type { FakeDb } from "./handlers";
import type { TaskHandlerHelpers } from "./taskHandlers";

const BASE = "/api/v1";

export type FakeUndoReason = "changed_since" | "not_undoable" | "forbidden";

/**
 * The fake of `apps/server/src/http/routes/agents.ts` (undo of one event, list and undo of agent
 * sessions) and core's `undo.ts`/`agentSessions.ts`. Whether "the value is still the one the event
 * left" cannot be known here, so a test says it with `db.undoBlocked[eventId]`.
 */
export function undoHandlers(db: FakeDb, h: TaskHandlerHelpers) {
	const { err } = h;
	const taskOf = (id: string): TaskSummaryDTO | undefined =>
		db.tasks.find((t) => t.id === id);
	const workspaceOf = (event: TaskEventDTO) => {
		const task = taskOf(event.taskId);
		return db.projects.find((p) => p.id === task?.projectId)?.workspaceId;
	};
	const isUndoOf = (e: TaskEventDTO) => "undoOf" in e.data;
	/** Only a change made with a token, and not the undo of another one. */
	const madeByToken = (e: TaskEventDTO) =>
		(e.via === "mcp" || e.via === "api") && !isUndoOf(e);

	/**
	 * `undoableOrigin` in core: a change made with a token, a move GitHub made (the system actor
	 * named "GitHub") or a change of a system run (the system actor with a run id, stored as the
	 * session); never the undo of another one.
	 */
	const undoableOrigin = (e: TaskEventDTO) =>
		madeByToken(e) ||
		(e.via === "system" &&
			(e.clientName === "GitHub" || e.agentSessionId != null) &&
			!isUndoOf(e));

	/** What undoing one event answers (and does, when it can). */
	const attempt = (
		event: TaskEventDTO,
		me: string,
	): { ok: true } | { ok: false; reason: FakeUndoReason } => {
		const wsId = workspaceOf(event);
		const allowed =
			event.actorId === me ||
			(wsId !== undefined && h.roleIn(wsId) === "admin");
		if (!allowed) return { ok: false, reason: "forbidden" };
		if (
			!undoableOrigin(event) ||
			event.undoneAt != null ||
			!(UNDOABLE_EVENT_KINDS as readonly string[]).includes(event.kind)
		)
			return { ok: false, reason: "not_undoable" };
		const blocked = db.undoBlocked[event.id];
		if (blocked) return { ok: false, reason: blocked };
		event.undoneAt = Date.now();
		return { ok: true };
	};

	return [
		http.post(`${BASE}/events/:id/undo`, async ({ request, params }) => {
			await h.rec("POST", request);
			const me = h.me() as { id: string } | null;
			if (!me) return h.unauth();
			const event = db.events.find((e) => e.id === params.id);
			const task = event && taskOf(event.taskId);
			const project = task && db.projects.find((p) => p.id === task.projectId);
			if (!event || !project || !h.canRead(project))
				return err(404, "not_found", "No encontramos ese cambio");
			const bad = h.failure("POST", `/events/${event.id}/undo`);
			if (bad) return bad;
			const result = attempt(event, me.id);
			return HttpResponse.json(
				result.ok ? { undone: true } : { undone: false, reason: result.reason },
			);
		}),

		http.get(`${BASE}/workspaces/:ws/agent-sessions`, ({ params }) => {
			const me = h.me() as { id: string } | null;
			if (!me) return h.unauth();
			const ws = h.ws(params.ws);
			const role = ws ? h.roleIn(ws.id) : undefined;
			if (!ws || !role)
				return err(404, "not_found", "No encontramos ese espacio de trabajo");
			const all = role === "admin";
			const inScope = db.events.filter(
				(e) =>
					e.agentSessionId != null &&
					// A system run (no person) is not an agent session.
					e.actorId != null &&
					!isUndoOf(e) &&
					workspaceOf(e) === ws.id &&
					(all || e.actorId === me.id),
			);
			const groups = new Map<string, TaskEventDTO[]>();
			for (const e of inScope)
				groups.set(e.agentSessionId ?? "", [
					...(groups.get(e.agentSessionId ?? "") ?? []),
					e,
				]);
			const sessions: AgentSessionDTO[] = [...groups.entries()]
				.map(([id, events]) => {
					const times = events.map((e) => e.createdAt);
					const first = events[0];
					const undone = events.every((e) => e.undoneAt != null);
					return {
						id,
						userId: first?.actorId ?? "",
						tokenId: null,
						tokenName: first?.tokenName ?? null,
						clientName: first?.clientName ?? null,
						startedAt: Math.min(...times),
						lastSeenAt: Math.max(...times),
						changes: events.length,
						pending: events.filter(
							(e) =>
								e.undoneAt == null &&
								madeByToken(e) &&
								(UNDOABLE_EVENT_KINDS as readonly string[]).includes(e.kind),
						).length,
						undoneAt: undone
							? Math.max(...events.map((e) => e.undoneAt ?? 0))
							: null,
					};
				})
				.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
			return HttpResponse.json(sessions);
		}),

		http.post(
			`${BASE}/workspaces/:ws/agent-sessions/:sid/undo`,
			async ({ request, params }) => {
				await h.rec("POST", request);
				const me = h.me() as { id: string } | null;
				if (!me) return h.unauth();
				const ws = h.ws(params.ws);
				const events = db.events
					.filter(
						(e) =>
							e.agentSessionId === params.sid &&
							!isUndoOf(e) &&
							workspaceOf(e) === ws?.id,
					)
					.sort((a, b) => b.createdAt - a.createdAt);
				const owner = events.at(-1)?.actorId;
				if (
					!ws ||
					events.length === 0 ||
					(owner !== me.id && h.roleIn(ws.id) !== "admin")
				)
					return err(404, "not_found", "No encontramos esa sesión");
				const bad = h.failure(
					"POST",
					`/workspaces/${ws.id}/agent-sessions/${String(params.sid)}/undo`,
				);
				if (bad) return bad;
				// The cap counts what would be undone, as the server does (`undoableSessionEvents`).
				const pending = events.filter(
					(e) =>
						e.undoneAt == null &&
						undoableOrigin(e) &&
						(UNDOABLE_EVENT_KINDS as readonly string[]).includes(e.kind),
				);
				if (pending.length > UNDO_SESSION_MAX)
					return err(
						422,
						"validation",
						`La sesión tiene más de ${UNDO_SESSION_MAX} cambios; deshaz por evento (eventId)`,
						{ field: "sessionId", max: UNDO_SESSION_MAX },
					);
				let undone = 0;
				const skipped: { eventId: string; reason: FakeUndoReason }[] = [];
				for (const e of pending) {
					const result = attempt(e, me.id);
					if (result.ok) undone += 1;
					else skipped.push({ eventId: e.id, reason: result.reason });
				}
				return HttpResponse.json({ undone, skipped });
			},
		),
	];
}
