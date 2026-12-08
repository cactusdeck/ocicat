import { asc, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { taskEvents, tasks } from "../db/schema";
import {
	seedLabel,
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { deleteStatus } from "./statuses";
import { getTaskById } from "./taskReads";
import {
	createTask,
	deleteTask,
	findDeletedTask,
	moveTask,
	restoreTask,
	updateTask,
} from "./tasks";

// Lets one test force the rank a move computes, to provoke a unique collision.
const forced = vi.hoisted(() => ({ rank: null as string | null }));
vi.mock("./taskRank", async (importOriginal) => {
	const real = await importOriginal<typeof import("./taskRank")>();
	return {
		...real,
		rankAfter: async (...args: Parameters<typeof real.rankAfter>) =>
			forced.rank ?? real.rankAfter(...args),
	};
});

describe("createTask", () => {
	it("numbers tasks PUL-1..3 and defaults to the first unstarted status", async () => {
		const { ctx, ana, project, status } = await setupTasks();
		const made = [];
		for (const title of ["Uno", "Dos", "Tres"])
			made.push(
				await createTask(ctx, as(ana.id), { projectId: project.id, title }),
			);
		expect(made.map((t) => t.ref)).toEqual(["PUL-1", "PUL-2", "PUL-3"]);
		expect(made[0]?.statusId).toBe(status("Por hacer").id);
		expect(made[0]?.completedAt).toBeNull();
		expect(made[0]?.createdBy).toBe(ana.id);
		const ranks = made.map((t) => t.rank);
		expect([...ranks].sort()).toEqual(ranks);
		const events = await ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.taskId, made[0]?.id ?? ""));
		expect(events.map((e) => [e.kind, e.data])).toEqual([["created", "{}"]]);
	});

	it("gives 10 simultaneous creations the numbers 1..10 with no gaps or repeats", async () => {
		const { ctx, ana, project } = await setupTasks();
		const out = await Promise.all(
			Array.from({ length: 10 }, (_, i) =>
				createTask(ctx, as(ana.id), { projectId: project.id, title: `T${i}` }),
			),
		);
		expect(out.map((t) => t.number).sort((a, b) => a - b)).toEqual([
			1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
		]);
		expect(new Set(out.map((t) => t.rank)).size).toBe(10);
	});

	it("sets completedAt when created in a done status", async () => {
		const { ctx, ana, project, status } = await setupTasks();
		const t = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Ya hecha",
			statusId: status("Hecho").id,
		});
		expect(t.completedAt).toBe(ctx.now());
	});

	it("rejects a status of another project with the valid list", async () => {
		const { ctx, ana, project } = await setupTasks();
		const e = await rejection(
			createTask(ctx, as(ana.id), {
				projectId: project.id,
				title: "x",
				statusId: "nope",
			}),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("statusId");
		expect(Array.isArray(e?.details?.valid)).toBe(true);
	});

	it("keeps assignees, primary, labels and a same-project parent", async () => {
		const { ctx, ana, bob, ws, project } = await setupTasks();
		const label = await seedLabel(ctx, { workspaceId: ws.id });
		const parent = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Padre",
		});
		const t = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Hija",
			assigneeIds: [ana.id, bob.id],
			primaryAssigneeId: bob.id,
			labelIds: [label.id],
			parentId: parent.id,
			priority: "high",
			estimate: 3,
			startDate: "2026-02-01",
			dueDate: "2026-02-10",
		});
		expect([...t.assigneeIds].sort()).toEqual([ana.id, bob.id].sort());
		expect(t.primaryAssigneeId).toBe(bob.id);
		expect(t.labelIds).toEqual([label.id]);
		expect(t.parent?.ref).toBe("PUL-1");
		expect(t.priority).toBe("high");
		const [row] = await ctx.db.select().from(tasks).where(eq(tasks.id, t.id));
		expect(row?.searchText).toBe("hija");
	});

	it("rejects bad assignees (guest, disabled, no access) with details.invalid", async () => {
		const { ctx, ana, ws, project } = await setupTasks({
			visibility: "restricted",
		});
		const guest = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: guest.id,
			role: "guest",
		});
		const off = await seedUser(ctx, { disabledAt: ctx.now() });
		await seedMembership(ctx, { workspaceId: ws.id, userId: off.id });
		const noAccess = await seedUser(ctx);
		await seedMembership(ctx, { workspaceId: ws.id, userId: noAccess.id });
		const bad = [guest.id, off.id, noAccess.id];
		const e = await rejection(
			createTask(ctx, as(ana.id), {
				projectId: project.id,
				title: "x",
				assigneeIds: [ana.id, ...bad],
			}),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("assigneeIds");
		expect(
			[...((e?.details?.invalid as string[] | undefined) ?? [])].sort(),
		).toEqual([...bad].sort());
	});

	it("rejects foreign labels and parents of another project or deleted", async () => {
		const { ctx, ana, project } = await setupTasks();
		const e1 = await rejection(
			createTask(ctx, as(ana.id), {
				projectId: project.id,
				title: "x",
				labelIds: ["missing"],
			}),
		);
		expect(e1?.details?.field).toBe("labelIds");
		const e2 = await rejection(
			createTask(ctx, as(ana.id), {
				projectId: project.id,
				title: "x",
				parentId: "missing",
			}),
		);
		expect(e2?.details?.field).toBe("parentId");
	});

	it("is forbidden for a guest with a grant and not_found without access", async () => {
		const { ctx, ws, project, bob } = await setupTasks({
			visibility: "restricted",
		});
		const guest = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: guest.id,
			role: "guest",
		});
		const { projectMembers } = await import("../db/schema");
		await ctx.db
			.insert(projectMembers)
			.values({ projectId: project.id, userId: guest.id, createdAt: 0 });
		const forbidden = await rejection(
			createTask(ctx, as(guest.id), { projectId: project.id, title: "x" }),
		);
		expect(forbidden?.code).toBe("forbidden");
		const hidden = await rejection(
			createTask(ctx, as(bob.id), { projectId: project.id, title: "x" }),
		);
		expect(hidden?.code).toBe("not_found");
	});
});

