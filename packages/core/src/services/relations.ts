import {
	type CreateRelationInput,
	CreateRelationInput as CreateRelationInputSchema,
	PulsoError,
	type RelationDTO,
} from "@cactusdeck/pulso-shared";
import { and, eq, or } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { isUniqueViolation } from "../db/errors";
import { taskRelations, tasks } from "../db/schema";
import { runTx } from "../db/tx";
import type { Tx } from "../db/types";
import { recordEvents } from "./events";
import { announceTaskIds } from "./realtime";
import {
	loadTaskFor,
	resolveTask,
	taskNotFound,
	toTaskRefs,
} from "./taskReads";
import { parseInput } from "./validate";

const relationNotFound = () =>
	new PulsoError("not_found", "No encontramos esa relación");

const SAME_TASK =
	"Una tarea no puede relacionarse consigo misma: elige otra tarea";

function conflictFor(type: string, inverse: boolean): PulsoError {
	if (!inverse)
		return new PulsoError(
			"conflict",
			"Esas dos tareas ya tienen esa relación",
			{
				field: "taskId",
			},
		);
	return new PulsoError(
		"conflict",
		type === "blocks"
			? "La otra tarea ya bloquea a esta: dos tareas no pueden bloquearse entre sí"
			: "La otra tarea ya tiene esa relación con esta, en sentido contrario",
		{ field: "taskId" },
	);
}

/** Creates `task <type> other`; `other` is an id or `KEY-N` of the same workspace. */
export async function addRelation(
	ctx: Ctx,
	actor: Actor,
	taskId: string,
	input: CreateRelationInput,
): Promise<RelationDTO> {
	const data = parseInput(CreateRelationInputSchema, input);
	return runTx(ctx, async (tx) => {
		const { task, project } = await loadTaskFor(
			ctx,
			actor,
			taskId,
			"project.write",
			tx,
		);
		const found = await resolveTask(tx, project.workspaceId, data.taskId);
		if (found.id === task.id)
			throw new PulsoError("validation", SAME_TASK, { field: "taskId" });
		// Whoever cannot read the other task gets the same answer as for a missing one.
		const { task: other } = await loadTaskFor(
			ctx,
			actor,
			found.id,
			"project.read",
			tx,
		);
		const existing = await tx
			.select({
				from: taskRelations.fromTaskId,
				type: taskRelations.type,
			})
			.from(taskRelations)
			.where(
				or(
					and(
						eq(taskRelations.fromTaskId, task.id),
						eq(taskRelations.toTaskId, other.id),
					),
					and(
						eq(taskRelations.fromTaskId, other.id),
						eq(taskRelations.toTaskId, task.id),
					),
				),
			);
		for (const r of existing) {
			if (r.type !== data.type) continue;
			throw conflictFor(data.type, r.from !== task.id);
		}
		const row = {
			id: ctx.newId(),
			fromTaskId: task.id,
			toTaskId: other.id,
			type: data.type,
			createdBy: actor.kind === "user" ? actor.userId : null,
			createdAt: ctx.now(),
		} satisfies typeof taskRelations.$inferInsert;
		try {
			await tx.insert(taskRelations).values(row);
		} catch (e) {
			if (isUniqueViolation(e)) throw conflictFor(data.type, false);
			throw e;
		}
		await recordEvents(ctx, tx, actor, task.id, [
			{
				kind: "relation_added",
				data: { type: data.type, taskId: other.id, direction: "outgoing" },
			},
		]);
		await recordEvents(ctx, tx, actor, other.id, [
			{
				kind: "relation_added",
				data: { type: data.type, taskId: task.id, direction: "incoming" },
			},
		]);
		await announceTaskIds(tx, ctx, actor, [task.id, other.id], "updated");
		const { visible } = await toTaskRefs(ctx, actor, tx, [other.id]);
		const ref = visible[0];
		if (!ref) throw taskNotFound();
		return {
			id: row.id,
			type: data.type,
			direction: "outgoing" as const,
			task: ref,
		};
	});
}

/** Removes a relation; allowed to whoever can write either of its two tasks. */
export async function removeRelation(
	ctx: Ctx,
	actor: Actor,
	relationId: string,
): Promise<void> {
	await runTx(ctx, async (tx) => {
		const [rel] = await tx
			.select()
			.from(taskRelations)
			.where(eq(taskRelations.id, relationId))
			.limit(1);
		if (!rel) throw relationNotFound();
		let allowed = false;
		let failure: PulsoError | null = null;
		for (const id of [rel.fromTaskId, rel.toTaskId]) {
			try {
				await loadTaskFor(ctx, actor, id, "project.write", tx);
				allowed = true;
				break;
			} catch (e) {
				if (!(e instanceof PulsoError)) throw e;
				if (e.code !== "not_found" && !failure) failure = e;
			}
		}
		if (!allowed) throw failure ?? relationNotFound();
		await tx.delete(taskRelations).where(eq(taskRelations.id, rel.id));
		await recordEnds(ctx, tx, actor, rel);
		await announceTaskIds(
			tx,
			ctx,
			actor,
			[rel.fromTaskId, rel.toTaskId],
			"updated",
		);
	});
}

async function recordEnds(
	ctx: Ctx,
	tx: Tx,
	actor: Actor,
	rel: typeof taskRelations.$inferSelect,
) {
	const ends = [
		{ id: rel.fromTaskId, other: rel.toTaskId, direction: "outgoing" },
		{ id: rel.toTaskId, other: rel.fromTaskId, direction: "incoming" },
	];
	for (const end of ends) {
		const [t] = await tx
			.select({ deletedAt: tasks.deletedAt })
			.from(tasks)
			.where(eq(tasks.id, end.id))
			.limit(1);
		// History is only written for live tasks.
		if (!t || t.deletedAt !== null) continue;
		await recordEvents(ctx, tx, actor, end.id, [
			{
				kind: "relation_removed",
				data: { type: rel.type, taskId: end.other, direction: end.direction },
			},
		]);
	}
}
