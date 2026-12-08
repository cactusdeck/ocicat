import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { taskEvents, tasks as tasksTable } from "../db/schema";
import { seedProject } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { getTaskById, listTasks } from "./taskReads";
import {
	createTask,
	createTasks,
	deleteTask,
	restoreTask,
	updateTask,
	updateTasks,
} from "./tasks";

async function setup() {
	const s = await setupTasks();
	const actor = as(s.ana.id);
	const epic = await createTask(s.ctx, actor, {
		projectId: s.project.id,
		title: "Épica",
		type: "epic",
	});
	return { ...s, actor, epic };
}

const history = async (
	s: Awaited<ReturnType<typeof setup>>,
	taskId: string,
	kind: string,
) =>
	(
		await s.ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.taskId, taskId))
			.orderBy(asc(taskEvents.createdAt), asc(taskEvents.id))
	)
		.filter((e) => e.kind === kind)
		.map((e) => JSON.parse(e.data) as unknown);

describe("task type", () => {
	it("defaults to task and reads back in summary and detail", async () => {
		const s = await setup();
		const plain = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "Normal",
		});
		expect(plain.type).toBe("task");
		expect(plain.epicId).toBeNull();
		const bug = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "Failure",
			type: "bug",
		});
		expect(bug.type).toBe("bug");
		expect((await getTaskById(s.ctx, s.actor, bug.id)).type).toBe("bug");
		const page = await listTasks(s.ctx, s.actor, { projectId: s.project.id });
		expect(page.items.find((t) => t.id === bug.id)?.type).toBe("bug");
	});

	it("rejects a type outside the list with the valid ones in details.valid", async () => {
		const s = await setup();
		const err = await rejection(
			createTask(s.ctx, s.actor, {
				projectId: s.project.id,
				title: "T",
				type: "saga" as "task",
			}),
		);
		expect(err?.code).toBe("validation");
		expect(err?.details?.field).toBe("type");
		expect(err?.details?.valid).toEqual(["task", "story", "bug", "epic"]);
	});

	it("changes with a history event {from,to}", async () => {
		const s = await setup();
		const t = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "T",
		});
		const out = await updateTask(s.ctx, s.actor, t.id, { type: "story" });
		expect(out.type).toBe("story");
		expect(await history(s, t.id, "type")).toEqual([
			{ from: "task", to: "story" },
		]);
	});

	it("counts the linked tasks on an epic's detail", async () => {
		const s = await setup();
		for (const title of ["A", "B"])
			await createTask(s.ctx, s.actor, {
				projectId: s.project.id,
				title,
				epicId: s.epic.id,
			});
		const detail = await getTaskById(s.ctx, s.actor, s.epic.id);
		expect(detail.epicTaskCount).toBe(2);
		const other = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "C",
		});
		expect(
			(await getTaskById(s.ctx, s.actor, other.id)).epicTaskCount,
		).toBeUndefined();
	});

	it("refuses to change the type of an epic that has tasks", async () => {
		const s = await setup();
		for (const title of ["A", "B"])
			await createTask(s.ctx, s.actor, {
				projectId: s.project.id,
				title,
				epicId: s.epic.id,
			});
		const err = await rejection(
			updateTask(s.ctx, s.actor, s.epic.id, { type: "task" }),
		);
		expect(err?.code).toBe("conflict");
		expect(err?.message).toContain("2");
		expect((await getTaskById(s.ctx, s.actor, s.epic.id)).type).toBe("epic");
	});

	it("lets an empty epic change type", async () => {
		const s = await setup();
		const out = await updateTask(s.ctx, s.actor, s.epic.id, { type: "story" });
		expect(out.type).toBe("story");
	});
});

