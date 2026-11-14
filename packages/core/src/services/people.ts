import type { PersonDTO } from "@cactusdeck/pulso-shared";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	comments,
	memberships,
	taskAssignees,
	taskEvents,
	tasks,
	users,
} from "../db/schema";
import { can } from "../policy";
import { agentColor } from "./agents";
import { loadProjectFor, projectResource } from "./projects";

/** Ids of everyone that appears in the project's live tasks, whatever their access today. */
async function peopleInTasks(
	ctx: Ctx,
	projectId: string,
): Promise<Set<string>> {
	const live = and(eq(tasks.projectId, projectId), isNull(tasks.deletedAt));
	const [assignees, primary, authors, actors] = await Promise.all([
		ctx.db
			.select({ id: taskAssignees.userId })
			.from(taskAssignees)
			.innerJoin(tasks, eq(tasks.id, taskAssignees.taskId))
			.where(live),
		ctx.db
			.select({ id: tasks.primaryAssigneeId })
			.from(tasks)
			.where(and(live, isNotNull(tasks.primaryAssigneeId))),
		ctx.db
			.select({ id: comments.authorId })
			.from(comments)
			.innerJoin(tasks, eq(tasks.id, comments.taskId))
			.where(and(live, isNotNull(comments.authorId))),
		ctx.db
			.select({ id: taskEvents.actorId })
			.from(taskEvents)
			.innerJoin(tasks, eq(tasks.id, taskEvents.taskId))
			.where(and(live, isNotNull(taskEvents.actorId))),
	]);
	const ids = new Set<string>();
	for (const r of [...assignees, ...primary, ...authors, ...actors])
		if (r.id !== null) ids.add(r.id);
	return ids;
}

/**
 * Who can see the project, plus whoever shows up in its tasks even without
 * access today (`hasAccess: false`). Never includes emails.
 */
export async function listProjectPeople(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
): Promise<PersonDTO[]> {
	const project = await loadProjectFor(ctx, actor, projectId, "project.read");
	const resource = projectResource(project);
	const members = await ctx.db
		.select({ id: memberships.userId })
		.from(memberships)
		.where(eq(memberships.workspaceId, project.workspaceId));
	const inTasks = await peopleInTasks(ctx, project.id);
	const candidates = [...new Set([...members.map((m) => m.id), ...inTasks])];
	if (candidates.length === 0) return [];
	const rows = await ctx.db
		.select({
			id: users.id,
			name: users.name,
			avatarUrl: users.avatarUrl,
			kind: users.kind,
			avatarColor: users.avatarColor,
			disabledAt: users.disabledAt,
			role: memberships.role,
		})
		.from(users)
		.leftJoin(
			memberships,
			and(
				eq(memberships.userId, users.id),
				eq(memberships.workspaceId, project.workspaceId),
			),
		)
		.where(inArray(users.id, candidates));
	const people: PersonDTO[] = [];
	for (const r of rows) {
		const hasAccess = await can(
			ctx,
			{ kind: "user", userId: r.id, via: "web" },
			"project.read",
			resource,
		);
		if (!hasAccess && !inTasks.has(r.id)) continue;
		people.push({
			id: r.id,
			name: r.name,
			avatarUrl: r.avatarUrl,
			kind: r.kind as PersonDTO["kind"],
			...(r.kind === "agent"
				? { avatarColor: agentColor(r.id, r.avatarColor) }
				: {}),
			disabled: r.disabledAt !== null,
			role: r.role as PersonDTO["role"],
			hasAccess,
		});
	}
	return people.sort(
		(a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
	);
}
