import { describe, expect, it } from "vitest";
import { projectMembers, taskRelations, tasks } from "../db/schema";
import {
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { updateProject } from "./projects";
import {
	getTask,
	getTaskById,
	listTasks,
	resolveTask,
	toTaskRefs,
} from "./taskReads";
import { createTask } from "./tasks";

describe("getTask / resolveTask", () => {
	it("opens by id and by any case of any key the project ever had", async () => {
		const { ctx, ana, ws, project } = await setupTasks();
		const t = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "First",
		});
		await updateProject(ctx, as(ana.id), project.id, { key: "WEB" });
		for (const ref of ["PUL-1", "pul-1", "WEB-1", t.id]) {
			const got = await getTask(ctx, as(ana.id), ws.id, ref);
			expect(got.id).toBe(t.id);
			expect(got.ref).toBe("WEB-1");
		}
		const e = await rejection(getTask(ctx, as(ana.id), ws.id, "WEB-9"));
		expect(e?.code).toBe("not_found");
		expect((await getTaskById(ctx, as(ana.id), t.id)).project.key).toBe("WEB");
	});

	it("does not resolve a task of another workspace", async () => {
		const { ctx, ana, ws, project } = await setupTasks();
		const t = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "x",
		});
		await expect(resolveTask(ctx.db, "other", t.id)).rejects.toMatchObject({
			code: "not_found",
		});
		expect(ws.id).not.toBe("other");
	});

	it("lists no attachments when there are none and omits relations the reader cannot see", async () => {
		const { ctx, ana, bob, ws, project } = await setupTasks();
		const hiddenProject = await seedProject(ctx, {
			workspaceId: ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		const secret = await seedTask(ctx, {
			projectId: hiddenProject.project.id,
			statusId: hiddenProject.statuses[0]?.id ?? "",
			title: "Secret",
		});
		const t = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Visible",
		});
		const other = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Another",
		});
		await ctx.db.insert(taskRelations).values([
			{
				id: "r1",
				fromTaskId: t.id,
				toTaskId: secret.id,
				type: "blocks",
				createdBy: null,
				createdAt: 0,
			},
			{
				id: "r2",
				fromTaskId: other.id,
				toTaskId: t.id,
				type: "relates",
				createdBy: null,
				createdAt: 1,
			},
		]);
		const asBob = await getTaskById(ctx, as(bob.id), t.id);
		expect(asBob.attachments).toEqual([]);
		expect(asBob.hiddenRelationCount).toBe(1);
		expect(asBob.relations).toHaveLength(1);
		expect(asBob.relations[0]).toMatchObject({
			direction: "incoming",
			type: "relates",
			task: { ref: "PUL-2" },
		});
		const asAna = await getTaskById(ctx, as(ana.id), t.id);
		expect(asAna.relations).toHaveLength(2);
		expect(asAna.hiddenRelationCount).toBe(0);
		const refs = await toTaskRefs(ctx, as(bob.id), ctx.db, [
			secret.id,
			other.id,
		]);
		expect(refs.visible.map((r) => r.ref)).toEqual(["PUL-2"]);
		expect(refs.hidden).toBe(1);
	});

	it("counts sub-tasks without canceled ones and lists them by rank", async () => {
		const { ctx, ana, project, status } = await setupTasks();
		const parent = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Parent",
		});
		const mk = (title: string, statusName?: string) =>
			createTask(ctx, as(ana.id), {
				projectId: project.id,
				title,
				parentId: parent.id,
				...(statusName ? { statusId: status(statusName).id } : {}),
			});
		const a = await mk("A");
		await mk("B", "Hecho");
		await mk("C", "Cancelado");
		const detail = await getTaskById(ctx, as(ana.id), parent.id);
		expect(detail.subtasks).toEqual({ total: 2, done: 1 });
		expect(detail.subtaskRefs[0]?.id).toBe(a.id);
		expect(detail.subtaskRefs).toHaveLength(3);
	});
});

describe("access: nobody without access learns anything", () => {
	it("answers not_found on detail (id and ref) and list for a restricted project", async () => {
		const { ctx, ana, bob, ws, project } = await setupTasks({
			visibility: "restricted",
		});
		const t = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Secret title",
		});
		for (const ref of [t.id, "PUL-1", "nope"]) {
			const e = await rejection(getTask(ctx, as(bob.id), ws.id, ref));
			expect(e?.code).toBe("not_found");
			expect(e?.text?.es).toBe("No encontramos esa tarea");
		}
		const byId = await rejection(getTaskById(ctx, as(bob.id), t.id));
		expect(byId?.code).toBe("not_found");
		const list = await rejection(
			listTasks(ctx, as(bob.id), { projectId: project.id, limit: 10 }),
		);
		expect(list?.code).toBe("not_found");
		// Granting access opens every door.
		await ctx.db
			.insert(projectMembers)
			.values({ projectId: project.id, userId: bob.id, createdAt: 0 });
		expect((await getTask(ctx, as(bob.id), ws.id, "PUL-1")).title).toBe(
			"Secret title",
		);
	});

	it("keeps out a member removed from the workspace and a guest without a grant", async () => {
		const { ctx, ana, ws, project } = await setupTasks();
		const guest = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: guest.id,
			role: "guest",
		});
		const t = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "x",
		});
		const e = await rejection(getTaskById(ctx, as(guest.id), t.id));
		expect(e?.code).toBe("not_found");
		const stranger = await seedUser(ctx);
		const e2 = await rejection(getTaskById(ctx, as(stranger.id), t.id));
		expect(e2?.code).toBe("not_found");
		expect(
			await ctx.db
				.select()
				.from(tasks)
				.then((r) => r.length),
		).toBe(1);
	});
});