describe("epics", () => {
	it("links a task to an epic of the same project", async () => {
		const s = await setup();
		const t = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "T",
			epicId: s.epic.id,
		});
		expect(t.epicId).toBe(s.epic.id);
		expect(t.epic?.ref).toBe(s.epic.ref);
		const moved = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "U",
		});
		const out = await updateTask(s.ctx, s.actor, moved.id, {
			epicId: s.epic.id,
		});
		expect(out.epic?.ref).toBe(s.epic.ref);
		expect(await history(s, moved.id, "epic")).toEqual([
			{ from: null, to: s.epic.id },
		]);
		const cleared = await updateTask(s.ctx, s.actor, moved.id, {
			epicId: null,
		});
		expect(cleared.epic).toBeNull();
		expect(await history(s, moved.id, "epic")).toEqual([
			{ from: null, to: s.epic.id },
			{ from: s.epic.id, to: null },
		]);
	});

	it("rejects invalid epics with details.field = epicId", async () => {
		const s = await setup();
		const t = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "T",
		});
		const notEpic = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "Normal",
		});
		const { project: other } = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTR",
		});
		const foreign = await createTask(s.ctx, s.actor, {
			projectId: other.id,
			title: "Another",
			type: "epic",
		});
		const gone = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "Trashed",
			type: "epic",
		});
		await deleteTask(s.ctx, s.actor, gone.id);
		const selfEpic = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "Me",
			type: "epic",
		});
		const cases: [string, () => Promise<unknown>][] = [
			["itself", () => updateTask(s.ctx, s.actor, t.id, { epicId: t.id })],
			[
				"non epic",
				() => updateTask(s.ctx, s.actor, t.id, { epicId: notEpic.id }),
			],
			[
				"other project",
				() => updateTask(s.ctx, s.actor, t.id, { epicId: foreign.id }),
			],
			["deleted", () => updateTask(s.ctx, s.actor, t.id, { epicId: gone.id })],
			["missing", () => updateTask(s.ctx, s.actor, t.id, { epicId: "nope" })],
			[
				"epic in epic",
				() => updateTask(s.ctx, s.actor, selfEpic.id, { epicId: s.epic.id }),
			],
			[
				"epic itself",
				() => updateTask(s.ctx, s.actor, selfEpic.id, { epicId: selfEpic.id }),
			],
			[
				"create with non epic",
				() =>
					createTask(s.ctx, s.actor, {
						projectId: s.project.id,
						title: "X",
						epicId: notEpic.id,
					}),
			],
			[
				"create epic in epic",
				() =>
					createTask(s.ctx, s.actor, {
						projectId: s.project.id,
						title: "X",
						type: "epic",
						epicId: s.epic.id,
					}),
			],
		];
		for (const [name, p] of cases) {
			const err = await rejection(p());
			expect([name, err?.code, err?.details?.field]).toEqual([
				name,
				"validation",
				"epicId",
			]);
		}
	});

	it("rejects turning a task that has an epic into an epic", async () => {
		const s = await setup();
		const t = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "T",
			epicId: s.epic.id,
		});
		const err = await rejection(
			updateTask(s.ctx, s.actor, t.id, { type: "epic" }),
		);
		expect(err?.code).toBe("validation");
		expect(err?.details?.field).toBe("epicId");
	});

	it("turns a task whose epic is in the trash into an epic, dropping the dead link quietly", async () => {
		const s = await setup();
		const t = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "T",
			epicId: s.epic.id,
		});
		await deleteTask(s.ctx, s.actor, s.epic.id);
		const out = await updateTask(s.ctx, s.actor, t.id, { type: "epic" });
		expect([out.type, out.epicId]).toEqual(["epic", null]);
		// The person saw "sin épica": no epic event for a link they never saw.
		expect(await history(s, t.id, "epic")).toEqual([]);
		// Restoring the old epic does not hang an epic under an epic.
		await restoreTask(s.ctx, s.actor, s.epic.id);
		expect((await getTaskById(s.ctx, s.actor, t.id)).epicId).toBeNull();
	});

	it("hides a trashed epic from its tasks and brings it back on restore", async () => {
		const s = await setup();
		const t = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "T",
			epicId: s.epic.id,
		});
		await deleteTask(s.ctx, s.actor, s.epic.id);
		const hidden = await listTasks(s.ctx, s.actor, { projectId: s.project.id });
		expect(hidden.items.find((x) => x.id === t.id)?.epicId).toBeNull();
		expect((await getTaskById(s.ctx, s.actor, t.id)).epic).toBeNull();
		await restoreTask(s.ctx, s.actor, s.epic.id);
		const back = await listTasks(s.ctx, s.actor, { projectId: s.project.id });
		expect(back.items.find((x) => x.id === t.id)?.epicId).toBe(s.epic.id);
	});

	it("shows a sub-task its parent's live epic as parentEpicId, without storing it", async () => {
		const s = await setup();
		const parent = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "Mother",
			epicId: s.epic.id,
		});
		const child = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "Child",
			parentId: parent.id,
		});
		const other = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "Another epic",
			type: "epic",
		});
		const own = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "Child with its own",
			parentId: parent.id,
			epicId: other.id,
		});
		const summary = async (id: string) =>
			(await listTasks(s.ctx, s.actor, { projectId: s.project.id })).items.find(
				(t) => t.id === id,
			);
		expect([child.epicId, child.parentEpicId]).toEqual([null, s.epic.id]);
		expect((await summary(child.id))?.parentEpicId).toBe(s.epic.id);
		const detail = await getTaskById(s.ctx, s.actor, child.id);
		expect([detail.epicId, detail.epic, detail.parentEpicId]).toEqual([
			null,
			null,
			s.epic.id,
		]);
		// Only shown: the row still has no epic of its own.
		const [row] = await s.ctx.db
			.select({ epicId: tasksTable.epicId })
			.from(tasksTable)
			.where(eq(tasksTable.id, child.id));
		expect(row?.epicId).toBeNull();
		// An epic of its own wins; the parent and a task without parent show none.
		expect((await summary(own.id))?.parentEpicId).toBeNull();
		expect((await summary(own.id))?.epicId).toBe(other.id);
		expect((await summary(parent.id))?.parentEpicId).toBeNull();
		// The parent's epic in the trash, or a parent in the trash, shows nothing.
		await deleteTask(s.ctx, s.actor, s.epic.id);
		expect((await summary(child.id))?.parentEpicId).toBeNull();
		await restoreTask(s.ctx, s.actor, s.epic.id);
		expect((await summary(child.id))?.parentEpicId).toBe(s.epic.id);
		await deleteTask(s.ctx, s.actor, parent.id);
		expect((await summary(child.id))?.parentEpicId).toBeNull();
	});

	it("never shows an inherited epic on an epic", async () => {
		const s = await setup();
		const parent = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "Mother",
			epicId: s.epic.id,
		});
		const sub = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "Sub-epic",
			type: "epic",
			parentId: parent.id,
		});
		expect(sub.parentEpicId).toBeNull();
	});

	it("resolves epics for a whole page without a query per row", async () => {
		const s = await setup();
		for (let i = 0; i < 5; i++)
			await createTask(s.ctx, s.actor, {
				projectId: s.project.id,
				title: `T${i}`,
				epicId: s.epic.id,
			});
		const page = await listTasks(s.ctx, s.actor, { projectId: s.project.id });
		expect(page.items.filter((t) => t.epicId === s.epic.id)).toHaveLength(5);
	});

	it("bulk update applies type and epicId with the same rules", async () => {
		const s = await setup();
		const a = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "A",
		});
		const b = await createTask(s.ctx, s.actor, {
			projectId: s.project.id,
			title: "B",
		});
		const out = await updateTasks(s.ctx, s.actor, [a.id, b.id], {
			type: "bug",
			epicId: s.epic.id,
		});
		expect(out.map((t) => [t.type, t.epicId])).toEqual([
			["bug", s.epic.id],
			["bug", s.epic.id],
		]);
		const err = await rejection(
			updateTasks(s.ctx, s.actor, [a.id], { epicId: b.id }),
		);
		expect(err?.code).toBe("validation");
		expect(err?.details?.field).toBe("epicId");
	});

	it("createTasks accepts type and epicId", async () => {
		const s = await setup();
		const [t] = await createTasks(s.ctx, s.actor, [
			{
				projectId: s.project.id,
				title: "T",
				type: "story",
				epicId: s.epic.id,
			},
		]);
		expect([t?.type, t?.epicId]).toEqual(["story", s.epic.id]);
	});
});
