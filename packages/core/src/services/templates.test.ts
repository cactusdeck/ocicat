import type { TemplateBody } from "@cactusdeck/pulso-shared";
import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	labels,
	projectMembers,
	taskEvents,
	tasks,
	taskTemplates,
} from "../db/schema";
import {
	seedLabel,
	seedMembership,
	seedProject,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import {
	createCustomField,
	deleteCustomField,
	updateCustomField,
} from "./customFields";
import { removeMember } from "./members";
import { getTaskById } from "./taskReads";
import { createTask } from "./tasks";
import {
	createTemplate,
	deleteTemplate,
	getTemplate,
	listTemplates,
	MAX_TEMPLATE_SUBTASKS,
	MAX_TEMPLATES,
	templateDefaults,
	updateTemplate,
} from "./templates";

const body = (over: Partial<TemplateBody> = {}): TemplateBody => ({
	type: "task",
	title: "",
	description: "",
	priority: "none",
	labelIds: [],
	assigneeIds: [],
	estimate: null,
	fields: {},
	subtasks: [],
	...over,
});

async function setup() {
	const s = await setupTasks();
	const admin = as(s.ana.id);
	const guest = await seedUser(s.ctx, { name: "Gus" });
	await seedMembership(s.ctx, {
		workspaceId: s.ws.id,
		userId: guest.id,
		role: "guest",
	});
	await s.ctx.db
		.insert(projectMembers)
		.values({ projectId: s.project.id, userId: guest.id, createdAt: 1 });
	const label = await seedLabel(s.ctx, { workspaceId: s.ws.id, name: "Bug" });
	return { ...s, admin, member: as(s.bob.id), guest: as(guest.id), label };
}
type S = Awaited<ReturnType<typeof setup>>;

const make = (s: S, name: string, b: Partial<TemplateBody> = {}) =>
	createTemplate(s.ctx, s.admin, s.project.id, { name, body: body(b) });

describe("template CRUD", () => {
	it("any writer creates, reads, updates and deletes; announces templates", async () => {
		const s = await setup();
		const t = await createTemplate(s.ctx, s.member, s.project.id, {
			name: "Bug report",
			body: body({ title: "Bug: ", priority: "high", estimate: 3 }),
		});
		expect(t.projectId).toBe(s.project.id);
		expect(t.createdBy).toBe(s.bob.id);
		expect(t.dropped).toEqual([]);
		expect((await getTemplate(s.ctx, s.admin, t.id)).body.priority).toBe(
			"high",
		);
		const up = await updateTemplate(s.ctx, s.admin, t.id, {
			name: "Bug",
			body: body({ title: "Other" }),
		});
		expect([up.name, up.body.title, up.body.priority]).toEqual([
			"Bug",
			"Other",
			"none",
		]);
		expect((await listTemplates(s.ctx, s.admin, s.project.id)).length).toBe(1);
		await deleteTemplate(s.ctx, s.member, t.id);
		expect(await listTemplates(s.ctx, s.admin, s.project.id)).toEqual([]);
		const ops = s.ctx.published
			.map((p) => p.event)
			.flatMap((e) => (e.type === "project" ? [e.op] : []));
		expect(ops.filter((o) => o === "templates")).toHaveLength(3);
	});

	it("a guest cannot write; a stranger sees not_found", async () => {
		const s = await setup();
		const t = await make(s, "A");
		expect(
			(
				await rejection(
					createTemplate(s.ctx, s.guest, s.project.id, {
						name: "B",
						body: body(),
					}),
				)
			)?.code,
		).toBe("forbidden");
		expect(
			(await rejection(updateTemplate(s.ctx, s.guest, t.id, { name: "C" })))
				?.code,
		).toBe("forbidden");
		expect((await rejection(deleteTemplate(s.ctx, s.guest, t.id)))?.code).toBe(
			"forbidden",
		);
		const stranger = await seedUser(s.ctx);
		expect(
			(await rejection(getTemplate(s.ctx, as(stranger.id), t.id)))?.code,
		).toBe("not_found");
	});

	it("caps templates at 50 and subtasks at 20; names are unique per project", async () => {
		const s = await setup();
		expect(MAX_TEMPLATES).toBe(50);
		expect(MAX_TEMPLATE_SUBTASKS).toBe(20);
		expect(
			(
				await rejection(
					make(s, "Many", {
						subtasks: Array.from({ length: 21 }, (_, i) => `s${i}`),
					}),
				)
			)?.code,
		).toBe("validation");
		await make(s, "Máx", {
			subtasks: Array.from({ length: 20 }, (_, i) => `s${i}`),
		});
		expect((await rejection(make(s, "  MAX ")))?.code).toBe("conflict");
		const t2 = await make(s, "Another");
		expect(
			(await rejection(updateTemplate(s.ctx, s.admin, t2.id, { name: "máx" })))
				?.code,
		).toBe("conflict");
		// Same name in another project is fine.
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTH",
		});
		await createTemplate(s.ctx, s.admin, other.project.id, {
			name: "Máx",
			body: body(),
		});
		for (let i = 0; i < MAX_TEMPLATES - 2; i++) await make(s, `T${i}`);
		expect((await rejection(make(s, "one more")))?.code).toBe("validation");
	});

	it("validates references when saving", async () => {
		const s = await setup();
		const other = await seedWorkspace(s.ctx, { slug: "other" });
		const foreign = await seedLabel(s.ctx, { workspaceId: other.id });
		expect(
			(await rejection(make(s, "L", { labelIds: [foreign.id] })))?.code,
		).toBe("validation");
		const outsider = await seedUser(s.ctx);
		expect(
			(await rejection(make(s, "P", { assigneeIds: [outsider.id] })))?.code,
		).toBe("validation");
		expect(
			(await rejection(make(s, "F", { fields: { nope: "x" } })))?.code,
		).toBe("validation");
		const num = await createCustomField(s.ctx, s.admin, s.project.id, {
			name: "Hours",
			kind: "number",
		});
		const e = await rejection(make(s, "N", { fields: { [num.id]: 1e15 } }));
		expect(e?.code).toBe("validation");
		const ok = await make(s, "Good", {
			labelIds: [s.label.id],
			assigneeIds: [s.bob.id],
			fields: { [num.id]: 4 },
		});
		expect(ok.body.fields).toEqual({ [num.id]: 4 });
	});
});

