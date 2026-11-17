import {
	type DependencyDTO,
	type ExternalDependencyDTO,
	type ProjectDependenciesDTO,
	PulsoError,
} from "@cactusdeck/pulso-shared";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { Actor, Ctx } from "../ctx";
import { taskRelations, tasks } from "../db/schema";
import type { DbOrTx } from "../db/types";
import { loadProjectFor } from "./projects";

/** The transitive cycle search never reads more edges than this. */
export const MAX_CYCLE_EDGES = 5000;

const CHUNK = 500;

/** The ids of the tasks on a path from `from` to `to` through "blocks" edges, or why there is none. */
export type BlockPath =
	| { kind: "found"; path: string[] }
	| { kind: "none" }
	| { kind: "too_large" };

/**
 * Breadth-first search for a chain `from blocks … blocks to`. Only live
 * tasks count: an edge into a trashed task is ignored. Stops, without an
 * answer, after reading `MAX_CYCLE_EDGES` edges.
 */
export async function findBlockPath(
	db: DbOrTx,
	from: string,
	to: string,
): Promise<BlockPath> {
	const parent = new Map<string, string | null>([[from, null]]);
	let frontier = [from];
	let read = 0;
	while (frontier.length > 0) {
		const next: string[] = [];
		for (let i = 0; i < frontier.length; i += CHUNK) {
			const edges = await db
				.select({
					from: taskRelations.fromTaskId,
					to: taskRelations.toTaskId,
				})
				.from(taskRelations)
				.innerJoin(tasks, eq(tasks.id, taskRelations.toTaskId))
				.where(
					and(
						eq(taskRelations.type, "blocks"),
						isNull(tasks.deletedAt),
						inArray(taskRelations.fromTaskId, frontier.slice(i, i + CHUNK)),
					),
				);
			read += edges.length;
			if (read > MAX_CYCLE_EDGES) return { kind: "too_large" };
			for (const e of edges) {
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
				next.push(e.to);
			}
		}
		frontier = next;
	}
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
	const toTask = alias(tasks, "to_task");
	const rows = await ctx.db
		.select({
			id: taskRelations.id,
			from: taskRelations.fromTaskId,
			to: taskRelations.toTaskId,
			fromProject: tasks.projectId,
			toProject: toTask.projectId,
		})
		.from(taskRelations)
		.innerJoin(tasks, eq(tasks.id, taskRelations.fromTaskId))
		.innerJoin(toTask, eq(toTask.id, taskRelations.toTaskId))
		.where(
			and(
				eq(taskRelations.type, "blocks"),
				or(eq(tasks.projectId, projectId), eq(toTask.projectId, projectId)),
				isNull(tasks.deletedAt),
				isNull(toTask.deletedAt),
			),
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
	dependencies.sort((a, b) => (a.id < b.id ? -1 : 1));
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
