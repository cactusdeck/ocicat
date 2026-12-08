import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { taskEvents, taskFieldValues } from "../db/schema";
import { seedMembership, seedProject, seedUser } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import {
	createCustomField,
	deleteCustomField,
	updateCustomField,
} from "./customFields";
import { getTaskById } from "./taskReads";
import { createTask, deleteTask, updateTask, updateTasks } from "./tasks";
import { undoEvent } from "./undo";

const token = (userId: string, workspaceId: string): Actor => ({
	kind: "user",
	userId,
	via: "mcp",
	agentSessionId: "S1",
	token: {
		id: "tok-1",
		workspaceId,
		scope: "write",
		projectIds: null,
		clientName: "Claude",
		name: "laptop",
	},
});

async function setup() {
	const s = await setupTasks();
	const admin = as(s.ana.id);
	const mk = (
		name: string,
		kind: "text" | "number" | "date" | "select" | "person",
		options?: { name: string }[],
	) =>
		createCustomField(s.ctx, admin, s.project.id, {
			name,
			kind,
			...(options ? { options } : {}),
		});
	const text = await mk("Client", "text");
	const num = await mk("Hours", "number");
	const date = await mk("Delivery", "date");
	const select = await mk("Phase", "select", [
		{ name: "Alpha" },
		{ name: "Beta" },
	]);
	const person = await mk("Revisor", "person");
	const task = await createTask(s.ctx, admin, {
		projectId: s.project.id,
		title: "T",
	});
	return { ...s, admin, text, num, date, select, person, task };
}
type S = Awaited<ReturnType<typeof setup>>;

const fieldEvents = async (s: S, taskId: string) =>
	(
		await s.ctx.db
			.select()
			.from(taskEvents)
			.where(eq(taskEvents.taskId, taskId))
			.orderBy(asc(taskEvents.createdAt), asc(taskEvents.id))
	).filter((e) => e.kind === "field");

const valuesOf = async (s: S, taskId: string) =>
	(await getTaskById(s.ctx, s.admin, taskId)).fields;