describe("sanitising on read", () => {
	it("drops deleted labels, ex-members, deleted fields and options, and says so", async () => {
		const s = await setup();
		const keep = await seedLabel(s.ctx, { workspaceId: s.ws.id, name: "Keep" });
		const gone = await seedLabel(s.ctx, { workspaceId: s.ws.id, name: "Gone" });
		const mk = (name: string, kind: "text" | "select" | "person") =>
			createCustomField(s.ctx, s.admin, s.project.id, {
				name,
				kind,
				...(kind === "select"
					? { options: [{ name: "A" }, { name: "B" }] }
					: {}),
			});
		const text = await mk("Client", "text");
		const select = await mk("Phase", "select");
		const person = await mk("Revisor", "person");
		const [optA, optB] = select.options;
		const fieldGone = await mk("Temporal", "text");
		const t = await make(s, "Complete", {
			labelIds: [keep.id, gone.id],
			assigneeIds: [s.bob.id],
			fields: {
				[text.id]: "Acme",
				[select.id]: optA?.id ?? "",
				[person.id]: s.bob.id,
				[fieldGone.id]: "x",
			},
		});
		expect(t.dropped).toEqual([]);

		await s.ctx.db.delete(labels).where(eq(labels.id, gone.id));
		await removeMember(s.ctx, s.admin, s.ws.id, s.bob.id);
		await deleteCustomField(s.ctx, s.admin, fieldGone.id);
		await updateCustomField(s.ctx, s.admin, select.id, {
			removeOptionIds: [optA?.id ?? ""],
		});

		const read = await getTemplate(s.ctx, s.admin, t.id);
		expect(read.body.labelIds).toEqual([keep.id]);
		expect(read.body.assigneeIds).toEqual([]);
		expect(read.body.fields).toEqual({ [text.id]: "Acme" });
		const key = (d: { kind: string; id: string }) => `${d.kind}:${d.id}`;
		expect(read.dropped.map(key).sort()).toEqual(
			[
				`label:${gone.id}`,
				`person:${s.bob.id}`,
				`field:${fieldGone.id}`,
				`option:${optA?.id}`,
			].sort(),
		);
		// The same ex-member in the assignees and in a person field is listed once.
		expect(read.dropped.filter((d) => d.kind === "person")).toHaveLength(1);
		expect(optB?.id).toBeDefined();
		expect(
			(await listTemplates(s.ctx, s.admin, s.project.id))[0]?.dropped,
		).toEqual(read.dropped);
	});
});

