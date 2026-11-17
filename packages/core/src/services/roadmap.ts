import {
	formatTaskRef,
	ROADMAP_EPICS_PER_PROJECT,
	type RoadmapDTO,
} from "@cactusdeck/pulso-shared";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { tasks } from "../db/schema";
import { assertCan } from "../policy";
import { toProjectBriefDTO } from "./mappers";
import { canSeeMilestones } from "./milestoneAccess";
import { listMilestones } from "./milestones";
import { progressOfEpics } from "./progress";
import { readableProjects } from "./projects";
import { resolveWorkspace } from "./workspaces";

/**
 * What the roadmap draws (read-only): per readable, unarchived project its
 * epics (up to 200, dated ones first) with the progress of their tasks, and
 * the open milestones. Whoever does not see milestones (a guest) gets none,
 * with no sign they exist.
 */
export async function listRoadmap(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
): Promise<RoadmapDTO> {
	const ws = await resolveWorkspace(ctx.db, wsRef);
	await assertCan(ctx, actor, "workspace.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const readable = await readableProjects(ctx, actor, ws.id);
	const groups: RoadmapDTO["projects"] = [];
	for (const project of readable) {
		const rows = await ctx.db
			.select()
			.from(tasks)
			.where(
				and(
					eq(tasks.projectId, project.id),
					eq(tasks.type, "epic"),
					isNull(tasks.deletedAt),
				),
			)
			.orderBy(
				asc(isNull(tasks.startDate)),
				asc(tasks.startDate),
				asc(tasks.number),
			)
			.limit(ROADMAP_EPICS_PER_PROJECT);
		if (rows.length === 0) continue;
		const progress = await progressOfEpics(
			ctx.db,
			rows.map((r) => r.id),
		);
		groups.push({
			project: toProjectBriefDTO(project),
			epics: rows.flatMap((r) => {
				const p = progress.get(r.id);
				return p
					? [
							{
								ref: formatTaskRef(project.key, r.number),
								title: r.title,
								startDate: r.startDate,
								dueDate: r.dueDate,
								progress: p,
							},
						]
					: [];
			}),
		});
	}
	const milestones = (await canSeeMilestones(ctx, actor, ws.id))
		? await listMilestones(ctx, actor, ws.id)
		: [];
	return { projects: groups, milestones };
}