const eventsOf = async (
	ctx: Awaited<ReturnType<typeof setupTasks>>["ctx"],
	taskId: string,
) =>
	(
		await ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.taskId, taskId))
			.orderBy(asc(taskEvents.createdAt), asc(taskEvents.id))
	)
		.filter((e) => e.kind !== "created")
		.sort((a, b) => a.createdAt - b.createdAt || a.kind.localeCompare(b.kind))
		.map((e) => ({
			kind: e.kind,
			data: JSON.parse(e.data) as Record<string, unknown>,
		}));

async function oneTask(extra: Record<string, unknown> = {}) {
	const f = await setupTasks();
	const t = await createTask(f.ctx, as(f.ana.id), {
		projectId: f.project.id,
		title: "Arreglar Login",
		...extra,
	});
	return { ...f, t };
}

describe("updateTask: fields", () => {
	it("leaves one event per changed field with from/to", async () => {
		const { ctx, ana, t } = await oneTask();
		const u = await updateTask(ctx, as(ana.id), t.id, {
			title: "Nuevo título",
			priority: "urgent",
		});
		expect(u.title).toBe("Nuevo título");
		expect(await eventsOf(ctx, t.id)).toEqual([
			{ kind: "priority", data: { from: "none", to: "urgent" } },
			{ kind: "title", data: { from: "Arreglar Login", to: "Nuevo título" } },
		]);
	});

	it("keeps search_text in sync with the title", async () => {
		const { ctx, ana, project, t } = await oneTask();
		await updateTask(ctx, as(ana.id), t.id, { title: "Pagos móviles" });
		const { listTasks } = await import("./taskReads");
		const found = await listTasks(ctx, as(ana.id), {
			projectId: project.id,
			q: "moviles",
			limit: 10,
		});
		expect(found.items.map((i) => i.id)).toEqual([t.id]);
		const old = await listTasks(ctx, as(ana.id), {
			projectId: project.id,
			q: "login",
			limit: 10,
		});
		expect(old.total).toBe(0);
	});

	it("writes nothing when nothing changes, even with empty lists", async () => {
		const { ctx, ana, t } = await oneTask();
		ctx.advance(60_000);
		const u = await updateTask(ctx, as(ana.id), t.id, {
			title: t.title,
			priority: "none",
			addAssigneeIds: [],
			removeLabelIds: [],
		});
		expect(u.updatedAt).toBe(t.updatedAt);
		expect(await eventsOf(ctx, t.id)).toEqual([]);
	});

	it("touches updatedAt only when something changed", async () => {
		const { ctx, ana, t } = await oneTask();
		ctx.advance(1000);
		const u = await updateTask(ctx, as(ana.id), t.id, { estimate: 5 });
		expect(u.updatedAt).toBe(t.updatedAt + 1000);
		expect((await eventsOf(ctx, t.id))[0]).toEqual({
			kind: "estimate",
			data: { from: null, to: 5 },
		});
	});

	it("sets and clears completedAt as the status category changes", async () => {
		const { ctx, ana, t, status } = await oneTask();
		const done = await updateTask(ctx, as(ana.id), t.id, {
			statusId: status("Hecho").id,
		});
		expect(done.completedAt).toBe(ctx.now());
		ctx.advance(5000);
		const back = await updateTask(ctx, as(ana.id), t.id, {
			statusId: status("En curso").id,
		});
		expect(back.completedAt).toBeNull();
		const events = await eventsOf(ctx, t.id);
		expect(events.map((e) => e.kind)).toEqual(["status", "status"]);
		expect(events.map((e) => e.data)).toEqual([
			{
				from: status("Por hacer").id,
				to: status("Hecho").id,
				fromName: "Por hacer",
				toName: "Hecho",
				fromCompletedAt: null,
			},
			{
				from: status("Hecho").id,
				to: status("En curso").id,
				fromName: "Hecho",
				toName: "En curso",
				fromCompletedAt: done.completedAt,
			},
		]);
		const e = await rejection(
			updateTask(ctx, as(ana.id), t.id, { statusId: "nope" }),
		);
		expect(e?.details?.field).toBe("statusId");
	});

	it("checks date order against the stored value", async () => {
		const { ctx, ana, t } = await oneTask({
			startDate: "2026-03-10",
			dueDate: "2026-03-20",
		});
		const e1 = await rejection(
			updateTask(ctx, as(ana.id), t.id, { dueDate: "2026-03-01" }),
		);
		expect(e1?.code).toBe("validation");
		expect(e1?.details?.field).toBe("dueDate");
		const e2 = await rejection(
			updateTask(ctx, as(ana.id), t.id, { startDate: "2026-04-01" }),
		);
		expect(e2?.details?.field).toBe("startDate");
		const ok = await updateTask(ctx, as(ana.id), t.id, { dueDate: null });
		expect(ok.dueDate).toBeNull();
	});

	it("merges description edits inside a fixed 10-minute window", async () => {
		const { ctx, ana, t } = await oneTask();
		const edit = (description: string) =>
			updateTask(ctx, as(ana.id), t.id, { description });
		await edit("uno");
		ctx.advance(5 * 60_000);
		await edit("dos");
		let ev = await eventsOf(ctx, t.id);
		expect(ev).toEqual([
			{ kind: "description", data: { from: "", to: "dos" } },
		]);
		ctx.advance(6 * 60_000); // t+11 min
		await edit("tres");
		ev = await eventsOf(ctx, t.id);
		expect(ev).toHaveLength(2);
		expect(ev[1]).toEqual({
			kind: "description",
			data: { from: "dos", to: "tres" },
		});
	});

	it("does not merge description edits of another person", async () => {
		const { ctx, ana, bob, t } = await oneTask();
		await updateTask(ctx, as(ana.id), t.id, { description: "a" });
		await updateTask(ctx, as(bob.id), t.id, { description: "b" });
		expect(await eventsOf(ctx, t.id)).toHaveLength(2);
	});

	it("is not_found for someone without access and conflict when archived", async () => {
		const { ctx, ana, bob, ws, t, project } = await oneTask();
		const { setProjectAccess, setProjectArchived } = await import("./projects");
		await setProjectAccess(ctx, as(ana.id), project.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [],
		});
		const e = await rejection(
			updateTask(ctx, as(bob.id), t.id, { title: "hack" }),
		);
		expect(e?.code).toBe("not_found");
		await setProjectArchived(ctx, as(ana.id), project.id, true);
		const c = await rejection(
			updateTask(ctx, as(ana.id), t.id, { title: "hack" }),
		);
		expect(c?.code).toBe("conflict");
		expect(ws.id).toBeTruthy();
	});
});

