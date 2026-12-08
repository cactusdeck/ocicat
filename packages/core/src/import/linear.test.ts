import { describe, expect, it } from "vitest";
import { chunked, importFixture } from "../testing/importFixtures";
import { rejection } from "../testing/taskFixtures";
import { readLinear } from "./linear";
import type { ImportTask } from "./model";

/** Read as for someone who speaks Spanish, like the file's data. */
const read = (text: string, size = 64) => readLinear(chunked(text, size), "es");
const byRef = (tasks: ImportTask[], ref: string) => {
	const task = tasks.find((t) => t.externalRef === ref);
	if (!task) throw new Error(`no ${ref}`);
	return task;
};

describe("readLinear", () => {
	it("makes one project per team, keyed by the issue prefix", async () => {
		const bundle = await read(importFixture("linear.csv"));
		expect(bundle.source).toBe("linear");
		expect(
			bundle.projects.map((p) => [p.externalId, p.name, p.suggestedKey]),
		).toEqual([
			["Ingeniería", "Ingeniería", "ENG"],
			["Diseño", "Diseño", "DIS"],
		]);
	});

	it("proposes categories by name, and by the dates of its issues when the name is unknown", async () => {
		const bundle = await read(importFixture("linear.csv"));
		const [eng, dis] = bundle.projects;
		expect(eng?.statuses).toEqual([
			{
				externalId: "Backlog",
				name: "Backlog",
				suggestedCategory: "unstarted",
			},
			{ externalId: "Todo", name: "Todo", suggestedCategory: "unstarted" },
			{
				externalId: "In Review",
				name: "In Review",
				suggestedCategory: "started",
			},
			{ externalId: "Done", name: "Done", suggestedCategory: "done" },
			{
				externalId: "Canceled",
				name: "Canceled",
				suggestedCategory: "canceled",
			},
		]);
		expect(dis?.statuses).toEqual([
			{
				externalId: "Revisión de marca",
				name: "Revisión de marca",
				suggestedCategory: "started",
			},
		]);
	});

	it("reads priorities, labels, estimates, dates and sub-issues", async () => {
		const bundle = await read(importFixture("linear.csv"));
		const tasks = bundle.projects[0]?.tasks ?? [];
		expect(tasks.map((t) => [t.externalRef, t.priority])).toEqual([
			["ENG-5", "low"],
			["ENG-4", "medium"],
			["ENG-3", "urgent"],
			["ENG-2", "none"],
			["ENG-1", "high"],
		]);
		expect(byRef(tasks, "ENG-4")).toEqual({
			externalId: "ENG-4",
			externalRef: "ENG-4",
			title: "Exportar a CSV",
			description: 'Botón en la tabla, con "todas" las columnas.',
			type: "task",
			priority: "medium",
			statusExternalId: "Todo",
			labels: ["Feature"],
			assigneeExternalId: "Bruno Díaz",
			parentExternalId: "ENG-1",
			dueDate: null,
			estimate: 2,
			createdAt: "2024-02-03T09:00:00.000Z",
			completedAt: null,
			comments: [],
		});
		const bug = byRef(tasks, "ENG-3");
		expect(bug.labels).toEqual(["Bug", "Auth"]);
		expect(bug.dueDate).toBe("2024-02-10");
		expect(bug.assigneeExternalId).toBe("Ana Pérez");
		expect(byRef(tasks, "ENG-2").completedAt).toBe("2024-01-18T10:00:00.000Z");
		const done = byRef(tasks, "ENG-1");
		expect(done.completedAt).toBe("2024-02-01T17:00:00.000Z");
		expect(done.description).toBe("## Objetivo\nUn PDF por mes.");
		expect(done.dueDate).toBe("2024-03-01");
		expect(byRef(tasks, "ENG-5").description).toBeNull();
	});

	it("lists the assignees as people, with an email when the export gives one", async () => {
		const bundle = await read(importFixture("linear.csv"));
		expect(bundle.people).toEqual([
			{ externalId: "Bruno Díaz", name: "Bruno Díaz", email: null },
			{ externalId: "Ana Pérez", name: "Ana Pérez", email: null },
			{ externalId: "Carla Ruiz", name: "Carla Ruiz", email: null },
		]);
		const withEmail = await read(
			"ID,Team,Title,Status,Assignee\nOPS-1,Ops,Uno,Todo,Carla.Ruiz@Example.com\n",
		);
		expect(withEmail.people).toEqual([
			{
				externalId: "Carla.Ruiz@Example.com",
				name: "Carla.Ruiz@Example.com",
				email: "carla.ruiz@example.com",
			},
		]);
	});

	it("reads numeric priorities and says comments and cycles are not in the CSV", async () => {
		const bundle = await read(
			"ID,Team,Title,Status,Priority,Cycle Number\nOPS-1,Ops,Uno,Todo,1,4\nOPS-2,Ops,Dos,Todo,0,\n",
		);
		expect(bundle.projects[0]?.tasks.map((t) => t.priority)).toEqual([
			"urgent",
			"none",
		]);
		expect(bundle.warnings.map((w) => [w.code, w.count])).toEqual([
			["sprints_skipped", 1],
			["no_comments", 1],
		]);
	});

	it("does not depend on how the file is cut into chunks", async () => {
		const text = importFixture("linear.csv");
		expect(await read(text, 1)).toEqual(await read(text, 100_000));
	});

	it("rejects a file from another source", async () => {
		for (const other of [
			importFixture("jira.csv"),
			importFixture("trello.json"),
			"",
		]) {
			const e = await rejection(read(other));
			expect(e?.code).toBe("validation");
			expect(e?.text?.es).toBe(
				"Este archivo no parece una exportación de Linear",
			);
		}
	});

	it("rejects more than 20,000 issues and says how many there are", async () => {
		const lines = ["ID,Team,Title,Status"];
		for (let i = 1; i <= 20_002; i++) lines.push(`OPS-${i},Ops,T,Todo`);
		const e = await rejection(read(lines.join("\n"), 1 << 16));
		expect(e?.text?.es).toBe(
			"El archivo tiene 20.002 tareas; el máximo es 20.000.",
		);
	});
});
