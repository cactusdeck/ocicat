import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	expectDefined,
	seedLabel,
	seedProject,
	seedTask,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx, openTestDb } from "../testing/harness";
import { isUniqueViolation } from "./errors";
import { migrate } from "./migrate";
import {
	attachments,
	commentMentions,
	commentReactions,
	comments,
	labels,
	projectKeys,
	projects,
	statuses,
	taskAssignees,
	taskEvents,
	taskLabels,
	taskRelations,
	tasks,
	users,
	workspaces,
} from "./schema";

const rejection = async (p: PromiseLike<unknown>) =>
	Promise.resolve(p).then(
		() => null,
		(e: unknown) => e,
	);

describe("migration 0002", () => {
	it("applies three tags on an empty database", async () => {
		const db = await openTestDb();
		const { applied } = await migrate(db);
		expect(applied).toHaveLength(3);
		expect(applied[2]).toBe("0002_projects_tasks");
	});
});

describe("projects and tasks tables", () => {
	it("rejects a repeated (project, number) and a repeated (project, rank)", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const { project, statuses: sts } = await seedProject(ctx, {
			workspaceId: ws.id,
		});
		const status = expectDefined(sts[0]);
		const first = await seedTask(ctx, {
			projectId: project.id,
			statusId: status.id,
		});
		const dup = (over: object) => ({
			...first,
			id: crypto.randomUUID(),
			...over,
		});
		const sameNumber = await rejection(
			ctx.db.insert(tasks).values(dup({ rank: "zzz" })),
		);
		expect(isUniqueViolation(sameNumber)).toBe(true);
		const sameRank = await rejection(
			ctx.db.insert(tasks).values(dup({ number: 99 })),
		);
		expect(isUniqueViolation(sameRank)).toBe(true);
	});

	it("rejects a repeated (workspace, key) in project_keys", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const { project } = await seedProject(ctx, {
			workspaceId: ws.id,
			key: "PUL",
		});
		const err = await rejection(
			ctx.db.insert(projectKeys).values({
				workspaceId: ws.id,
				key: "PUL",
				projectId: project.id,
				createdAt: 0,
			}),
		);
		expect(isUniqueViolation(err)).toBe(true);
	});

	it("seedTask takes consecutive numbers, ranks at the end and bumps next_number", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const { project, statuses: sts } = await seedProject(ctx, {
			workspaceId: ws.id,
		});
		const statusId = expectDefined(sts[0]).id;
		const a = await seedTask(ctx, { projectId: project.id, statusId });
		const b = await seedTask(ctx, { projectId: project.id, statusId });
		expect([a.number, b.number]).toEqual([1, 2]);
		expect(a.rank < b.rank).toBe(true);
		const [row] = await ctx.db
			.select()
			.from(projects)
			.where(eq(projects.id, project.id));
		expect(row?.nextNumber).toBe(3);
		expect(sts).toHaveLength(5);
	});

	it("deleting the workspace empties every dependent table", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const user = await seedUser(ctx);
		const { project, statuses: sts } = await seedProject(ctx, {
			workspaceId: ws.id,
		});
		const task = await seedTask(ctx, {
			projectId: project.id,
			statusId: expectDefined(sts[0]).id,
		});
		const other = await seedTask(ctx, {
			projectId: project.id,
			statusId: expectDefined(sts[0]).id,
			parentId: task.id,
		});
		const label = await seedLabel(ctx, { workspaceId: ws.id });
		const commentId = crypto.randomUUID();
		await ctx.db.insert(comments).values({
			id: commentId,
			taskId: task.id,
			authorId: user.id,
			body: "hi",
			createdAt: 1,
		});
		await ctx.db.insert(commentMentions).values({ commentId, userId: user.id });
		await ctx.db
			.insert(commentReactions)
			.values({ commentId, userId: user.id, reaction: "+1", createdAt: 1 });
		await ctx.db.insert(taskEvents).values({
			id: crypto.randomUUID(),
			taskId: task.id,
			actorId: user.id,
			via: "web",
			kind: "created",
			data: "{}",
			createdAt: 1,
		});
		await ctx.db.insert(attachments).values({
			id: crypto.randomUUID(),
			taskId: task.id,
			uploadedBy: user.id,
			name: "a.png",
			contentType: "image/png",
			size: 1,
			storageKey: "k1",
			createdAt: 1,
		});
		await ctx.db
			.insert(taskAssignees)
			.values({ taskId: task.id, userId: user.id, createdAt: 1 });
		await ctx.db
			.insert(taskLabels)
			.values({ taskId: task.id, labelId: label.id });
		await ctx.db.insert(taskRelations).values({
			id: crypto.randomUUID(),
			fromTaskId: task.id,
			toTaskId: other.id,
			type: "blocks",
			createdBy: user.id,
			createdAt: 1,
		});

		await ctx.db.delete(workspaces).where(eq(workspaces.id, ws.id));

		for (const table of [
			projects,
			projectKeys,
			statuses,
			tasks,
			taskEvents,
			comments,
			commentMentions,
			commentReactions,
			attachments,
			taskAssignees,
			taskLabels,
			taskRelations,
			labels,
		]) {
			expect(await ctx.db.select().from(table)).toHaveLength(0);
		}
	});

	it("keeps tasks when their author is deleted", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const user = await seedUser(ctx);
		const { project, statuses: sts } = await seedProject(ctx, {
			workspaceId: ws.id,
		});
		await seedTask(ctx, {
			projectId: project.id,
			statusId: expectDefined(sts[0]).id,
			createdBy: user.id,
		});
		await ctx.db.delete(users).where(eq(users.id, user.id));
		const [row] = await ctx.db.select().from(tasks);
		expect(row?.createdBy).toBeNull();
	});

	it("refuses to delete a status that still has tasks", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const { project, statuses: sts } = await seedProject(ctx, {
			workspaceId: ws.id,
		});
		const status = expectDefined(sts[0]);
		await seedTask(ctx, { projectId: project.id, statusId: status.id });
		const err = await rejection(
			ctx.db.delete(statuses).where(eq(statuses.id, status.id)),
		);
		expect(err).not.toBeNull();
		expect(
			await ctx.db.select().from(statuses).where(eq(statuses.id, status.id)),
		).toHaveLength(1);
	});

	it("deleting a parent task leaves the child with parent_id null", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const { project, statuses: sts } = await seedProject(ctx, {
			workspaceId: ws.id,
		});
		const statusId = expectDefined(sts[0]).id;
		const parent = await seedTask(ctx, { projectId: project.id, statusId });
		const child = await seedTask(ctx, {
			projectId: project.id,
			statusId,
			parentId: parent.id,
		});
		await ctx.db.delete(tasks).where(eq(tasks.id, parent.id));
		const [row] = await ctx.db
			.select()
			.from(tasks)
			.where(eq(tasks.id, child.id));
		expect(row?.parentId).toBeNull();
	});
});