describe("updateTask: assignees and labels", () => {
	it("adds and removes assignees idempotently with events", async () => {
		const { ctx, ana, bob, t } = await oneTask();
		const u = await updateTask(ctx, as(ana.id), t.id, {
			addAssigneeIds: [bob.id, bob.id],
			primaryAssigneeId: bob.id,
		});
		expect(u.assigneeIds).toEqual([bob.id]);
		expect(u.primaryAssigneeId).toBe(bob.id);
		await updateTask(ctx, as(ana.id), t.id, { addAssigneeIds: [bob.id] });
		await updateTask(ctx, as(ana.id), t.id, { removeAssigneeIds: [ana.id] });
		expect(await eventsOf(ctx, t.id)).toEqual([
			{ kind: "assignee_added", data: { userId: bob.id } },
			{ kind: "primary_assignee", data: { from: null, to: bob.id } },
		]);
		ctx.advance(1);
		const r = await updateTask(ctx, as(ana.id), t.id, {
			removeAssigneeIds: [bob.id],
		});
		expect(r.assigneeIds).toEqual([]);
		expect(r.primaryAssigneeId).toBeNull();
		expect((await eventsOf(ctx, t.id)).slice(2)).toEqual([
			{ kind: "assignee_removed", data: { userId: bob.id } },
			{ kind: "primary_assignee", data: { from: bob.id, to: null } },
		]);
	});

	it("requires the primary to be among the assignees after the changes", async () => {
		const { ctx, ana, bob, t } = await oneTask();
		const e = await rejection(
			updateTask(ctx, as(ana.id), t.id, { primaryAssigneeId: bob.id }),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("primaryAssigneeId");
	});

	it("rejects added guests, disabled accounts and people without access", async () => {
		const { ctx, ana, ws, t } = await oneTask();
		const guest = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: guest.id,
			role: "guest",
		});
		const off = await seedUser(ctx, { disabledAt: ctx.now() });
		await seedMembership(ctx, { workspaceId: ws.id, userId: off.id });
		const stranger = await seedUser(ctx);
		const bad = [guest.id, off.id, stranger.id];
		const e = await rejection(
			updateTask(ctx, as(ana.id), t.id, { addAssigneeIds: bad }),
		);
		expect(e?.details?.field).toBe("assigneeIds");
		expect(
			[...((e?.details?.invalid as string[] | undefined) ?? [])].sort(),
		).toEqual([...bad].sort());
	});

	it("caps the total of assignees and of labels at 20 across several updates", async () => {
		const { ctx, ana, ws, t } = await oneTask();
		const people = [];
		for (let i = 0; i < 21; i++) {
			const u = await seedUser(ctx);
			await seedMembership(ctx, { workspaceId: ws.id, userId: u.id });
			people.push(u.id);
		}
		await updateTask(ctx, as(ana.id), t.id, {
			addAssigneeIds: people.slice(0, 20),
		});
		const e = await rejection(
			updateTask(ctx, as(ana.id), t.id, { addAssigneeIds: people.slice(20) }),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("assigneeIds");
		expect(e?.details?.limit).toBe(20);
		// Swapping one for another stays within the cap.
		await updateTask(ctx, as(ana.id), t.id, {
			addAssigneeIds: people.slice(20),
			removeAssigneeIds: people.slice(0, 1),
		});

		const labelIds = [];
		for (let i = 0; i < 21; i++)
			labelIds.push(
				(await seedLabel(ctx, { workspaceId: ws.id, name: `L${i}` })).id,
			);
		await updateTask(ctx, as(ana.id), t.id, {
			addLabelIds: labelIds.slice(0, 20),
		});
		const e2 = await rejection(
			updateTask(ctx, as(ana.id), t.id, { addLabelIds: labelIds.slice(20) }),
		);
		expect(e2?.code).toBe("validation");
		expect(e2?.details?.field).toBe("addLabelIds");
		expect(e2?.details?.limit).toBe(20);
	});

	it("adds and removes labels with name in the removal event", async () => {
		const { ctx, ana, ws, t } = await oneTask();
		const l = await seedLabel(ctx, { workspaceId: ws.id, name: "Bug" });
		const u = await updateTask(ctx, as(ana.id), t.id, { addLabelIds: [l.id] });
		expect(u.labelIds).toEqual([l.id]);
		await updateTask(ctx, as(ana.id), t.id, { addLabelIds: [l.id] });
		ctx.advance(1);
		const r = await updateTask(ctx, as(ana.id), t.id, {
			removeLabelIds: [l.id],
		});
		expect(r.labelIds).toEqual([]);
		expect(await eventsOf(ctx, t.id)).toEqual([
			{ kind: "label_added", data: { labelId: l.id } },
			{ kind: "label_removed", data: { labelId: l.id, name: "Bug" } },
		]);
		const e = await rejection(
			updateTask(ctx, as(ana.id), t.id, { addLabelIds: ["missing"] }),
		);
		expect(e?.details?.field).toBe("addLabelIds");
	});
});

