import {
	type DependencyDTO,
	type ExternalDependencyDTO,
	type ProjectDependenciesDTO,
	PulsoError,
} from "@cactusdeck/pulso-shared";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { aliasOf, blockEdgesFrom } from "../db/dialect";
import { taskRelations, tasks } from "../db/schema";
import type { DbOrTx } from "../db/types";
import { loadProjectFor } from "./projects";

/** The transitive cycle search never reads more edges than this. */
export const MAX_CYCLE_EDGES = 5000;

/** The ids of the tasks on a path from `from` to `to` through "blocks" edges, or why there is none. */
export type BlockPath =
	| { kind: "found"; path: string[] }
	| { kind: "none" }
	| { kind: "too_large" };

/**
 * Breadth-first search for a chain `from blocks … blocks to`. Only live
 * tasks count: an edge into a trashed task is ignored. Reads at most
 * `MAX_CYCLE_EDGES` edges (one query, `blockEdgesFrom`): a target past them,
 * or more edges than that without it, is `too_large`, never a guess.
 */
export async function findBlockPath(
	db: DbOrTx,
	from: string,
	to: string,
): Promise<BlockPath> {
	const edges = await blockEdgesFrom(db, from, MAX_CYCLE_EDGES + 1);
	const parent = new Map<string, string | null>([[from, null]]);
	for (const e of edges.slice(0, MAX_CYCLE_EDGES)) {
		if (parent.has(e.to)) continue;
		parent.set(e.to, e.from);
		if (e.to === to) {
			const path = [to];
			for (
				let at = parent.get(to);
				at !== null && at !== undefined;
				at = parent.get(at)
			)
				path.unshift(at);
			return { kind: "found", path };
		}
	}
	if (edges.length > MAX_CYCLE_EDGES) return { kind: "too_large" };
	return { kind: "none" };
}

/**
 * The "blocks" relations of a project for the timeline: those between two of
 * its live tasks, and a count per task of those whose other end is a live task
 * of another project the person can read. Ends they cannot read are neither
 * returned nor counted.
 */
export async function listDependencies(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
): Promise<ProjectDependenciesDTO> {
	await loadProjectFor(ctx, actor, projectId, "project.read");
	// Two lookups, each by an index: the project's tasks, then their relations from one end
	// (`from`, then `to`), then the task at the other end. A relation inside the project comes
	// back from both, once kept; all of them in the order of their ids.
	const other = aliasOf(ctx.db, tasks, "other_task");
	const fromHere = await ctx.db
		.select({
			id: taskRelations.id,
			from: taskRelations.fromTaskId,
			to: taskRelations.toTaskId,
			fromProject: tasks.projectId,
			toProject: other.projectId,
		})
		.from(tasks)
		.innerJoin(taskRelations, eq(taskRelations.fromTaskId, tasks.id))
		.innerJoin(other, eq(other.id, taskRelations.toTaskId))
		.where(
			and(
				eq(tasks.projectId, projectId),
				eq(taskRelations.type, "blocks"),
				isNull(tasks.deletedAt),
				isNull(other.deletedAt),
			),
		);
	const toHere = await ctx.db
		.select({
			id: taskRelations.id,
			from: taskRelations.fromTaskId,
			to: taskRelations.toTaskId,
			fromProject: other.projectId,
			toProject: tasks.projectId,
		})
		.from(tasks)
		.innerJoin(taskRelations, eq(taskRelations.toTaskId, tasks.id))
		.innerJoin(other, eq(other.id, taskRelations.fromTaskId))
		.where(
			and(
				eq(tasks.projectId, projectId),
				eq(taskRelations.type, "blocks"),
				isNull(tasks.deletedAt),
				isNull(other.deletedAt),
			),
		);
	const byId = new Map(fromHere.map((r) => [r.id, r]));
	for (const r of toHere) byId.set(r.id, r);
	const rows = [...byId.values()].sort((x, y) =>
		x.id < y.id ? -1 : x.id > y.id ? 1 : 0,
	);
	const dependencies: DependencyDTO[] = [];
	const outside = new Map<string, boolean>();
	for (const r of rows) {
		if (r.fromProject === projectId && r.toProject === projectId) continue;
		outside.set(
			r.fromProject === projectId ? r.toProject : r.fromProject,
			false,
		);
	}
	for (const id of outside.keys())
		outside.set(id, await readable(ctx, actor, id));
	const counts = new Map<string, ExternalDependencyDTO>();
	for (const r of rows) {
		if (r.fromProject === projectId && r.toProject === projectId) {
			dependencies.push({ id: r.id, fromTaskId: r.from, toTaskId: r.to });
			continue;
		}
		const blocks = r.fromProject === projectId;
		if (!outside.get(blocks ? r.toProject : r.fromProject)) continue;
		const taskId = blocks ? r.from : r.to;
		const direction = blocks ? "blocks" : "blockedBy";
		const key = `${taskId}:${direction}`;
		const entry = counts.get(key);
		if (entry) entry.count++;
		else counts.set(key, { taskId, direction, count: 1 });
	}
	return { dependencies, external: [...counts.values()] };
}

async function readable(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
): Promise<boolean> {
	try {
		await loadProjectFor(ctx, actor, projectId, "project.read");
		return true;
	} catch (e) {
		if (e instanceof PulsoError) return false;
		throw e;
	}
}
