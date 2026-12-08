import type {
	AttachmentDTO,
	ProjectDTO,
	RelationType,
	TaskDetailDTO,
	TaskRefDTO,
	TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import {
	STATUS_CATEGORIES,
	TASK_TYPES,
	type TaskType,
} from "@cactusdeck/pulso-shared";
import { delay, HttpResponse, http } from "msw";
import { cycleProblem } from "./cycleHandlers";
import {
	planFieldValues,
	valuesOfTask,
	writeFieldValues,
} from "./fieldHandlers";
import type { FakeDb } from "./handlers";
import { linksOfTask } from "./integrationHandlers";
import { milestoneProblem } from "./milestoneHandlers";
import { autoFollow, followsTask } from "./subscriptionHandlers";

const BASE = "/api/v1";
const PRIORITIES = ["urgent", "high", "medium", "low", "none"];

/** What the task routes need from the fake server: the helpers of `handlersFor`. */
export interface TaskHandlerHelpers {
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
	me(): unknown;
	unauth(): Response;
	forbidden(): Response;
	roleIn(wsId: string): string | undefined;
	canRead(project: ProjectDTO): boolean;
	/** `project.manage` (fields, statuses, the project itself). */
	canManage(project: ProjectDTO): boolean;
	/** `project.write` (tasks, cycles, templates, views shared in it). */
	canWrite(project: ProjectDTO): boolean;
	/** `project.comment`. */
	canComment(project: ProjectDTO): boolean;
	id(prefix: string): string;
	ws(ref: string | readonly string[] | undefined): { id: string } | undefined;
}

/** The server's `cleanName`: no separators or control characters, 255 characters at most, never empty. */
const cleanName = (raw: string) =>
	raw
		// biome-ignore lint/suspicious/noControlCharactersInRegex: same cleaning as the server
		.replace(/[/\\\u0000-\u001f\u007f-\u009f]/g, "")
		.trim()
		.slice(0, 255) || "archivo";

/**
 * The server's `wipWarnings`: one `wip_exceeded` warning when the live tasks of the status now
 * outnumber its limit (a status without a limit never warns).
 */
export function wipWarningsOf(db: FakeDb, statusId: string) {
	const status = db.statuses.find((x) => x.id === statusId);
	if (!status || status.wipLimit === null) return [];
	const count = db.tasks.filter((x) => x.statusId === status.id).length;
	return count > status.wipLimit
		? [
				{
					code: "wip_exceeded" as const,
					statusId: status.id,
					count,
					limit: status.wipLimit,
				},
			]
		: [];
}

/** `answer` with `warnings` only when the task entered a column past its limit (it changed status). */
export function withWipWarnings<T extends { statusId: string }>(
	db: FakeDb,
	answer: T,
	fromStatusId: string | null,
) {
	const warnings =
		answer.statusId === fromStatusId ? [] : wipWarningsOf(db, answer.statusId);
	return warnings.length > 0 ? { ...answer, warnings } : answer;
}

function answerWithWarnings(
	db: FakeDb,
	task: TaskSummaryDTO,
	fromStatusId: string,
) {
	return HttpResponse.json(withWipWarnings(db, task, fromStatusId));
}

const NO_CONTENT = () => new HttpResponse(null, { status: 204 });

/** The server's `maskEmail`: `a***@x.com` (`***@x.com` when the local part is one character); agents have none. */
const maskEmail = (email: string | null) => {
	if (email === null) return "agent";
	const at = email.lastIndexOf("@");
	if (at < 1) return "***";
	const local = [...email.slice(0, at)];
	return `${local.length > 1 ? local[0] : ""}***${email.slice(at)}`;
};

/** The epic a task counts as having: a live task of type epic (one in the trash does not count). */
export const liveEpicOf = (db: FakeDb, task: { epicId: string | null }) =>
	task.epicId === null
		? undefined
		: db.tasks.find((x) => x.id === task.epicId && x.type === "epic");

/**
 * How the server serves a summary: the epic link reads null while the epic is in the trash, and a
 * task without one (not an epic) shows its live parent's live epic as `parentEpicId`.
 */
export const served = (db: FakeDb, task: TaskSummaryDTO): TaskSummaryDTO => {
	const epicId = liveEpicOf(db, task) ? task.epicId : null;
	const parent =
		epicId === null && task.type !== "epic" && task.parentId !== null
			? db.tasks.find((x) => x.id === task.parentId)
			: undefined;
	const parentEpicId = parent && liveEpicOf(db, parent) ? parent.epicId : null;
	return { ...task, epicId, parentEpicId };
};

/** The server's `assertValidEpic` (same order, same messages); null when the link is fine. */
export function epicProblem(
	db: FakeDb,
	task: { id: string; projectId: string; type: TaskType },
	epicId: string | null,
): string | null {
	if (epicId === null) return null;
	if (task.type === "epic") return "Una épica no puede tener épica";
	if (epicId === task.id) return "Una tarea no puede ser su propia épica";
	const epic = db.tasks.find((x) => x.id === epicId);
	if (!epic || epic.projectId !== task.projectId || epic.type !== "epic")
		return "La épica debe ser una tarea de tipo épica de este mismo proyecto";
	return null;
}

/** A relation as stored: `from <type> to`. */
export interface FakeRelation {
	id: string;
	fromTaskId: string;
	toTaskId: string;
	type: RelationType;
}

const MAX_BYTES = 25 * 1024 * 1024;
const UPLOADS_PER_HOUR = 60;
const ATTACHMENTS_PER_TASK = 50;

export function taskHandlers(db: FakeDb, h: TaskHandlerHelpers) {
	const { err } = h;
	const projectOf = (task: TaskSummaryDTO) =>
		db.projects.find((p) => p.id === task.projectId);
	const brief = (p: ProjectDTO) => ({
		id: p.id,
		key: p.key,
		name: p.name,
		color: p.color,
		icon: p.icon,
	});
	const refOf = (task: TaskSummaryDTO): TaskRefDTO => {
		const project = projectOf(task) as ProjectDTO;
		const status = db.statuses.find((s) => s.id === task.statusId);
		return {
			id: task.id,
			ref: task.ref,
			title: task.title,
			statusCategory: status?.category ?? "unstarted",
			project: brief(project),
		};
	};
	const visible = (task: TaskSummaryDTO) => {
		const project = projectOf(task);
		return project !== undefined && h.canRead(project);
	};
	const detailOf = (task: TaskSummaryDTO): TaskDetailDTO => {
		// The fake keeps no author per task: the first person made them all.
		const createdBy = db.users[0]?.id ?? null;
		const project = projectOf(task) as ProjectDTO;
		const parent = db.tasks.find((x) => x.id === task.parentId);
		const subs = db.tasks.filter((x) => x.parentId === task.id);
		const rels = db.relations.filter(
			(r) => r.fromTaskId === task.id || r.toTaskId === task.id,
		);
		const shown: TaskDetailDTO["relations"] = [];
		let hidden = 0;
		for (const r of rels) {
			const outgoing = r.fromTaskId === task.id;
			const other = db.tasks.find(
				(x) => x.id === (outgoing ? r.toTaskId : r.fromTaskId),
			);
			if (!other || !visible(other)) {
				hidden++;
				continue;
			}
			shown.push({
				id: r.id,
				type: r.type,
				direction: outgoing ? "outgoing" : "incoming",
				task: refOf(other),
			});
		}
		const epic = liveEpicOf(db, task);
		const linked =
			task.type === "epic"
				? db.tasks.filter((x) => x.epicId === task.id).length
				: undefined;
		return {
			...served(db, task),
			subtasks: {
				total: subs.length,
				done: subs.filter((x) => x.completedAt !== null).length,
			},
			description: db.descriptions[task.id] ?? "",
			createdBy,
			project: brief(project),
			parent: parent && visible(parent) ? refOf(parent) : null,
			epic: epic && visible(epic) ? refOf(epic) : null,
			...(linked !== undefined ? { epicTaskCount: linked } : {}),
			subtaskRefs: subs.filter(visible).map(refOf),
			relations: shown,
			hiddenRelationCount: hidden,
			attachments: db.attachments.filter((a) => a.taskId === task.id),
			fields: valuesOfTask(db, task.id),
			following: followsTask(db, task, createdBy),
			links: linksOfTask(db, task.id),
		};
	};

	/**
	 * The server's `assertNoBlockCycle`: `task blocks other` is refused when `other` already reaches
	 * `task` through live "blocks" edges. The path names readable tasks by reference; each run of
	 * unreadable ones is one `null`; past 10 steps it is cut with "…".
	 */
	const blockCycle = (
		task: TaskSummaryDTO,
		other: TaskSummaryDTO,
	): Response | null => {
		const parent = new Map<string, string | null>([[other.id, null]]);
		let frontier = [other.id];
		let found: string[] | null = null;
		while (frontier.length > 0 && !found) {
			const next: string[] = [];
			for (const at of frontier) {
				for (const r of db.relations) {
					if (r.type !== "blocks" || r.fromTaskId !== at) continue;
					if (!db.tasks.some((x) => x.id === r.toTaskId)) continue;
					if (parent.has(r.toTaskId)) continue;
					parent.set(r.toTaskId, at);
					if (r.toTaskId === task.id) {
						const path = [task.id];
						for (let p = parent.get(task.id); p; p = parent.get(p))
							path.unshift(p);
						found = path;
						break;
					}
					next.push(r.toTaskId);
				}
				if (found) break;
			}
			frontier = next;
		}
		if (!found) return null;
		const names: (string | null)[] = [];
		for (const id of [task.id, ...found]) {
			const t = db.tasks.find((x) => x.id === id);
			const ref = t && visible(t) ? t.ref : null;
			if (ref === null && names[names.length - 1] === null) continue;
			names.push(ref);
		}
		const shown =
			names.length > 10
				? [...names.slice(0, 8), "…", names[names.length - 1] ?? null]
				: names;
		const text = shown.map((n) => n ?? "(tareas ocultas)").join(" → ");
		return err(
			409,
			"conflict",
			`Eso crearía un ciclo de bloqueos: ${text}. Quita uno de los bloqueos que sí ves o pide a alguien con acceso que revise los demás`,
			{ field: "taskId", path: shown },
		);
	};

	/** The task for someone who can read it (404 otherwise, never 403), then who may write. */
	const load = (
		task: TaskSummaryDTO | undefined,
		opts: { write?: boolean } = {},
	): { task: TaskSummaryDTO; project: ProjectDTO } | { reply: Response } => {
		const project = task && projectOf(task);
		if (!task || !project || !h.canRead(project))
			return { reply: err(404, "not_found", "No encontramos esa tarea") };
		if (opts.write) {
			if (!h.canWrite(project)) return { reply: h.forbidden() };
			if (project.archivedAt !== null)
				return { reply: err(409, "conflict", "El proyecto está archivado") };
		}
		return { task, project };
	};

	const assignable = (project: ProjectDTO, userId: string) => {
		const m = (db.members[project.workspaceId] ?? []).find(
			(x) => x.user.id === userId,
		);
		return Boolean(m && m.role !== "guest" && !m.user.disabled);
	};

	const cleanUpdate = (b: Record<string, unknown>) => {
		const fail = (field: string, message: string, extra?: object) =>
			err(422, "validation", message, { field, ...extra });
		if (Object.values(b).every((v) => v === undefined))
			return fail("body", "Nothing to change");
		if (b.title !== undefined) {
			const title = typeof b.title === "string" ? b.title.trim() : "";
			if (title === "" || title.length > 200)
				return fail("title", "The title is not valid");
		}
		if (b.priority !== undefined && !PRIORITIES.includes(String(b.priority)))
			return fail("priority", "That priority does not exist", {
				valid: PRIORITIES,
			});
		if (
			b.type !== undefined &&
			!(TASK_TYPES as readonly string[]).includes(String(b.type))
		)
			return fail("type", "That type does not exist", { valid: TASK_TYPES });
		if (
			b.estimate !== undefined &&
			b.estimate !== null &&
			!(
				Number.isInteger(b.estimate) &&
				(b.estimate as number) >= 0 &&
				(b.estimate as number) <= 100
			)
		)
			return fail("estimate", "The estimate must be an integer from 0 to 100");
		for (const f of ["startDate", "dueDate"] as const) {
			const v = b[f];
			if (
				v !== undefined &&
				v !== null &&
				!/^\d{4}-\d{2}-\d{2}$/.test(String(v))
			)
				return fail(f, "The date is not valid");
		}
		return null;
	};

	return [
		http.get(`${BASE}/tasks/:id`, ({ params }) => {
			db.reads.push(`/tasks/${params.id}`);
			if (!h.me()) return h.unauth();
			const broken = h.failure("GET", `/tasks/${params.id}`);
			if (broken) return broken;
			const found = load(db.tasks.find((x) => x.id === params.id));
			if ("reply" in found) return found.reply;
			return HttpResponse.json(detailOf(found.task));
		}),

		http.get(`${BASE}/workspaces/:ws/tasks/:ref`, async ({ params }) => {
			db.reads.push(`/workspaces/${params.ws}/tasks/${params.ref}`);
			if (!h.me()) return h.unauth();
			if (db.latency > 0) await delay(db.latency);
			const workspace = h.ws(params.ws);
			if (!workspace || !h.roleIn(workspace.id))
				return err(404, "not_found", "No encontramos esa tarea");
			const ref = String(params.ref).toUpperCase();
			const match = /^([A-Z][A-Z0-9]{1,9})-(\d{1,9})$/.exec(ref);
			if (!match) return err(404, "not_found", "No encontramos esa tarea");
			// Current key first, then a previous one (the server keeps them as aliases).
			const projectId =
				db.projects.find(
					(p) => p.workspaceId === workspace.id && p.key === match[1],
				)?.id ?? db.oldKeys[match[1] as string];
			const task = db.tasks.find(
				(x) => x.projectId === projectId && x.number === Number(match[2]),
			);
			const found = load(task);
			if ("reply" in found) return found.reply;
			return HttpResponse.json(detailOf(found.task));
		}),

		http.patch(`${BASE}/tasks/:id`, async ({ request, params }) => {
			const b = ((await h.rec("PATCH", request)) ?? {}) as Record<
				string,
				unknown
			>;
			if (!h.me()) return h.unauth();
			// The server parses the body before it looks at who is asking.
			const invalid = cleanUpdate(b);
			if (invalid) return invalid;
			const found = load(
				db.tasks.find((x) => x.id === params.id),
				{ write: true },
			);
			if ("reply" in found) return found.reply;
			const { task, project } = found;
			const bad = h.failure("PATCH", `/tasks/${task.id}`);
			if (bad) return bad;
			if (db.latency > 0) await delay(db.latency);
			const fail = (field: string, message: string) =>
				err(422, "validation", message, { field });

			const next: TaskSummaryDTO = { ...task };
			if (typeof b.title === "string") next.title = b.title.trim();
			if (b.priority !== undefined)
				next.priority = b.priority as TaskSummaryDTO["priority"];
			if (b.statusId !== undefined) {
				const status = db.statuses.find(
					(s) => s.id === b.statusId && s.projectId === project.id,
				);
				if (!status)
					return fail("statusId", "That status does not exist in the project");
				next.statusId = status.id;
				next.completedAt =
					status.category === "done" || status.category === "canceled"
						? (task.completedAt ?? Date.now())
						: null;
			}
			if (b.type !== undefined && b.type !== task.type) {
				const linked = db.tasks.filter((x) => x.epicId === task.id).length;
				if (task.type === "epic" && linked > 0)
					return err(
						409,
						"conflict",
						`Esta épica tiene ${linked} ${linked === 1 ? "tarea" : "tareas"}; quítalas primero`,
						{ field: "type", taskCount: linked },
					);
				next.type = b.type as TaskType;
			}
			if (b.epicId !== undefined) {
				const problem = epicProblem(
					db,
					{ id: task.id, projectId: task.projectId, type: next.type },
					b.epicId as string | null,
				);
				if (problem) return fail("epicId", problem);
				next.epicId = b.epicId as string | null;
			} else if (next.type === "epic" && next.epicId !== null) {
				// A link to an epic in the trash is dropped quietly, as on the server.
				if (!liveEpicOf(db, next)) next.epicId = null;
				const problem = epicProblem(
					db,
					{ id: task.id, projectId: task.projectId, type: next.type },
					next.epicId,
				);
				if (problem) return fail("epicId", problem);
			}
			if (b.cycleId !== undefined) {
				const problem = cycleProblem(
					db,
					task.projectId,
					b.cycleId as string | null,
				);
				if (problem)
					return err(422, "validation", problem.message, {
						field: "cycleId",
						valid: problem.valid,
					});
				next.cycleId = b.cycleId as string | null;
			}
			if (b.milestoneId !== undefined) {
				const problem = milestoneProblem(
					db,
					project.workspaceId,
					b.milestoneId as string | null,
				);
				if (problem)
					return err(422, "validation", problem.message, {
						field: "milestoneId",
						valid: problem.valid,
					});
				next.milestoneId = b.milestoneId as string | null;
			}
			if (b.estimate !== undefined) next.estimate = b.estimate as number | null;
			if (b.startDate !== undefined)
				next.startDate = b.startDate as string | null;
			if (b.dueDate !== undefined) next.dueDate = b.dueDate as string | null;
			if (next.startDate && next.dueDate && next.startDate > next.dueDate)
				return fail(
					b.dueDate !== undefined ? "dueDate" : "startDate",
					"La fecha límite no puede ser anterior a la de inicio",
				);
			if (b.parentId !== undefined) {
				if (b.parentId !== null) {
					const parent = db.tasks.find((x) => x.id === b.parentId);
					if (!parent || parent.projectId !== task.projectId)
						return fail(
							"parentId",
							"The parent task must be in the same project",
						);
					if (parent.id === task.id)
						return fail("parentId", "A task cannot be its own parent");
				}
				next.parentId = b.parentId as string | null;
			}
			const ids = new Set(task.assigneeIds);
			const added = ((b.addAssigneeIds as string[] | undefined) ?? []).filter(
				(x) => !ids.has(x),
			);
			// The server's `assertAssignable`: `assigneeIds` (the default field), who failed and who can.
			const refused = added.filter((x) => !assignable(project, x));
			if (refused.length > 0)
				return err(
					422,
					"validation",
					"Alguna de las personas no puede recibir tareas de este proyecto",
					{
						field: "assigneeIds",
						invalid: refused,
						valid: (db.members[project.workspaceId] ?? [])
							.filter((m) => assignable(project, m.user.id))
							.map((m) => m.user)
							.sort((x, y) =>
								x.name < y.name
									? -1
									: x.name > y.name
										? 1
										: x.id < y.id
											? -1
											: 1,
							)
							.slice(0, 20)
							.map((u) => ({
								id: u.id,
								name: u.name,
								hint: maskEmail(u.email),
							})),
					},
				);
			for (const x of added) ids.add(x);
			for (const x of (b.removeAssigneeIds as string[] | undefined) ?? [])
				ids.delete(x);
			next.assigneeIds = [...ids];
			let primary =
				b.primaryAssigneeId !== undefined
					? (b.primaryAssigneeId as string | null)
					: task.primaryAssigneeId;
			if (primary !== null && !ids.has(primary)) {
				if (b.primaryAssigneeId !== undefined)
					return fail(
						"primaryAssigneeId",
						"El responsable principal debe estar entre los asignados",
					);
				primary = null;
			}
			next.primaryAssigneeId = primary;
			const labels = new Set(task.labelIds);
			for (const x of (b.addLabelIds as string[] | undefined) ?? []) {
				if (
					!db.labels.some(
						(l) => l.id === x && l.workspaceId === project.workspaceId,
					)
				)
					return fail("addLabelIds", "That label does not exist");
				labels.add(x);
			}
			for (const x of (b.removeLabelIds as string[] | undefined) ?? [])
				labels.delete(x);
			next.labelIds = [...labels];
			if (b.fields !== undefined) {
				const planned = planFieldValues(db, h, project, b.fields);
				if ("reply" in planned) return planned.reply;
				writeFieldValues(db, task.id, planned.values);
			}
			next.updatedAt = Date.now();
			const fromStatusId = task.statusId;
			Object.assign(task, next);
			// The server's `autoFollow`: who is newly assigned follows the task.
			autoFollow(db, added, task.id);
			if (typeof b.description === "string")
				db.descriptions[task.id] = b.description;
			return HttpResponse.json(
				withWipWarnings(db, detailOf(task), fromStatusId),
			);
		}),

		http.post(`${BASE}/tasks/:id/move`, async ({ request, params }) => {
			let b = (await h.rec("POST", request)) ?? {};
			if (!h.me()) return h.unauth();
			const found = load(
				db.tasks.find((x) => x.id === params.id),
				{ write: true },
			);
			if ("reply" in found) return found.reply;
			const { task, project } = found;
			if (db.latency > 0) await delay(db.latency);
			const bad = h.failure("POST", `/tasks/${task.id}/move`);
			if (bad) return bad;
			// The server's `statusCategory` (the workspace's board): checked like the shared schema,
			// then `resolveCategory` turns it into the first status of that category in the task's
			// project (by position), or keeps the task's own when it is already in that category.
			if (b.statusCategory !== undefined) {
				if (
					!(STATUS_CATEGORIES as readonly unknown[]).includes(b.statusCategory)
				)
					return err(422, "validation", "Valor no válido en «statusCategory»", {
						field: "statusCategory",
					});
				if (b.statusId !== undefined)
					return err(
						422,
						"validation",
						"Give a status or a category, not both",
						{
							field: "statusCategory",
						},
					);
				if (b.keepStatus === true)
					return err(
						422,
						"validation",
						"keepStatus cannot be combined with a category",
						{ field: "statusCategory" },
					);
				const list = db.statuses
					.filter((s) => s.projectId === project.id)
					.sort((x, y) =>
						x.position < y.position ? -1 : x.position > y.position ? 1 : 0,
					);
				const own = list.find((s) => s.id === task.statusId);
				const target =
					own?.category === b.statusCategory
						? own
						: list.find((s) => s.category === b.statusCategory);
				if (!target)
					return err(
						422,
						"validation",
						"Este proyecto no tiene ningún estado de esa categoría",
						{ field: "statusCategory" },
					);
				const { statusCategory: _category, ...rest } = b;
				b = { ...rest, statusId: target.id };
			}
			// The server's `keepStatus`: a place in the project-wide order next to a task of any
			// status; the status of the moved task never changes.
			if (b.keepStatus === true) {
				if (b.statusId !== undefined)
					return err(
						422,
						"validation",
						"keepStatus cannot be combined with a status",
						{ field: "statusId" },
					);
				const atEnd = b.atEnd === true;
				const refField =
					b.beforeTaskId !== undefined ? "beforeTaskId" : "afterTaskId";
				const refId = (
					refField === "beforeTaskId" ? b.beforeTaskId : b.afterTaskId
				) as string | null | undefined;
				if (!atEnd && b.atStart !== true && refId === undefined)
					return err(422, "validation", "keepStatus needs a position", {
						field: "keepStatus",
					});
				const ordered = db.tasks
					.filter((x) => x.projectId === project.id && x.id !== task.id)
					.sort((a, c) => (a.rank < c.rank ? -1 : a.rank > c.rank ? 1 : 0));
				let at = 0;
				if (atEnd) at = ordered.length;
				else if (typeof refId === "string" && refId !== task.id) {
					const found = ordered.findIndex((x) => x.id === refId);
					if (found === -1)
						return err(
							422,
							"validation",
							"La tarea de referencia no está en este proyecto",
							{ field: refField },
						);
					at = refField === "beforeTaskId" ? found : found + 1;
				} else if (refId === task.id) return HttpResponse.json(task);
				ordered.splice(at, 0, task);
				ordered.forEach((x, i) => {
					x.rank = `r${String(i + 1).padStart(6, "0")}`;
				});
				return HttpResponse.json(task);
			}
			// The server's `placeOf`: `atStart` is "after nobody"; `beforeTaskId` is "after the task
			// that comes before it in its column", and its column decides the status.
			if (b.atStart === true) {
				b = {
					...(b.statusId !== undefined ? { statusId: b.statusId } : {}),
					afterTaskId: null,
				};
			} else if (b.beforeTaskId !== undefined) {
				if (b.beforeTaskId === task.id) return HttpResponse.json(task);
				const ref = db.tasks.find(
					(x) => x.id === b.beforeTaskId && x.projectId === project.id,
				);
				if (!ref)
					return err(
						422,
						"validation",
						"La tarea de referencia no está en este proyecto",
						{ field: "beforeTaskId" },
					);
				if (b.statusId !== undefined && b.statusId !== ref.statusId)
					return err(
						422,
						"validation",
						"La tarea de referencia está en otra columna que el estado pedido",
						{ field: "statusId" },
					);
				const column = db.tasks
					.filter(
						(x) =>
							x.projectId === project.id &&
							x.statusId === ref.statusId &&
							x.id !== task.id,
					)
					.sort((a, c) => (a.rank < c.rank ? -1 : a.rank > c.rank ? 1 : 0));
				const at = column.findIndex((x) => x.id === ref.id);
				b = {
					statusId: ref.statusId,
					afterTaskId: at > 0 ? (column[at - 1]?.id ?? null) : null,
				};
			}
			const atEnd = b.atEnd === true;
			if (b.atEnd !== undefined && !atEnd)
				return err(422, "validation", "Valor no válido en «atEnd»", {
					field: "atEnd",
				});
			if (atEnd && b.afterTaskId != null)
				return err(422, "validation", "Valor no válido en «afterTaskId»", {
					field: "afterTaskId",
				});
			const statusOnly = b.afterTaskId === undefined && !atEnd;
			if (statusOnly && b.statusId === undefined)
				return err(422, "validation", "Valor no válido en «statusId»", {
					field: "statusId",
				});
			if (
				!atEnd &&
				!statusOnly &&
				b.afterTaskId !== null &&
				typeof b.afterTaskId !== "string"
			)
				return err(422, "validation", "The reference task is missing", {
					field: "afterTaskId",
				});
			const target =
				typeof b.statusId === "string"
					? db.statuses.find(
							(s) => s.id === b.statusId && s.projectId === project.id,
						)
					: db.statuses.find((s) => s.id === task.statusId);
			if (!target)
				return err(
					422,
					"validation",
					"That status does not exist in the project",
					{
						field: "statusId",
					},
				);
			const fromStatusId = task.statusId;
			if (statusOnly) {
				// Only the status changes: the task keeps its place in the order.
				if (target.id !== task.statusId) {
					task.statusId = target.id;
					task.completedAt =
						target.category === "done" || target.category === "canceled"
							? (task.completedAt ?? Date.now())
							: null;
					task.updatedAt = Date.now();
				}
				return answerWithWarnings(db, task, fromStatusId);
			}
			// Same order of effects as the server: the reference must sit in the target column.
			const others = db.tasks
				.filter((x) => x.projectId === project.id && x.id !== task.id)
				.sort((a, c) => (a.rank < c.rank ? -1 : a.rank > c.rank ? 1 : 0));
			let at: number;
			if (atEnd) {
				at = others.length;
			} else if (b.afterTaskId === null) {
				const top = others.findIndex((x) => x.statusId === target.id);
				at = top === -1 ? others.length : top;
			} else {
				const after = others.findIndex(
					(x) => x.id === b.afterTaskId && x.statusId === target.id,
				);
				if (after === -1)
					return err(
						422,
						"validation",
						"La tarea de referencia no está en esa columna de este proyecto",
						{ field: "afterTaskId" },
					);
				at = after + 1;
			}
			if (target.id !== task.statusId) {
				task.statusId = target.id;
				task.completedAt =
					target.category === "done" || target.category === "canceled"
						? (task.completedAt ?? Date.now())
						: null;
				task.updatedAt = Date.now();
			}
			// Ranks are renumbered for the whole project: only their order matters to the screens.
			others.splice(at, 0, task);
			others.forEach((x, i) => {
				x.rank = `r${String(i + 1).padStart(6, "0")}`;
			});
			return answerWithWarnings(db, task, fromStatusId);
		}),

		http.delete(`${BASE}/tasks/:id`, async ({ request, params }) => {
			await h.rec("DELETE", request);
			if (!h.me()) return h.unauth();
			const found = load(
				db.tasks.find((x) => x.id === params.id),
				{ write: true },
			);
			if ("reply" in found) return found.reply;
			const bad = h.failure("DELETE", `/tasks/${found.task.id}`);
			if (bad) return bad;
			db.tasks = db.tasks.filter((x) => x.id !== found.task.id);
			db.deletedTasks.push(found.task);
			return NO_CONTENT();
		}),

		http.post(`${BASE}/tasks/:id/restore`, async ({ request, params }) => {
			await h.rec("POST", request);
			if (!h.me()) return h.unauth();
			const deleted = db.deletedTasks.find((x) => x.id === params.id);
			const live = db.tasks.find((x) => x.id === params.id);
			const found = load(deleted ?? live, { write: true });
			if ("reply" in found) return found.reply;
			if (deleted) {
				db.deletedTasks = db.deletedTasks.filter((x) => x.id !== deleted.id);
				db.tasks.push(deleted);
			}
			return HttpResponse.json(detailOf(found.task));
		}),

		http.post(`${BASE}/tasks/:id/relations`, async ({ request, params }) => {
			const b = ((await h.rec("POST", request)) ?? {}) as {
				type?: RelationType;
				taskId?: string;
			};
			if (!h.me()) return h.unauth();
			if (!["blocks", "relates", "duplicates"].includes(String(b.type)))
				return err(422, "validation", "That relation type does not exist", {
					field: "type",
					valid: ["blocks", "relates", "duplicates"],
				});
			if (typeof b.taskId !== "string" || b.taskId === "")
				return err(422, "validation", "The other task is missing", {
					field: "taskId",
				});
			const found = load(
				db.tasks.find((x) => x.id === params.id),
				{ write: true },
			);
			if ("reply" in found) return found.reply;
			const { task } = found;
			const wanted = b.taskId.toUpperCase();
			const other = db.tasks.find(
				(x) =>
					(x.id === b.taskId || x.ref === wanted) &&
					projectOf(x)?.workspaceId === found.project.workspaceId,
			);
			if (!other) return err(404, "not_found", "No encontramos esa tarea");
			if (other.id === task.id)
				return err(
					422,
					"validation",
					"Una tarea no puede relacionarse consigo misma: elige otra tarea",
					{ field: "taskId" },
				);
			if (!visible(other))
				return err(404, "not_found", "No encontramos esa tarea");
			const bad = h.failure("POST", `/tasks/${task.id}/relations`);
			if (bad) return bad;
			const same = db.relations.find(
				(r) =>
					r.type === b.type &&
					((r.fromTaskId === task.id && r.toTaskId === other.id) ||
						(r.fromTaskId === other.id && r.toTaskId === task.id)),
			);
			if (same)
				return err(
					409,
					"conflict",
					same.fromTaskId === task.id
						? "Esas dos tareas ya tienen esa relación"
						: "La otra tarea ya tiene esa relación con esta, en sentido contrario",
					{ field: "taskId" },
				);
			if (b.type === "blocks") {
				const cycle = blockCycle(task, other);
				if (cycle) return cycle;
			}
			const relation: FakeRelation = {
				id: h.id("rel"),
				fromTaskId: task.id,
				toTaskId: other.id,
				type: b.type as RelationType,
			};
			db.relations.push(relation);
			return HttpResponse.json(
				{
					id: relation.id,
					type: relation.type,
					direction: "outgoing",
					task: refOf(other),
				},
				{ status: 201 },
			);
		}),

		// The server's `listDependencies`: "blocks" between live tasks of the project, and per task a
		// count of those whose other end is in another project the person reads.
		http.get(
			`${BASE}/projects/:id/dependencies`,
			async ({ request, params }) => {
				await h.rec("GET", request);
				if (!h.me()) return h.unauth();
				const project = db.projects.find((p) => p.id === params.id);
				if (!project || !h.canRead(project))
					return err(404, "not_found", "No encontramos ese proyecto");
				const bad = h.failure("GET", `/projects/${project.id}/dependencies`);
				if (bad) return bad;
				const live = (id: string) => db.tasks.find((x) => x.id === id);
				const dependencies: {
					id: string;
					fromTaskId: string;
					toTaskId: string;
				}[] = [];
				const counts = new Map<
					string,
					{ taskId: string; direction: "blocks" | "blockedBy"; count: number }
				>();
				for (const r of db.relations) {
					if (r.type !== "blocks") continue;
					const from = live(r.fromTaskId);
					const to = live(r.toTaskId);
					if (!from || !to) continue;
					const fromHere = from.projectId === project.id;
					const toHere = to.projectId === project.id;
					if (fromHere && toHere) {
						dependencies.push({
							id: r.id,
							fromTaskId: r.fromTaskId,
							toTaskId: r.toTaskId,
						});
						continue;
					}
					if (!fromHere && !toHere) continue;
					if (!visible(fromHere ? to : from)) continue;
					const taskId = fromHere ? from.id : to.id;
					const direction = fromHere ? "blocks" : "blockedBy";
					const key = `${taskId}:${direction}`;
					const entry = counts.get(key);
					if (entry) entry.count++;
					else counts.set(key, { taskId, direction, count: 1 });
				}
				dependencies.sort((a, b) => (a.id < b.id ? -1 : 1));
				return HttpResponse.json({
					dependencies,
					external: [...counts.values()],
				});
			},
		),

		http.delete(`${BASE}/relations/:id`, async ({ request, params }) => {
			await h.rec("DELETE", request);
			if (!h.me()) return h.unauth();
			const rel = db.relations.find((r) => r.id === params.id);
			const ends = rel
				? [rel.fromTaskId, rel.toTaskId].map((id) =>
						db.tasks.find((x) => x.id === id),
					)
				: [];
			const allowed = ends.some((t) => {
				const p = t && projectOf(t);
				return Boolean(p && h.canWrite(p) && p.archivedAt === null);
			});
			if (!rel || (!allowed && !ends.some((t) => t && visible(t))))
				return err(404, "not_found", "No encontramos esa relación");
			if (!allowed) return h.forbidden();
			db.relations = db.relations.filter((r) => r.id !== rel.id);
			return NO_CONTENT();
		}),

		http.post(`${BASE}/tasks/:id/attachments`, async ({ request, params }) => {
			if (!h.me()) return h.unauth();
			const found = load(
				db.tasks.find((x) => x.id === params.id),
				{ write: true },
			);
			if ("reply" in found) return found.reply;
			// The server's order: permission (above), then the uploads in flight, then the hourly
			// quota, then the body (413 over the limit, 422 when empty), then the per-task limit.
			const bad = h.failure("POST", `/tasks/${found.task.id}/attachments`);
			if (bad) return bad;
			if (db.uploadHits >= UPLOADS_PER_HOUR)
				return err(
					429,
					"rate_limited",
					"Demasiados intentos. Vuelve a intentarlo en unos minutos.",
					{ retryAfterSeconds: 3600 },
				);
			db.uploadHits++;
			// Like the server, a missing name becomes "archivo" and separators are dropped.
			const name = cleanName(
				new URL(request.url).searchParams.get("name") ?? "",
			);
			const data = await request.arrayBuffer();
			db.calls.push({
				method: "POST",
				path: `/tasks/${found.task.id}/attachments`,
				body: {
					name,
					contentType: request.headers.get("content-type"),
					size: data.byteLength,
				},
			});
			if (data.byteLength > MAX_BYTES)
				return err(413, "too_large", "El archivo supera el máximo de 25 MB", {
					field: "file",
					max: MAX_BYTES,
				});
			if (data.byteLength === 0)
				return err(422, "validation", "El archivo está vacío", {
					field: "file",
				});
			if (
				db.attachments.filter((a) => a.taskId === found.task.id).length >=
				ATTACHMENTS_PER_TASK
			)
				return err(
					422,
					"validation",
					`Una tarea admite como máximo ${ATTACHMENTS_PER_TASK} adjuntos`,
					{ field: "file", limit: ATTACHMENTS_PER_TASK },
				);
			const attachment: AttachmentDTO = {
				id: h.id("a"),
				taskId: found.task.id,
				name,
				contentType:
					request.headers.get("content-type") ?? "application/octet-stream",
				size: data.byteLength,
				uploadedBy: db.session,
				createdAt: Date.now(),
				url: "",
			};
			attachment.url = `/api/v1/attachments/${attachment.id}/content`;
			db.attachments.push(attachment);
			return HttpResponse.json(attachment, { status: 201 });
		}),

		http.delete(`${BASE}/attachments/:id`, async ({ request, params }) => {
			await h.rec("DELETE", request);
			if (!h.me()) return h.unauth();
			const attachment = db.attachments.find((a) => a.id === params.id);
			const found = load(
				db.tasks.find((x) => x.id === attachment?.taskId),
				{
					write: true,
				},
			);
			if (!attachment)
				return err(404, "not_found", "No encontramos ese adjunto");
			if ("reply" in found) return found.reply;
			const bad = h.failure("DELETE", `/attachments/${attachment.id}`);
			if (bad) return bad;
			db.attachments = db.attachments.filter((a) => a.id !== attachment.id);
			return NO_CONTENT();
		}),
	];
}