describe("updateTask: sub-tasks", () => {
	it("sets and clears a parent with events", async () => {
		const { ctx, ana, project, t } = await oneTask();
		const p = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Padre",
		});
		const u = await updateTask(ctx, as(ana.id), t.id, { parentId: p.id });
		expect(u.parent?.id).toBe(p.id);
		expect((await getTaskById(ctx, as(ana.id), p.id)).subtaskRefs).toHaveLength(
			1,
		);
		ctx.advance(1);
		await updateTask(ctx, as(ana.id), t.id, { parentId: null });
		expect(await eventsOf(ctx, t.id)).toEqual([
			{ kind: "parent", data: { from: null, to: p.id } },
			{ kind: "parent", data: { from: p.id, to: null } },
		]);
	});

	it("rejects itself, a descendant and a parent of another project", async () => {
		const { ctx, ana, ws, project } = await oneTask();
		const a = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "A",
		});
		const b = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "B",
			parentId: a.id,
		});
		const c = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "C",
			parentId: b.id,
		});
		for (const [id, parentId] of [
			[a.id, b.id],
			[a.id, c.id],
			[a.id, a.id],
		] as const) {
			const e = await rejection(updateTask(ctx, as(ana.id), id, { parentId }));
			expect(e?.code).toBe("validation");
			expect(e?.details?.field).toBe("parentId");
			expect(e?.text?.es).toBe(
				"Una tarea no puede ser sub-tarea de sí misma ni de sus sub-tareas",
			);
		}
		const other = await seedProject(ctx, { workspaceId: ws.id, key: "OTR" });
		const foreign = await seedTask(ctx, {
			projectId: other.project.id,
			statusId: other.statuses[0]?.id ?? "",
		});
		const e = await rejection(
			updateTask(ctx, as(ana.id), a.id, { parentId: foreign.id }),
		);
		expect(e?.details?.field).toBe("parentId");
	});
});

describe("findDeletedTask", () => {
	it("finds a deleted task by reference or id, and answers like a missing one otherwise", async () => {
		const { ctx, ana, ws, project } = await setupTasks();
		const t = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Borrada",
		});
		await deleteTask(ctx, as(ana.id), t.id);
		expect((await findDeletedTask(ctx, as(ana.id), ws.id, t.ref)).id).toBe(
			t.id,
		);
		expect((await findDeletedTask(ctx, as(ana.id), ws.id, t.id)).id).toBe(t.id);
		await expect(
			findDeletedTask(ctx, as(ana.id), ws.id, "ZZZ-99"),
		).rejects.toMatchObject({ code: "validation" });
		// Someone with no right on the project cannot tell it exists.
		const stranger = await seedUser(ctx, { email: "x@x.test", name: "X" });
		await expect(
			findDeletedTask(ctx, as(stranger.id), ws.id, t.ref),
		).rejects.toMatchObject({ code: "not_found" });
	});
});

