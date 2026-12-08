import {
	AgentInstructions,
	CLAIM_TTL_MS,
	type CycleDetailDTO,
	type CycleDTO,
	type LabelDTO,
	MCP_LIST_MAX,
	type ProjectDTO,
	PulsoError,
	type StatusDTO,
	type TaskPageDTO,
	type TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import {
	and,
	asc,
	count,
	eq,
	gt,
	inArray,
	isNull,
	notInArray,
	or,
	type SQL,
} from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	statuses,
	taskAssignees,
	taskClaims,
	tasks,
	users,
} from "../db/schema";
import { runTx } from "../db/tx";
import { assertCan, can } from "../policy";
import { activeClaims, withClaims } from "./claims";
import { fromBase64Url, toBase64Url } from "./cursor";
import { getCycle, listCycles } from "./cycles";
import { listLabels } from "./labels";
import { toProjectDTO } from "./mappers";
import { canSeeMilestones } from "./milestoneAccess";
import {
	loadProjectFor,
	loadStatusDTOs,
	readableProjects,
	updateProject,
} from "./projects";
import { announce, taskEvent } from "./realtime";
import { resolveRefs } from "./refs";
import { loadTaskFor, resolveTaskAnyRef, toTaskSummaries } from "./taskReads";
import { priorityIndex, priorityOrder } from "./taskSearch";
import { requireUser } from "./users";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

const DEFAULT_QUEUE_LIMIT = 20;

const badCursor = () =>
	new PulsoError(
		"validation",
		{ es: "El cursor no es válido", en: "The cursor is not valid" },
		{ field: "cursor" },
	);

interface QueueCursor {
	/** Priority index, whether the due date is empty (1) and the due date, then the id. */
	p: number;
	n: 0 | 1;
	d: string;
	i: string;
}

function decodeCursor(cursor: string): QueueCursor {
	try {
		const c = JSON.parse(fromBase64Url(cursor)) as Partial<QueueCursor> | null;
		if (
			c &&
			typeof c.p === "number" &&
			(c.n === 0 || c.n === 1) &&
			typeof c.d === "string" &&
			typeof c.i === "string"
		)
			return { p: c.p, n: c.n, d: c.d, i: c.i };
	} catch {
		// falls through to the validation error
	}
	throw badCursor();
}

/** Rows strictly after the cursor in the queue order (priority, due date with none last, id). */
function afterCursor(c: QueueCursor): SQL {
	const within =
		c.n === 1
			? and(isNull(tasks.dueDate), gt(tasks.id, c.i))
			: or(
					isNull(tasks.dueDate),
					gt(tasks.dueDate, c.d),
					and(eq(tasks.dueDate, c.d), gt(tasks.id, c.i)),
				);
	return or(gt(priorityOrder, c.p), and(eq(priorityOrder, c.p), within)) as SQL;
}

/**
 * What is assigned to the actor and still open (not done, not canceled, not
 * deleted, project not archived), most urgent first, then the earliest due
 * date, tasks without one last. The cursor is a keyset on that order, so
 * closing or reprioritising tasks between two pages never skips one.
 */