describe("field values", () => {
	it("stores a value of every kind and reads only those with a value", async () => {
		const s = await setup();
		const alfa = s.select.options[0]?.id ?? "";
		const out = await updateTask(s.ctx, s.admin, s.task.id, {
			fields: {
				[s.text.id]: "  Acme ",
				[s.num.id]: 12.5,
				[s.date.id]: "2026-03-04",
				[s.select.id]: alfa,
				[s.person.id]: s.bob.id,
			},
		});
		expect(out.fields).toEqual({
			[s.text.id]: "Acme",
			[s.num.id]: 12.5,
			[s.date.id]: "2026-03-04",
			[s.select.id]: alfa,
			[s.person.id]: s.bob.id,
		});
		expect(await valuesOf(s, s.task.id)).toEqual(out.fields);
		const events = await fieldEvents(s, s.task.id);
		expect(events).toHaveLength(5);
		expect(JSON.parse(events[0]?.data ?? "{}")).toEqual({
			fieldId: s.text.id,
			name: "Client",
			kind: "text",
			from: null,
			to: "Acme",
		});
	});

	it("sets values when creating a task", async () => {
		const s = await setup();
		const t = await createTask(s.ctx, s.admin, {
			projectId: s.project.id,
			title: "With fields",
			fields: { [s.text.id]: "X", [s.num.id]: 3 },
		});
		expect(t.fields).toEqual({ [s.text.id]: "X", [s.num.id]: 3 });
	});

	it("null and empty text clear; clearing nothing writes no event", async () => {
		const s = await setup();
		await updateTask(s.ctx, s.admin, s.task.id, {
			fields: { [s.text.id]: "A", [s.num.id]: 1 },
		});
		await updateTask(s.ctx, s.admin, s.task.id, {
			fields: { [s.text.id]: "   ", [s.num.id]: null },
		});
		expect(await valuesOf(s, s.task.id)).toEqual({});
		const before = (await fieldEvents(s, s.task.id)).length;
		await updateTask(s.ctx, s.admin, s.task.id, {
			fields: { [s.text.id]: null, [s.date.id]: null },
		});
		expect((await fieldEvents(s, s.task.id)).length).toBe(before);
		await updateTask(s.ctx, s.admin, s.task.id, {
			fields: { [s.text.id]: "A" },
		});
		await updateTask(s.ctx, s.admin, s.task.id, {
			fields: { [s.text.id]: "A" },
		});
		expect((await fieldEvents(s, s.task.id)).length).toBe(before + 1);
	});

	it("rejects bad values naming fields.<fieldId>, and writes nothing", async () => {
		const s = await setup();
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTR",
		});
		const foreign = await createCustomField(s.ctx, s.admin, other.project.id, {
			name: "Alien",
			kind: "text",
		});
		const foreignOption = (
			await createCustomField(s.ctx, s.admin, other.project.id, {
				name: "Sel",
				kind: "select",
				options: [{ name: "Z" }],
			})
		).options[0]?.id;
		const stranger = await seedUser(s.ctx, { name: "Zed" });
		await seedMembership(s.ctx, {
			workspaceId: s.ws.id,
			userId: stranger.id,
			role: "guest",
		});
		const cases: [string, unknown][] = [
			[s.num.id, Number.NaN],
			[s.num.id, Number.POSITIVE_INFINITY],
			[s.num.id, 1e13],
			[s.num.id, "12"],
			[s.text.id, 5],
			[s.text.id, "x".repeat(501)],
			[s.date.id, "2026-02-30"],
			[s.date.id, "mañana"],
			[s.date.id, 20260304],
			[s.select.id, foreignOption],
			[s.select.id, "nope"],
			[s.person.id, stranger.id],
			[s.person.id, 7],
			[foreign.id, "x"],
			["does-not-exist", "x"],
		];
		for (const [id, value] of cases) {
			const e = await rejection(
				updateTask(s.ctx, s.admin, s.task.id, {
					fields: { [s.text.id]: "ok", [id]: value as never },
				}),
			);
			expect(e?.code, `${id} ${String(value)}`).toBe("validation");
			expect(e?.details?.field).toBe(`fields.${id}`);
		}
		const sel = await rejection(
			updateTask(s.ctx, s.admin, s.task.id, {
				fields: { [s.select.id]: "nope" },
			}),
		);
		expect(sel?.details?.valid).toEqual(
			s.select.options.map((o) => ({ id: o.id, name: o.name })),
		);
		const foreignRejection = await rejection(
			updateTask(s.ctx, s.admin, s.task.id, { fields: { [foreign.id]: "x" } }),
		);
		expect(foreignRejection?.details?.valid).toBeDefined();
		const keys = Object.fromEntries(
			Array.from({ length: 21 }, (_, i) => [`k${i}`, "v"]),
		);
		expect(
			(await rejection(updateTask(s.ctx, s.admin, s.task.id, { fields: keys })))
				?.code,
		).toBe("validation");
		expect(await s.ctx.db.select().from(taskFieldValues)).toHaveLength(0);
		expect(await fieldEvents(s, s.task.id)).toHaveLength(0);
	});

	it("needs project.write: a guest with only read cannot set values", async () => {
		const s = await setup();
		const guest = await seedUser(s.ctx, { name: "Gus" });
		await seedMembership(s.ctx, {
			workspaceId: s.ws.id,
			userId: guest.id,
			role: "guest",
		});
		const e = await rejection(
			updateTask(s.ctx, as(guest.id), s.task.id, {
				fields: { [s.text.id]: "x" },
			}),
		);
		expect(["forbidden", "not_found"]).toContain(e?.code);
	});

	it("bulk update applies fields to all tasks or to none", async () => {
		const s = await setup();
		const t2 = await createTask(s.ctx, s.admin, {
			projectId: s.project.id,
			title: "T2",
		});
		await updateTasks(s.ctx, s.admin, [s.task.id, t2.id], {
			fields: { [s.num.id]: 4 },
		});
		expect((await valuesOf(s, t2.id))[s.num.id]).toBe(4);
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTR",
		});
		const o = await createTask(s.ctx, s.admin, {
			projectId: other.project.id,
			title: "O",
		});
		const e = await rejection(
			updateTasks(s.ctx, s.admin, [s.task.id, o.id], {
				fields: { [s.num.id]: 9 },
			}),
		);
		expect(e?.code).toBe("validation");
		expect((await valuesOf(s, s.task.id))[s.num.id]).toBe(4);
	});

	it("deleting a field or an option removes the values", async () => {
		const s = await setup();
		const alfa = s.select.options[0]?.id ?? "";
		await updateTask(s.ctx, s.admin, s.task.id, {
			fields: { [s.select.id]: alfa, [s.text.id]: "A" },
		});
		await updateCustomField(s.ctx, s.admin, s.select.id, {
			removeOptionIds: [alfa],
		});
		expect(await valuesOf(s, s.task.id)).toEqual({ [s.text.id]: "A" });
		await deleteCustomField(s.ctx, s.admin, s.text.id);
		expect(await valuesOf(s, s.task.id)).toEqual({});
	});

	it("a person value survives as no value when the person is deleted", async () => {
		const s = await setup();
		await updateTask(s.ctx, s.admin, s.task.id, {
			fields: { [s.person.id]: s.bob.id },
		});
		await deleteTask(s.ctx, s.admin, s.task.id);
		expect(await s.ctx.db.select().from(taskFieldValues)).toHaveLength(1);
	});
});