describe("moveTask and ordering", () => {
	async function column() {
		const f = await setupTasks();
		const mk = (title: string, statusName = "Por hacer") =>
			createTask(f.ctx, as(f.ana.id), {
				projectId: f.project.id,
				title,
				statusId: f.status(statusName).id,
			});
		const { listTasks } = await import("./taskReads");
		const ids = async (statusName: string) =>
			(
				await listTasks(f.ctx, as(f.ana.id), {
					projectId: f.project.id,
					statusId: f.status(statusName).id,
					limit: 100,
				})
			).items.map((i) => i.title);
		return { ...f, mk, ids };
	}

	it("moves inside a column and to the top", async () => {
		const { ctx, ana, mk, ids, status } = await column();
		const a = await mk("A");
		await mk("B");
		const c = await mk("C");
		await moveTask(ctx, as(ana.id), c.id, { afterTaskId: a.id });
		expect(await ids("Por hacer")).toEqual(["A", "C", "B"]);
		await moveTask(ctx, as(ana.id), c.id, { afterTaskId: null });
		expect(await ids("Por hacer")).toEqual(["C", "A", "B"]);
		expect(status("Por hacer").id).toBeTruthy();
	});

	it("moves before a task and to the start, also across columns", async () => {
		const { ctx, ana, mk, ids, status } = await column();
		const a = await mk("A");
		const b = await mk("B");
		const c = await mk("C");
		await moveTask(ctx, as(ana.id), c.id, { beforeTaskId: b.id });
		expect(await ids("Por hacer")).toEqual(["A", "C", "B"]);
		await moveTask(ctx, as(ana.id), b.id, { atStart: true });
		expect(await ids("Por hacer")).toEqual(["B", "A", "C"]);
		await moveTask(ctx, as(ana.id), c.id, { beforeTaskId: a.id });
		expect(await ids("Por hacer")).toEqual(["B", "C", "A"]);
		// Before the first task of the column.
		await moveTask(ctx, as(ana.id), a.id, { beforeTaskId: b.id });
		expect(await ids("Por hacer")).toEqual(["A", "B", "C"]);
		// Another column: the status follows the reference.
		const x = await mk("X", "En curso");
		const moved = await moveTask(ctx, as(ana.id), a.id, {
			beforeTaskId: x.id,
		});
		expect(moved.statusId).toBe(status("En curso").id);
		expect(await ids("En curso")).toEqual(["A", "X"]);
		expect((await eventsOf(ctx, a.id)).map((e) => e.kind)).toEqual(["status"]);
		await moveTask(ctx, as(ana.id), c.id, {
			statusId: status("En curso").id,
			atStart: true,
		});
		expect(await ids("En curso")).toEqual(["C", "A", "X"]);
	});

	describe("keepStatus: a place in the project's order, whatever the neighbours' status", () => {
		async function mixed() {
			const f = await column();
			const a = await f.mk("A");
			const b = await f.mk("B", "En curso");
			const c = await f.mk("C");
			const d = await f.mk("D", "En curso");
			const order = async () => {
				const { searchTasks } = await import("./taskSearch");
				const page = await searchTasks(f.ctx, as(f.ana.id), {
					workspaceId: f.ws.id,
					projectId: f.project.id,
					filter: { conditions: [] },
					sort: { field: "rank", dir: "asc" },
					today: "2026-01-01",
					limit: 50,
				});
				return page.items.map((i) => i.title);
			};
			const status = async (id: string) =>
				(await getTaskById(f.ctx, as(f.ana.id), id)).statusId;
			return { ...f, a, b, c, d, order, statusOf: status };
		}

		it("puts a task after a task of another status and keeps its own", async () => {
			const w = await mixed();
			await moveTask(w.ctx, as(w.ana.id), w.a.id, {
				keepStatus: true,
				afterTaskId: w.b.id,
			});
			expect(await w.order()).toEqual(["B", "A", "C", "D"]);
			expect(await w.statusOf(w.a.id)).toBe(w.status("Por hacer").id);
			// Each board column keeps the same relative order as the project's.
			expect(await w.ids("Por hacer")).toEqual(["A", "C"]);
			expect(await w.ids("En curso")).toEqual(["B", "D"]);
		});

		it("puts a task before a task of another status exactly there", async () => {
			const w = await mixed();
			// C goes right before B: the order is A, C, B, D (not "after the previous To do task").
			await moveTask(w.ctx, as(w.ana.id), w.c.id, {
				keepStatus: true,
				beforeTaskId: w.b.id,
			});
			expect(await w.order()).toEqual(["A", "C", "B", "D"]);
			await moveTask(w.ctx, as(w.ana.id), w.a.id, {
				keepStatus: true,
				beforeTaskId: w.d.id,
			});
			expect(await w.order()).toEqual(["C", "B", "A", "D"]);
			expect(await w.statusOf(w.a.id)).toBe(w.status("Por hacer").id);
			expect(await w.ids("Por hacer")).toEqual(["C", "A"]);
			expect(await w.ids("En curso")).toEqual(["B", "D"]);
		});

		it("goes to the top and to the end of the whole project", async () => {
			const w = await mixed();
			await moveTask(w.ctx, as(w.ana.id), w.d.id, {
				keepStatus: true,
				atStart: true,
			});
			expect(await w.order()).toEqual(["D", "A", "B", "C"]);
			await moveTask(w.ctx, as(w.ana.id), w.b.id, {
				keepStatus: true,
				afterTaskId: null,
			});
			expect(await w.order()).toEqual(["B", "D", "A", "C"]);
			await moveTask(w.ctx, as(w.ana.id), w.a.id, {
				keepStatus: true,
				atEnd: true,
			});
			expect(await w.order()).toEqual(["B", "D", "C", "A"]);
			expect(await w.statusOf(w.d.id)).toBe(w.status("En curso").id);
			expect(await w.statusOf(w.a.id)).toBe(w.status("Por hacer").id);
		});

		it("changes nothing when the task is already there, and writes no status event", async () => {
			const w = await mixed();
			await moveTask(w.ctx, as(w.ana.id), w.b.id, {
				keepStatus: true,
				afterTaskId: w.a.id,
			});
			await moveTask(w.ctx, as(w.ana.id), w.b.id, {
				keepStatus: true,
				beforeTaskId: w.c.id,
			});
			await moveTask(w.ctx, as(w.ana.id), w.a.id, {
				keepStatus: true,
				atStart: true,
			});
			await moveTask(w.ctx, as(w.ana.id), w.a.id, {
				keepStatus: true,
				beforeTaskId: w.a.id,
			});
			expect(await w.order()).toEqual(["A", "B", "C", "D"]);
			expect((await eventsOf(w.ctx, w.a.id)).map((e) => e.kind)).toEqual([]);
		});

		it("refuses a neighbour outside the project or in the trash, and a status next to it", async () => {
			const w = await mixed();
			await expect(
				moveTask(w.ctx, as(w.ana.id), w.a.id, {
					keepStatus: true,
					afterTaskId: "nope",
				}),
			).rejects.toMatchObject({
				code: "validation",
				details: { field: "afterTaskId" },
			});
			await expect(
				moveTask(w.ctx, as(w.ana.id), w.a.id, {
					keepStatus: true,
					beforeTaskId: "nope",
				}),
			).rejects.toMatchObject({
				code: "validation",
				details: { field: "beforeTaskId" },
			});
			await deleteTask(w.ctx, as(w.ana.id), w.b.id);
			await expect(
				moveTask(w.ctx, as(w.ana.id), w.a.id, {
					keepStatus: true,
					afterTaskId: w.b.id,
				}),
			).rejects.toMatchObject({ code: "validation" });
			await expect(
				moveTask(w.ctx, as(w.ana.id), w.a.id, {
					keepStatus: true,
					statusId: w.status("Hecho").id,
					afterTaskId: w.c.id,
				} as never),
			).rejects.toMatchObject({ code: "validation" });
		});

		it("refuses a real task of another project like one that does not exist", async () => {
			const w = await mixed();
			// A live task in another project of the same workspace, which ana can read and write.
			const other = await seedProject(w.ctx, {
				workspaceId: w.ws.id,
				key: "OTR",
			});
			const foreign = await createTask(w.ctx, as(w.ana.id), {
				projectId: other.project.id,
				title: "Foreign",
			});
			for (const field of ["afterTaskId", "beforeTaskId"] as const) {
				const real = await rejection(
					moveTask(w.ctx, as(w.ana.id), w.a.id, {
						keepStatus: true,
						[field]: foreign.id,
					}),
				);
				const made = await rejection(
					moveTask(w.ctx, as(w.ana.id), w.a.id, {
						keepStatus: true,
						[field]: "nope",
					}),
				);
				const shape = (e: typeof real) => ({
					code: e?.code,
					message: e?.message,
					details: e?.details,
				});
				expect(shape(real)).toMatchObject({
					code: "validation",
					details: { field },
				});
				// Same answer as an id that does not exist: nothing tells the two apart.
				expect(shape(real)).toEqual(shape(made));
			}
			expect(await w.order()).toEqual(["A", "B", "C", "D"]);
			expect((await eventsOf(w.ctx, w.a.id)).map((e) => e.kind)).toEqual([]);
		});

		it("needs the right to write", async () => {
			const w = await mixed();
			const stranger = await seedUser(w.ctx, { name: "Zed" });
			await expect(
				moveTask(w.ctx, as(stranger.id), w.a.id, {
					keepStatus: true,
					afterTaskId: w.b.id,
				}),
			).rejects.toMatchObject({ code: "not_found" });
		});
	});

	it("after a task of another column: the status follows the reference like before does", async () => {
		const { ctx, ana, mk, ids, status } = await column();
		const a = await mk("A");
		const x = await mk("X", "En curso");
		await mk("Y", "En curso");
		const moved = await moveTask(ctx, as(ana.id), a.id, {
			afterTaskId: x.id,
		});
		expect(moved.statusId).toBe(status("En curso").id);
		expect(await ids("En curso")).toEqual(["X", "A", "Y"]);
		expect(await ids("Por hacer")).toEqual([]);
		expect((await eventsOf(ctx, a.id)).map((e) => e.kind)).toEqual(["status"]);
		// A status that disagrees with the reference's column is still refused.
		await expect(
			moveTask(ctx, as(ana.id), a.id, {
				statusId: status("Hecho").id,
				afterTaskId: x.id,
			}),
		).rejects.toMatchObject({ code: "validation" });
		// A reference outside the project.
		await expect(
			moveTask(ctx, as(ana.id), a.id, { afterTaskId: "nope" }),
		).rejects.toMatchObject({ code: "validation" });
	});

	it("before: a reference outside the project, itself or a status that disagrees", async () => {
		const { ctx, ana, mk, status } = await column();
		const a = await mk("A");
		const x = await mk("X", "En curso");
		await expect(
			moveTask(ctx, as(ana.id), a.id, { beforeTaskId: "nope" }),
		).rejects.toMatchObject({ code: "validation" });
		await expect(
			moveTask(ctx, as(ana.id), a.id, {
				statusId: status("Hecho").id,
				beforeTaskId: x.id,
			}),
		).rejects.toMatchObject({ code: "validation" });
		const same = await moveTask(ctx, as(ana.id), a.id, { beforeTaskId: a.id });
		expect(same.id).toBe(a.id);
	});

	it("moves to an empty column with a status event and completedAt", async () => {
		const { ctx, ana, mk, ids, status } = await column();
		const a = await mk("A");
		await mk("B");
		const moved = await moveTask(ctx, as(ana.id), a.id, {
			statusId: status("En curso").id,
			afterTaskId: null,
		});
		expect(moved.statusId).toBe(status("En curso").id);
		expect(await ids("En curso")).toEqual(["A"]);
		expect(await ids("Por hacer")).toEqual(["B"]);
		expect((await eventsOf(ctx, a.id)).map((e) => e.kind)).toEqual(["status"]);
		expect((await eventsOf(ctx, a.id))[0]?.data).toMatchObject({
			fromName: "Por hacer",
			toName: "En curso",
		});
		const done = await moveTask(ctx, as(ana.id), a.id, {
			statusId: status("Hecho").id,
			afterTaskId: null,
		});
		expect(done.completedAt).toBe(ctx.now());
		const back = await moveTask(ctx, as(ana.id), a.id, {
			statusId: status("En curso").id,
			afterTaskId: null,
		});
		expect(back.completedAt).toBeNull();
	});

	it("moves to the end of a column, with its event, and is a no-op when already last", async () => {
		const { ctx, ana, mk, ids, status } = await column();
		const a = await mk("A");
		await mk("B");
		const x = await mk("X", "En curso");
		await mk("Y", "En curso");
		await moveTask(ctx, as(ana.id), a.id, { atEnd: true });
		expect(await ids("Por hacer")).toEqual(["B", "A"]);
		await moveTask(ctx, as(ana.id), x.id, {
			statusId: status("Por hacer").id,
			atEnd: true,
		});
		expect(await ids("Por hacer")).toEqual(["B", "A", "X"]);
		expect(await ids("En curso")).toEqual(["Y"]);
		expect((await eventsOf(ctx, x.id)).map((e) => e.kind)).toEqual(["status"]);
		const before = await getTaskById(ctx, as(ana.id), x.id);
		await moveTask(ctx, as(ana.id), x.id, { atEnd: true });
		expect(await ids("Por hacer")).toEqual(["B", "A", "X"]);
		expect((await getTaskById(ctx, as(ana.id), x.id)).updatedAt).toBe(
			before.updatedAt,
		);
		// An empty column too.
		await moveTask(ctx, as(ana.id), a.id, {
			statusId: status("Hecho").id,
			atEnd: true,
		});
		expect(await ids("Hecho")).toEqual(["A"]);
	});

	it("moves the status only, keeping the rank, the event and completedAt", async () => {
		const { ctx, ana, mk, ids, status } = await column();
		const a = await mk("A");
		const b = await mk("B");
		await mk("X", "En curso");
		const rankOf = async (id: string) =>
			(await ctx.db.select().from(tasks).where(eq(tasks.id, id)))[0]?.rank;
		const before = await rankOf(a.id);
		const moved = await moveTask(ctx, as(ana.id), a.id, {
			statusId: status("En curso").id,
		});
		expect(moved.statusId).toBe(status("En curso").id);
		expect(await rankOf(a.id)).toBe(before);
		// Back in the manual order of the column, A is still ahead of X (it was created first).
		expect(await ids("En curso")).toEqual(["A", "X"]);
		expect((await eventsOf(ctx, a.id)).map((e) => e.kind)).toEqual(["status"]);
		const done = await moveTask(ctx, as(ana.id), b.id, {
			statusId: status("Hecho").id,
		});
		expect(done.completedAt).toBe(ctx.now());
		// Nothing changes: no rank move, no event.
		await moveTask(ctx, as(ana.id), a.id, { statusId: status("En curso").id });
		expect((await eventsOf(ctx, a.id)).length).toBe(1);
		expect(await rankOf(a.id)).toBe(before);
		const e = await rejection(moveTask(ctx, as(ana.id), a.id, {}));
		expect(e?.code).toBe("validation");
	});

	it("rejects atEnd together with a reference", async () => {
		const { ctx, ana, mk } = await column();
		const a = await mk("A");
		const b = await mk("B");
		const e = await rejection(
			moveTask(ctx, as(ana.id), a.id, { atEnd: true, afterTaskId: b.id }),
		);
		expect(e?.code).toBe("validation");
	});

	it("rejects a reference from another column than the requested status or a missing one", async () => {
		const { ctx, ana, mk, status } = await column();
		const a = await mk("A");
		const x = await mk("X", "En curso");
		const e = await rejection(
			moveTask(ctx, as(ana.id), a.id, {
				statusId: status("Hecho").id,
				afterTaskId: x.id,
			}),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("afterTaskId");
		const e2 = await rejection(
			moveTask(ctx, as(ana.id), a.id, { statusId: "nope", afterTaskId: null }),
		);
		expect(e2?.details?.field).toBe("statusId");
		expect(status("Hecho").id).toBeTruthy();
	});

	it("never violates unique(project_id, rank) with ranks interleaved across columns", async () => {
		const f = await setupTasks();
		const todo = f.status("Por hacer").id;
		const doing = f.status("En curso").id;
		const seeded = [];
		for (const [i, statusId] of [todo, doing, todo, doing, todo].entries())
			seeded.push(
				await seedTask(f.ctx, {
					projectId: f.project.id,
					statusId,
					title: `S${i}`,
					rank: `a${i}`,
				}),
			);
		const { listTasks } = await import("./taskReads");
		const [s0, s1, s2, s3] = seeded;
		await moveTask(f.ctx, as(f.ana.id), s3?.id ?? "", {
			statusId: todo,
			afterTaskId: s0?.id ?? null,
		});
		await moveTask(f.ctx, as(f.ana.id), s2?.id ?? "", {
			statusId: doing,
			afterTaskId: s1?.id ?? null,
		});
		await moveTask(f.ctx, as(f.ana.id), s0?.id ?? "", {
			statusId: doing,
			afterTaskId: null,
		});
		const titles = async (statusId: string) =>
			(
				await listTasks(f.ctx, as(f.ana.id), {
					projectId: f.project.id,
					statusId,
					limit: 50,
				})
			).items.map((i) => i.title);
		expect(await titles(todo)).toEqual(["S3", "S4"]);
		expect(await titles(doing)).toEqual(["S0", "S1", "S2"]);
	});

	it("matches an in-memory simulation over 50 seeded random moves", async () => {
		const f = await setupTasks();
		const { listTasks } = await import("./taskReads");
		const names = ["Por hacer", "En curso", "En revisión"];
		const model = new Map<string, string[]>(names.map((n) => [n, []]));
		const all: { id: string }[] = [];
		for (let i = 0; i < 8; i++) {
			const name = names[i % 3] ?? "Por hacer";
			const t = await createTask(f.ctx, as(f.ana.id), {
				projectId: f.project.id,
				title: `T${i}`,
				statusId: f.status(name).id,
			});
			all.push(t);
			model.get(name)?.push(t.id);
		}
		let seed = 1234;
		const rnd = () => {
			seed = (seed * 1664525 + 1013904223) % 4294967296;
			return seed / 4294967296;
		};
		for (let step = 0; step < 50; step++) {
			const moving = all[Math.floor(rnd() * all.length)]?.id ?? "";
			const target = names[Math.floor(rnd() * names.length)] ?? "Por hacer";
			for (const col of model.values()) {
				const i = col.indexOf(moving);
				if (i >= 0) col.splice(i, 1);
			}
			const col = model.get(target) ?? [];
			const pick = Math.floor(rnd() * (col.length + 1)); // 0 = top
			const after = pick === 0 ? null : (col[pick - 1] ?? null);
			col.splice(pick, 0, moving);
			await moveTask(f.ctx, as(f.ana.id), moving, {
				statusId: f.status(target).id,
				afterTaskId: after,
			});
		}
		for (const n of names) {
			const page = await listTasks(f.ctx, as(f.ana.id), {
				projectId: f.project.id,
				statusId: f.status(n).id,
				limit: 100,
			});
			expect(page.items.map((i) => i.id)).toEqual(model.get(n));
		}
	});

	it("maps a rank collision to conflict instead of a raw error", async () => {
		const { ctx, ana, mk } = await column();
		const a = await mk("A");
		const b = await mk("B");
		forced.rank = a.rank;
		try {
			const e = await rejection(
				moveTask(ctx, as(ana.id), b.id, { afterTaskId: null }),
			);
			expect(e?.code).toBe("conflict");
		} finally {
			forced.rank = null;
		}
	});

	it("writes nothing when the task is already in the requested position", async () => {
		const { ctx, ana, project, status } = await setupTasks();
		const todo = status("Por hacer").id;
		// Ranks a move would never recompute to the same value.
		const [a, b, c] = await Promise.all(
			["a1", "a4", "a9"].map((rank, i) =>
				seedTask(ctx, {
					projectId: project.id,
					statusId: todo,
					title: `T${i}`,
					rank,
					number: i + 1,
				}),
			),
		);
		const ids = [a?.id ?? "", b?.id ?? "", c?.id ?? ""];
		ctx.advance(5000);
		const rows = async () =>
			ctx.db.select().from(tasks).orderBy(asc(tasks.number));
		const snapshot = await rows();
		await moveTask(ctx, as(ana.id), ids[0] ?? "", { afterTaskId: null }); // already first
		await moveTask(ctx, as(ana.id), ids[2] ?? "", {
			afterTaskId: ids[1] ?? null,
		}); // already after B
		await moveTask(ctx, as(ana.id), ids[1] ?? "", {
			afterTaskId: ids[0] ?? null,
		}); // already after A
		expect(await rows()).toEqual(snapshot);
		for (const id of ids) expect(await eventsOf(ctx, id)).toEqual([]);
	});

	it("is not_found without access", async () => {
		const { ctx, ana, bob, t, project } = await oneTask();
		const { setProjectAccess } = await import("./projects");
		await setProjectAccess(ctx, as(ana.id), project.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [],
		});
		const e = await rejection(
			moveTask(ctx, as(bob.id), t.id, { afterTaskId: null }),
		);
		expect(e?.code).toBe("not_found");
	});
});

