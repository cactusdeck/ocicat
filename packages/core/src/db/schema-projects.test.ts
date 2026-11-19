import { NotificationKind } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	expectDefined,
	makeNotification,
	makeView,
	seedLabel,
	seedProject,
	seedTask,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx, openTestDb, testDialect } from "../testing/harness";
import { replayTables } from "../testing/replay";
import { isUniqueViolation } from "./errors";
import { migrate } from "./migrate";
import { migrations } from "./migrations.generated";
import {
	attachments,
	commentMentions,
	commentReactions,
	comments,
	labels,
	notifications,
	projectKeys,
	projects,
	statuses,
	taskAssignees,
	taskEvents,
	taskLabels,
	taskRelations,
	tasks,
	users,
	views,
	workspaces,
} from "./schema";

const rejection = async (p: PromiseLike<unknown>) =>
	Promise.resolve(p).then(
		() => null,
		(e: unknown) => e,
	);

// The SQLite migration history (replayTables reads SQLite catalogs); the
// PostgreSQL history starts at its one base migration (migrate.test.ts).
describe.skipIf(testDialect() === "postgres")(
	"migrations 0002, 0003 and 0004",
	() => {
		it("applies every tag on an empty database", async () => {
			const db = await openTestDb();
			const { applied } = await migrate(db);
			expect(applied).toHaveLength(migrations.length);
			expect(applied[2]).toBe("0002_projects_tasks");
			expect(applied[3]).toBe("0003_views");
			expect(applied[4]).toBe("0004_notifications");
		});

		it("keeps the data of a plan-03 database when 0004 is applied", async () => {
			const db = await openTestDb();
			const upToPlan03 = migrations.slice(0, 4);
			expect(upToPlan03[3]?.tag).toBe("0003_views");
			await migrate(db, { migrations: upToPlan03 });
			// the fixtures write every current column: seed a current database, replay into the old one
			const src = await createTestCtx();
			const ws = await seedWorkspace(src);
			const user = await seedUser(src);
			const { project, statuses: sts } = await seedProject(src, {
				workspaceId: ws.id,
			});
			const task = await seedTask(src, {
				projectId: project.id,
				statusId: expectDefined(sts[0]).id,
			});
			const view = await makeView(src, {
				workspaceId: ws.id,
				projectId: project.id,
				ownerId: user.id,
			});
			await replayTables(src.db, db, [
				"users",
				"workspaces",
				"projects",
				"project_keys",
				"statuses",
				"tasks",
				"views",
			]);
			const { applied } = await migrate(db);
			expect(applied.slice(0, 1)).toEqual(["0004_notifications"]);
			expect(await db.select().from(tasks)).toEqual([
				{
					...task,
					type: "task",
					epicId: null,
					cycleId: null,
					milestoneId: null,
				}, // columns added by 0010_task_types, 0013_cycles and 0014_milestones
			]);
			expect(await db.select().from(views)).toEqual([view]);
			const note = await makeNotification(
				{ db },
				{ userId: user.id, workspaceId: ws.id, taskId: task.id },
			);
			expect(await db.select().from(notifications)).toEqual([note]);
		});

		it("keeps the data of a plan-02 database when 0003 is applied", async () => {
			const db = await openTestDb();
			const upToPlan02 = migrations.slice(0, 3);
			expect(upToPlan02[2]?.tag).toBe("0002_projects_tasks");
			await migrate(db, { migrations: upToPlan02 });
			const src = await createTestCtx();
			const ws = await seedWorkspace(src);
			const user = await seedUser(src);
			const { project } = await seedProject(src, { workspaceId: ws.id });
			await replayTables(src.db, db, [
				"users",
				"workspaces",
				"projects",
				"project_keys",
				"statuses",
			]);
			const { applied } = await migrate(db);
			expect(applied.slice(0, 2)).toEqual(["0003_views", "0004_notifications"]);
			expect(await db.select().from(projects)).toEqual([
				{ ...project, cyclesEnabled: false, cycleWeeks: 2, background: null }, // columns added by 0013_cycles and 0016_board_backgrounds
			]);
			expect(await db.select().from(users)).toHaveLength(1);
			const view = await makeView(
				{ db },
				{ workspaceId: ws.id, projectId: project.id, ownerId: user.id },
			);
			expect(await db.select().from(views)).toEqual([view]);
		});
	},
);