export async function myQueue(
	ctx: Ctx,
	actor: Actor,
	workspace: string,
	opts: { cursor?: string; limit?: number; projectId?: string } = {},
): Promise<TaskPageDTO> {
	const me = await requireUser(ctx.db, actor);
	const ws = await resolveWorkspace(ctx.db, workspace);
	await assertCan(ctx, actor, "workspace.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const limit = Math.min(
		Math.max(Math.trunc(opts.limit ?? DEFAULT_QUEUE_LIMIT) || 1, 1),
		MCP_LIST_MAX,
	);
	const after = opts.cursor === undefined ? null : decodeCursor(opts.cursor);
	const readable = (await readableProjects(ctx, actor, ws.id)).filter(
		(p) => opts.projectId === undefined || p.id === opts.projectId,
	);
	if (readable.length === 0) return { items: [], total: 0, nextCursor: null };
	const where = and(
		inArray(
			tasks.projectId,
			readable.map((p) => p.id),
		),
		isNull(tasks.deletedAt),
		eq(taskAssignees.userId, me.id),
		notInArray(statuses.category, ["done", "canceled"]),
	);
	const [{ n: total } = { n: 0 }] = await ctx.db
		.select({ n: count() })
		.from(tasks)
		.innerJoin(taskAssignees, eq(taskAssignees.taskId, tasks.id))
		.innerJoin(statuses, eq(statuses.id, tasks.statusId))
		.where(where);
	const rows = await ctx.db
		.select({ task: tasks })
		.from(tasks)
		.innerJoin(taskAssignees, eq(taskAssignees.taskId, tasks.id))
		.innerJoin(statuses, eq(statuses.id, tasks.statusId))
		.where(after ? and(where, afterCursor(after)) : where)
		.orderBy(
			asc(priorityOrder),
			asc(isNull(tasks.dueDate)),
			asc(tasks.dueDate),
			asc(tasks.id),
		)
		.limit(limit + 1);
	const page = rows.slice(0, limit).map((r) => r.task);
	const summaries = new Map<string, TaskSummaryDTO>();
	for (const project of readable) {
		const part = page.filter((t) => t.projectId === project.id);
		if (part.length === 0) continue;
		const showMilestone = await canSeeMilestones(
			ctx,
			actor,
			project.workspaceId,
		);
		for (const s of await toTaskSummaries(ctx.db, part, project, showMilestone))
			summaries.set(s.id, s);
	}
	const items = await withClaims(
		ctx.db,
		page.flatMap((t) => summaries.get(t.id) ?? []),
		ctx.now(),
	);
	const last = page.at(-1);
	return {
		items,
		total,
		nextCursor:
			rows.length > limit && last
				? toBase64Url(
						JSON.stringify({
							p: priorityIndex(last.priority),
							n: last.dueDate === null ? 1 : 0,
							d: last.dueDate ?? "",
							i: last.id,
						} satisfies QueueCursor),
					)
				: null,
	};
}

/** The task a claim call means: by id, or `KEY-N` in the token's workspace (or `opts.workspace`). */
async function loadForClaim(
	ctx: Ctx,
	actor: Actor,
	ref: string,
	tx: Parameters<typeof resolveTaskAnyRef>[0],
	opts: { workspace?: string },
) {
	// Permission before existence: a task the actor cannot write is `not_found`
	// or `forbidden` by the same door every write uses.
	const row = await resolveTaskAnyRef(tx, actor, ref, opts.workspace);
	return loadTaskFor(ctx, actor, row.id, "project.write", tx);
}

/**
 * Takes a task for `CLAIM_TTL_MS`. Whoever already holds it renews it; anyone
 * else gets a `conflict` that says who and until when, unless it has expired.
 * It is a notice between agents, not a lock: people can still edit the task.
 */
export async function claimTask(
	ctx: Ctx,
	actor: Actor,
	taskRef: string,
	opts: { workspace?: string } = {},
): Promise<{ task: TaskSummaryDTO; expiresAt: number }> {
	return runTx(ctx, async (tx) => {
		const { task, project } = await loadForClaim(ctx, actor, taskRef, tx, opts);
		if (actor.kind !== "user")
			throw new PulsoError("forbidden", {
				es: "Solo una persona o un agente puede tomar una tarea",
				en: "Only a person or an agent can take a task",
			});
		const [category] = await tx
			.select({ category: statuses.category })
			.from(statuses)
			.where(eq(statuses.id, task.statusId))
			.limit(1);
		if (category?.category === "done" || category?.category === "canceled")
			throw new PulsoError(
				"conflict",
				{ es: "Esa tarea ya está cerrada", en: "That task is already closed" },
				{
					field: "issue",
				},
			);
		const now = ctx.now();
		const current = (await activeClaims(tx, [task.id], now)).get(task.id);
		if (current && current.userId !== actor.userId)
			throw new PulsoError(
				"conflict",
				{
					es: `${current.name} ya tiene tomada esta tarea`,
					en: `${current.name} has already taken this task`,
				},
				{
					field: "issue",
					claimedBy: { userId: current.userId, name: current.name },
					expiresAt: current.expiresAt,
				},
			);
		const expiresAt = now + CLAIM_TTL_MS;
		await tx.delete(taskClaims).where(eq(taskClaims.taskId, task.id));
		await tx
			.insert(taskClaims)
			.values({ taskId: task.id, userId: actor.userId, expiresAt });
		announce(tx, taskEvent("updated", task, project, actor, ctx));
		const [summary] = await toTaskSummaries(
			tx,
			[task],
			project,
			await canSeeMilestones(ctx, actor, project.workspaceId, tx),
		);
		if (!summary)
			throw new PulsoError("not_found", {
				es: "No encontramos esa tarea",
				en: "We could not find that task",
			});
		const [me] = await tx
			.select({ name: users.name })
			.from(users)
			.where(eq(users.id, actor.userId))
			.limit(1);
		summary.claim = {
			userId: actor.userId,
			name: me?.name ?? "",
			expiresAt,
		};
		return { task: summary, expiresAt };
	});
}