describe("deleteTask / restoreTask", () => {
	it("soft-deletes, hides the task everywhere, and restores it with history", async () => {
		const { ctx, ana, ws, project, t } = await oneTask();
		const { getTask, listTasks } = await import("./taskReads");
		await deleteTask(ctx, as(ana.id), t.id);
		for (const ref of [t.id, "PUL-1"]) {
			const e = await rejection(getTask(ctx, as(ana.id), ws.id, ref));
			expect(e?.code).toBe("not_found");
		}
		const page = await listTasks(ctx, as(ana.id), {
			projectId: project.id,
			limit: 10,
		});
		expect(page.total).toBe(0);
		const again = await rejection(deleteTask(ctx, as(ana.id), t.id));
		expect(again?.code).toBe("not_found");
		ctx.advance(1);
		const back = await restoreTask(ctx, as(ana.id), t.id);
		expect(back.id).toBe(t.id);
		expect(back.ref).toBe("PUL-1");
		expect((await getTask(ctx, as(ana.id), ws.id, "PUL-1")).id).toBe(t.id);
		expect((await eventsOf(ctx, t.id)).map((e) => e.kind)).toEqual([
			"deleted",
			"restored",
		]);
		const noop = await restoreTask(ctx, as(ana.id), t.id);
		expect(noop.updatedAt).toBe(back.updatedAt);
	});

	it("shows a child of a deleted parent with parent null, and the parent again after restore", async () => {
		const { ctx, ana, project } = await oneTask();
		const parent = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Padre",
		});
		const child = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Hijo",
			parentId: parent.id,
		});
		await deleteTask(ctx, as(ana.id), parent.id);
		const c = await getTaskById(ctx, as(ana.id), child.id);
		expect(c.parent).toBeNull();
		expect(c.parentId).toBeNull();
		await restoreTask(ctx, as(ana.id), parent.id);
		expect((await getTaskById(ctx, as(ana.id), child.id)).parent?.id).toBe(
			parent.id,
		);
	});

	it("does not renumber: the next task keeps counting", async () => {
		const { ctx, ana, project, t } = await oneTask();
		await deleteTask(ctx, as(ana.id), t.id);
		const n = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Otra",
		});
		expect(n.ref).toBe("PUL-2");
	});

	it("restores onto the replacement status when its status was deleted meanwhile", async () => {
		const { ctx, ana, project, status } = await setupTasks();
		const t = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Vieja",
			statusId: status("En curso").id,
		});
		await deleteTask(ctx, as(ana.id), t.id);
		ctx.advance(1000);
		await deleteStatus(ctx, as(ana.id), status("En curso").id, {
			replacementStatusId: status("Hecho").id,
		});
		ctx.advance(1000);
		const back = await restoreTask(ctx, as(ana.id), t.id);
		expect(back.statusId).toBe(status("Hecho").id);
		expect(back.completedAt).not.toBeNull();
	});

	it("is not_found without access, forbidden-free, and conflict when archived", async () => {
		const { ctx, ana, bob, t, project } = await oneTask();
		const { setProjectAccess, setProjectArchived } = await import("./projects");
		await setProjectAccess(ctx, as(ana.id), project.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [],
		});
		expect((await rejection(deleteTask(ctx, as(bob.id), t.id)))?.code).toBe(
			"not_found",
		);
		expect((await rejection(restoreTask(ctx, as(bob.id), t.id)))?.code).toBe(
			"not_found",
		);
		await setProjectArchived(ctx, as(ana.id), project.id, true);
		expect((await rejection(deleteTask(ctx, as(ana.id), t.id)))?.code).toBe(
			"conflict",
		);
	});
});