describe("views table", () => {
	it("deletes a project's views with the project and keeps the workspace's", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const user = await seedUser(ctx);
		const { project } = await seedProject(ctx, { workspaceId: ws.id });
		await makeView(ctx, {
			workspaceId: ws.id,
			projectId: project.id,
			ownerId: user.id,
		});
		const wide = await makeView(ctx, {
			workspaceId: ws.id,
			projectId: null,
			ownerId: user.id,
		});
		await ctx.db.delete(projects).where(eq(projects.id, project.id));
		expect(await ctx.db.select().from(views)).toEqual([wide]);
	});

	it("deletes the views with their workspace", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const user = await seedUser(ctx);
		await makeView(ctx, { workspaceId: ws.id, ownerId: user.id });
		await ctx.db.delete(workspaces).where(eq(workspaces.id, ws.id));
		expect(await ctx.db.select().from(views)).toEqual([]);
	});

	// A foreign-key action cannot tell personal views from shared ones, so the
	// schema keeps `set null` and views.ts (plan 03, task 4) must never return
	// a personal view whose owner is null and must delete them when it removes
	// a person. This test pins the schema half of that contract.
	it("leaves owner_id null when the person is deleted", async () => {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const user = await seedUser(ctx);
		const view = await makeView(ctx, {
			workspaceId: ws.id,
			ownerId: user.id,
			shared: true,
		});
		await ctx.db.delete(users).where(eq(users.id, user.id));
		expect(await ctx.db.select().from(views)).toEqual([
			{ ...view, ownerId: null },
		]);
	});

	it("rejects a view of an unknown workspace", async () => {
		const ctx = await createTestCtx();
		const user = await seedUser(ctx);
		const err = await rejection(
			makeView(ctx, { workspaceId: "nope", ownerId: user.id }),
		);
		expect(err).not.toBeNull();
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

describe("notifications table", () => {
	async function setUp() {
		const ctx = await createTestCtx();
		const ws = await seedWorkspace(ctx);
		const user = await seedUser(ctx);
		const actor = await seedUser(ctx);
		const { project, statuses: sts } = await seedProject(ctx, {
			workspaceId: ws.id,
		});
		const task = await seedTask(ctx, {
			projectId: project.id,
			statusId: expectDefined(sts[0]).id,
		});
		return { ctx, ws, user, actor, task };
	}

	it("builds the fixture with a kind the shared schema accepts", async () => {
		const { ctx, ws, user, task } = await setUp();
		const note = await makeNotification(ctx, {
			userId: user.id,
			workspaceId: ws.id,
			taskId: task.id,
		});
		expect(NotificationKind.parse(note.kind)).toBe(note.kind);
		expect(note.readAt).toBeNull();
		expect(note.commentId).toBeNull();
		expect(note.actorId).toBeNull();
	});

	it("deletes the notifications of a deleted task", async () => {
		const { ctx, ws, user, task } = await setUp();
		await makeNotification(ctx, {
			userId: user.id,
			workspaceId: ws.id,
			taskId: task.id,
		});
		await ctx.db.delete(tasks).where(eq(tasks.id, task.id));
		expect(await ctx.db.select().from(notifications)).toEqual([]);
	});

	it("leaves comment_id null when the comment is deleted", async () => {
		const { ctx, ws, user, task } = await setUp();
		const commentId = crypto.randomUUID();
		await ctx.db.insert(comments).values({
			id: commentId,
			taskId: task.id,
			authorId: user.id,
			body: "hi",
			createdAt: 1,
			editedAt: null,
		});
		const note = await makeNotification(ctx, {
			userId: user.id,
			workspaceId: ws.id,
			taskId: task.id,
			commentId,
		});
		await ctx.db.delete(comments).where(eq(comments.id, commentId));
		expect(await ctx.db.select().from(notifications)).toEqual([
			{ ...note, commentId: null },
		]);
	});

	it("leaves actor_id null when the actor is deleted", async () => {
		const { ctx, ws, user, actor, task } = await setUp();
		const note = await makeNotification(ctx, {
			userId: user.id,
			workspaceId: ws.id,
			taskId: task.id,
			actorId: actor.id,
		});
		await ctx.db.delete(users).where(eq(users.id, actor.id));
		expect(await ctx.db.select().from(notifications)).toEqual([
			{ ...note, actorId: null },
		]);
	});

	it("deletes the notifications of a deleted recipient and of a deleted workspace", async () => {
		const { ctx, ws, user, task } = await setUp();
		await makeNotification(ctx, {
			userId: user.id,
			workspaceId: ws.id,
			taskId: task.id,
		});
		await ctx.db.delete(users).where(eq(users.id, user.id));
		expect(await ctx.db.select().from(notifications)).toEqual([]);
		const other = await seedUser(ctx);
		await makeNotification(ctx, {
			userId: other.id,
			workspaceId: ws.id,
			taskId: task.id,
		});
		await ctx.db.delete(workspaces).where(eq(workspaces.id, ws.id));
		expect(await ctx.db.select().from(notifications)).toEqual([]);
	});

	it("rejects a notification of an unknown task", async () => {
		const { ctx, ws, user } = await setUp();
		const err = await rejection(
			makeNotification(ctx, {
				userId: user.id,
				workspaceId: ws.id,
				taskId: "nope",
			}),
		);
		expect(err).not.toBeNull();
	});
});