describe("createTask with templateId", () => {
	it("creates the task and its subtasks in one transaction, with history", async () => {
		const s = await setup();
		const t = await make(s, "Plan", { subtasks: ["One", "Two", "Three"] });
		const task = await createTask(s.ctx, s.admin, {
			projectId: s.project.id,
			title: "Principal",
			templateId: t.id,
		});
		expect(task.subtaskRefs).toHaveLength(3);
		const kids = await s.ctx.db
			.select()
			.from(tasks)
			.where(eq(tasks.parentId, task.id))
			.orderBy(asc(tasks.number));
		expect(kids.map((k) => k.title)).toEqual(["One", "Two", "Three"]);
		expect(kids.every((k) => k.projectId === s.project.id)).toBe(true);
		for (const k of [{ id: task.id }, ...kids]) {
			const ev = await s.ctx.db
				.select()
				.from(taskEvents)
				.where(eq(taskEvents.taskId, k.id));
			expect(ev.map((e) => e.kind)).toContain("created");
		}
		// The server adds only the subtasks: nothing else comes from the template.
		const t2 = await make(s, "Rica", {
			priority: "urgent",
			labelIds: [s.label.id],
			subtasks: ["x"],
		});
		const plain = await createTask(s.ctx, s.admin, {
			projectId: s.project.id,
			title: "No values",
			templateId: t2.id,
		});
		const detail = await getTaskById(s.ctx, s.admin, plain.id);
		expect(detail.priority).toBe("none");
		expect(detail.subtaskRefs).toHaveLength(1);
	});

	it("rejects a template of another project", async () => {
		const s = await setup();
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTH",
		});
		const foreign = await createTemplate(s.ctx, s.admin, other.project.id, {
			name: "X",
			body: body({ subtasks: ["a"] }),
		});
		const e = await rejection(
			createTask(s.ctx, s.admin, {
				projectId: s.project.id,
				title: "T",
				templateId: foreign.id,
			}),
		);
		expect(e?.code).toBe("validation");
		expect(await s.ctx.db.select().from(tasks)).toHaveLength(0);
		expect(
			(
				await rejection(
					createTask(s.ctx, s.admin, {
						projectId: s.project.id,
						title: "T",
						templateId: "missing",
					}),
				)
			)?.code,
		).toBe("validation");
	});

	it("leaves nothing behind when a subtask fails", async () => {
		const s = await setup();
		const t = await make(s, "Plan", { subtasks: ["One", "Two"] });
		// Make the second subtask fail: the template is corrupted behind the API's back.
		const [row] = await s.ctx.db.select().from(taskTemplates);
		const bad = JSON.stringify({
			...JSON.parse(row?.body ?? "{}"),
			subtasks: ["One", "x".repeat(300)],
		});
		await s.ctx.db
			.update(taskTemplates)
			.set({ body: bad })
			.where(eq(taskTemplates.id, t.id));
		const e = await rejection(
			createTask(s.ctx, s.admin, {
				projectId: s.project.id,
				title: "Principal",
				templateId: t.id,
			}),
		);
		expect(e?.code).toBe("validation");
		expect(await s.ctx.db.select().from(tasks)).toHaveLength(0);
	});
});

describe("templateDefaults", () => {
	it("maps the body to create-task defaults; explicit values win when spread after", async () => {
		const s = await setup();
		const t = await make(s, "Def", {
			type: "bug",
			title: "Bug: ",
			description: "Steps",
			priority: "high",
			labelIds: [s.label.id],
			assigneeIds: [s.bob.id],
			estimate: 5,
			subtasks: ["a"],
		});
		const d = templateDefaults(t);
		expect(d).toMatchObject({
			type: "bug",
			title: "Bug: ",
			description: "Steps",
			priority: "high",
			labelIds: [s.label.id],
			assigneeIds: [s.bob.id],
			estimate: 5,
			templateId: t.id,
		});
		const merged = {
			...d,
			projectId: s.project.id,
			title: "Mine",
			priority: "low" as const,
		};
		const task = await createTask(s.ctx, s.admin, merged);
		const read = await getTaskById(s.ctx, s.admin, task.id);
		expect([read.title, read.priority, read.type, read.estimate]).toEqual([
			"Mine",
			"low",
			"bug",
			5,
		]);
		expect(read.subtaskRefs).toHaveLength(1);
		expect(
			templateDefaults({ ...t, body: { ...t.body, title: "" } }),
		).not.toHaveProperty("title");
	});
});