/**
 * Lets go of a claim. The holder can; a workspace admin can; anyone else with
 * a live claim in the way is `forbidden`. Nothing to release is not an error.
 */
export async function releaseClaim(
	ctx: Ctx,
	actor: Actor,
	taskRef: string,
	opts: { workspace?: string } = {},
): Promise<{ released: boolean }> {
	return runTx(ctx, async (tx) => {
		const { task, project } = await loadForClaim(ctx, actor, taskRef, tx, opts);
		const [row] = await tx
			.select()
			.from(taskClaims)
			.where(eq(taskClaims.taskId, task.id))
			.limit(1);
		if (!row) return { released: false };
		const live = row.expiresAt > ctx.now();
		const mine = actor.kind === "user" && row.userId === actor.userId;
		if (live && !mine) {
			const admin = await can(
				ctx,
				actor,
				"workspace.manage",
				{ type: "workspace", workspaceId: project.workspaceId },
				tx,
			);
			if (!admin) {
				const [holder] = await tx
					.select({ name: users.name })
					.from(users)
					.where(eq(users.id, row.userId))
					.limit(1);
				throw new PulsoError(
					"forbidden",
					{
						es: "Esa tarea la tiene tomada otra persona",
						en: "Someone else has taken that task",
					},
					{
						claimedBy: { userId: row.userId, name: holder?.name ?? "" },
						expiresAt: row.expiresAt,
					},
				);
			}
		}
		await tx.delete(taskClaims).where(eq(taskClaims.taskId, task.id));
		announce(tx, taskEvent("updated", task, project, actor, ctx));
		return { released: live };
	});
}

export interface AgentContext {
	project: ProjectDTO;
	instructions: string;
	statuses: StatusDTO[];
	labels: LabelDTO[];
	/** Whether the project plans with cycles (off, cycles made through the API still exist). */
	cyclesEnabled: boolean;
	/** Only when the caller gives `today`: the cycle running today (with progress) and the next one. */
	cycles?: { current?: CycleDetailDTO; next?: CycleDTO };
}

/**
 * What an agent needs to work in a project: its instructions, the valid
 * statuses and the workspace's labels. `projectRef` is an id; with
 * `opts.workspace` (or a token, which belongs to one workspace) it may also be
 * a key or a name, resolved with the same actionable errors as every agent tool.
 */
export async function getContext(
	ctx: Ctx,
	actor: Actor,
	projectRef: string,
	opts: { workspace?: string; today?: string } = {},
): Promise<AgentContext> {
	const workspace =
		opts.workspace ??
		(actor.kind === "user" ? actor.token?.workspaceId : undefined);
	let projectId = projectRef;
	if (workspace) {
		const resolved = await resolveRefs(ctx, actor, workspace, {
			project: projectRef,
		});
		if (resolved.project) projectId = resolved.project.id;
	}
	const project = await loadProjectFor(ctx, actor, projectId, "project.read");
	const [list, labels] = await Promise.all([
		loadStatusDTOs(ctx.db, project.id),
		listLabels(ctx, actor, project.workspaceId),
	]);
	const out: AgentContext = {
		project: toProjectDTO(project),
		instructions: project.agentInstructions,
		statuses: list,
		labels,
		cyclesEnabled: project.cyclesEnabled,
	};
	if (opts.today !== undefined) {
		const open = await listCycles(ctx, actor, project.id, {
			today: opts.today,
		});
		const active = open.find((c) => c.state === "active");
		const next = open.find((c) => c.state === "upcoming");
		if (active || next)
			out.cycles = {
				...(active
					? {
							current: await getCycle(ctx, actor, active.id, {
								today: opts.today,
							}),
						}
					: {}),
				...(next ? { next } : {}),
			};
	}
	return out;
}

/** Sets the free text `get_context` hands to agents (up to 20,000 characters). */
export async function setAgentInstructions(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
	text: string,
): Promise<void> {
	const agentInstructions = parseInput(AgentInstructions, text);
	await updateProject(ctx, actor, projectId, { agentInstructions });
}