describe("undo of field values", () => {
	async function changed(s: S, value: string | null = "B") {
		const agent = token(s.ana.id, s.ws.id);
		await updateTask(s.ctx, agent, s.task.id, { fields: { [s.text.id]: "A" } });
		await updateTask(s.ctx, agent, s.task.id, {
			fields: { [s.text.id]: value },
		});
		const events = await fieldEvents(s, s.task.id);
		return { agent, first: events[0], last: events[1] };
	}

	it("goes back to the previous value", async () => {
		const s = await setup();
		const { agent, last } = await changed(s);
		expect(await undoEvent(s.ctx, agent, last?.id ?? "")).toMatchObject({
			undone: true,
		});
		expect(await valuesOf(s, s.task.id)).toEqual({ [s.text.id]: "A" });
		const events = await fieldEvents(s, s.task.id);
		expect(JSON.parse(events.at(-1)?.data ?? "{}")).toMatchObject({
			fieldId: s.text.id,
			from: "B",
			to: "A",
		});
	});

	it("undoes a clear and a first value", async () => {
		const s = await setup();
		const { agent, first, last } = await changed(s, null);
		await undoEvent(s.ctx, agent, last?.id ?? "");
		expect(await valuesOf(s, s.task.id)).toEqual({ [s.text.id]: "A" });
		await undoEvent(s.ctx, agent, first?.id ?? "");
		expect(await valuesOf(s, s.task.id)).toEqual({});
	});

	it("is changed_since when someone changed the value after", async () => {
		const s = await setup();
		const { agent, last } = await changed(s);
		await updateTask(s.ctx, s.admin, s.task.id, {
			fields: { [s.text.id]: "C" },
		});
		expect(await undoEvent(s.ctx, agent, last?.id ?? "")).toMatchObject({
			undone: false,
			reason: "changed_since",
		});
		expect(await valuesOf(s, s.task.id)).toEqual({ [s.text.id]: "C" });
	});

	it("is not_undoable once the field was deleted", async () => {
		const s = await setup();
		const { agent, last } = await changed(s);
		await deleteCustomField(s.ctx, s.admin, s.text.id);
		expect(await undoEvent(s.ctx, agent, last?.id ?? "")).toMatchObject({
			undone: false,
			reason: "not_undoable",
		});
	});

	it("is not_undoable when the option it came from was deleted", async () => {
		const s = await setup();
		const [alfa, beta] = s.select.options;
		const agent = token(s.ana.id, s.ws.id);
		await updateTask(s.ctx, agent, s.task.id, {
			fields: { [s.select.id]: alfa?.id ?? "" },
		});
		await updateTask(s.ctx, agent, s.task.id, {
			fields: { [s.select.id]: beta?.id ?? "" },
		});
		await updateCustomField(s.ctx, s.admin, s.select.id, {
			removeOptionIds: [alfa?.id ?? ""],
		});
		const last = (await fieldEvents(s, s.task.id)).at(-1);
		expect(await undoEvent(s.ctx, agent, last?.id ?? "")).toMatchObject({
			undone: false,
			reason: "not_undoable",
		});
	});
});