describe("listTasks", () => {
	async function seven() {
		const f = await setupTasks();
		const titles = [
			"Fix Login",
			"Payments",
			"Design 100% ready",
			"Task_with_underscore",
			"Another",
			"More",
			"Final",
		];
		const made = [];
		for (const title of titles)
			made.push(
				await createTask(f.ctx, as(f.ana.id), {
					projectId: f.project.id,
					title,
					description: "long text",
				}),
			);
		return { ...f, made };
	}

	it("pages by rank with a cursor and a stable total", async () => {
		const { ctx, ana, project, made } = await seven();
		const p1 = await listTasks(ctx, as(ana.id), {
			projectId: project.id,
			limit: 3,
		});
		expect(p1.items).toHaveLength(3);
		expect(p1.total).toBe(7);
		expect(p1.nextCursor).not.toBeNull();
		const p2 = await listTasks(ctx, as(ana.id), {
			projectId: project.id,
			limit: 3,
			cursor: p1.nextCursor ?? undefined,
		});
		const p3 = await listTasks(ctx, as(ana.id), {
			projectId: project.id,
			limit: 3,
			cursor: p2.nextCursor ?? undefined,
		});
		expect([p2.items.length, p3.items.length]).toEqual([3, 1]);
		expect(p3.nextCursor).toBeNull();
		expect(p3.total).toBe(7);
		expect([...p1.items, ...p2.items, ...p3.items].map((i) => i.id)).toEqual(
			made.map((m) => m.id),
		);
	});

	it("rejects an unreadable cursor and a list without description", async () => {
		const { ctx, ana, project } = await seven();
		const e = await rejection(
			listTasks(ctx, as(ana.id), {
				projectId: project.id,
				limit: 3,
				cursor: "%%%",
			}),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("cursor");
		const e2 = await rejection(
			listTasks(ctx, as(ana.id), {
				projectId: project.id,
				limit: 3,
				cursor: "WzFd",
			}),
		);
		expect(e2?.details?.field).toBe("cursor");
		const page = await listTasks(ctx, as(ana.id), {
			projectId: project.id,
			limit: 2,
		});
		for (const item of page.items) expect("description" in item).toBe(false);
	});

	it("searches ignoring accents and case, or by exact reference", async () => {
		const { ctx, ana, project, made } = await seven();
		const login = await listTasks(ctx, as(ana.id), {
			projectId: project.id,
			q: "logín",
			limit: 10,
		});
		expect(login.items.map((i) => i.title)).toEqual(["Fix Login"]);
		const ref = await listTasks(ctx, as(ana.id), {
			projectId: project.id,
			q: "PUL-2",
			limit: 10,
		});
		expect(ref.items.map((i) => i.id)).toEqual([made[1]?.id]);
		expect(ref.total).toBe(1);
		const lower = await listTasks(ctx, as(ana.id), {
			projectId: project.id,
			q: "pul-2",
			limit: 10,
		});
		expect(lower.total).toBe(1);
	});

	it("treats % and _ literally and never lets them act as wildcards", async () => {
		const { ctx, ana, project } = await seven();
		const q = async (text: string) =>
			(
				await listTasks(ctx, as(ana.id), {
					projectId: project.id,
					q: text,
					limit: 20,
				})
			).items.map((i) => i.title);
		expect(await q("%")).toEqual(["Design 100% ready"]);
		expect(await q("_")).toEqual(["Task_with_underscore"]);
		expect(await q("t_r")).toEqual([]);
		expect(await q("\\")).toEqual([]);
	});

	it("filters by status and parent and skips deleted tasks", async () => {
		const { ctx, ana, project, made, status } = await seven();
		const child = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Child",
			parentId: made[0]?.id,
			statusId: status("En curso").id,
		});
		const byParent = await listTasks(ctx, as(ana.id), {
			projectId: project.id,
			parentId: made[0]?.id ?? "",
			limit: 10,
		});
		expect(byParent.items.map((i) => i.id)).toEqual([child.id]);
		const byStatus = await listTasks(ctx, as(ana.id), {
			projectId: project.id,
			statusId: status("En curso").id,
			limit: 10,
		});
		expect(byStatus.total).toBe(1);
		const { deleteTask } = await import("./tasks");
		await deleteTask(ctx, as(ana.id), child.id);
		expect(
			(await listTasks(ctx, as(ana.id), { projectId: project.id, limit: 50 }))
				.total,
		).toBe(7);
	});

	it("reports sub-task counts and assignees per item", async () => {
		const { ctx, ana, project, made, status } = await seven();
		await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Done one",
			parentId: made[0]?.id,
			statusId: status("Hecho").id,
			assigneeIds: [ana.id],
		});
		const page = await listTasks(ctx, as(ana.id), {
			projectId: project.id,
			limit: 50,
		});
		expect(page.items[0]?.subtasks).toEqual({ total: 1, done: 1 });
		expect(page.items.at(-1)?.assigneeIds).toEqual([ana.id]);
	});
});
