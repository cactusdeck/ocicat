import { ConsentDecisionInput } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { migrateExtension } from "../db/migrate";
import { createTestCtx } from "../testing/harness";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { parseResult } from "./importWriter";
import { resolveRefs } from "./refs";
import { createTask, updateTask } from "./tasks";
import { parseInput } from "./validate";

describe("error texts in both languages", () => {
	it("a schema message with its own Spanish keeps it", async () => {
		const e = await rejection(
			(async () =>
				parseInput(ConsentDecisionInput, {
					request_id: "r",
					decision: "allow",
				}))(),
		);
		expect(e?.text).toEqual({
			es: expect.stringMatching(/: Elige un espacio de trabajo y un alcance$/),
			en: "Invalid value: Choose a workspace and a scope",
		});
	});

	it("a reference that matches nothing names the kind in each language", async () => {
		const { ctx, ana, ws } = await setupTasks();
		const e = await rejection(
			resolveRefs(ctx, as(ana.id), ws.id, { project: "none-such" }),
		);
		expect(e?.text).toEqual({
			es: "No encontramos el proyecto «none-such»",
			en: "We could not find the project “none-such”",
		});
	});

	it("counts the tasks of an epic in each language", async () => {
		const { ctx, ana, project } = await setupTasks();
		const epic = await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Launch",
			type: "epic",
		});
		const refused = async () =>
			(await rejection(updateTask(ctx, as(ana.id), epic.id, { type: "task" })))
				?.text;
		await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Draft",
			epicId: epic.id,
		});
		expect(await refused()).toEqual({
			es: "Esta épica tiene 1 tarea; quítalas primero",
			en: "This epic has 1 task; remove it first",
		});
		await createTask(ctx, as(ana.id), {
			projectId: project.id,
			title: "Review",
			epicId: epic.id,
		});
		expect(await refused()).toEqual({
			es: "Esta épica tiene 2 tareas; quítalas primero",
			en: "This epic has 2 tasks; remove them first",
		});
	});

	it("a refused module migration says why in each language", async () => {
		const ctx = await createTestCtx();
		const e = await rejection(
			migrateExtension(ctx, "demo", [
				{ tag: "0001_bad", sql: "DROP TABLE tasks" },
			]),
		);
		expect(e?.text).toEqual({
			es: expect.stringContaining(
				"nombra «tasks», que no es del módulo (solo ext_demo_*)",
			),
			en: "The migration 0001_bad of the module demo cannot be applied: it names “tasks”, which is not the module's (only ext_demo_*).",
		});
	});

	it("reads a stored result whose skipped list is not a list as none", () => {
		expect(parseResult('{"created":2,"skipped":"x"}')).toMatchObject({
			created: 2,
			skipped: [],
		});
	});
});
