import { JIRA_ENGLISH_COLUMNS } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { chunked, importFixture } from "../testing/importFixtures";
import { rejection } from "../testing/taskFixtures";
import { readJira } from "./jira";
import type { ImportTask } from "./model";

/** Read as for someone who speaks Spanish, like the file's data. */
const read = (text: string, size = 64) => readJira(chunked(text, size), "es");
const byRef = (tasks: ImportTask[], ref: string) => {
	const task = tasks.find((t) => t.externalRef === ref);
	if (!task) throw new Error(`no ${ref}`);
	return task;
};

describe("readJira", () => {
	it("groups the issues by project, with the source key and statuses by category", async () => {
		const bundle = await read(importFixture("jira.csv"));
		expect(bundle.source).toBe("jira");
		expect(
			bundle.projects.map((p) => [p.externalId, p.name, p.suggestedKey]),
		).toEqual([
			["ABC", "Acme Web", "ABC"],
			["OPS", "Operations", "OPS"],
		]);
		const [abc, ops] = bundle.projects;
		expect(abc?.statuses).toEqual([
			{
				externalId: "Backlog",
				name: "Backlog",
				suggestedCategory: "unstarted",
			},
			{ externalId: "To Do", name: "To Do", suggestedCategory: "unstarted" },
			{
				externalId: "In Progress",
				name: "In Progress",
				suggestedCategory: "started",
			},
			{ externalId: "Done", name: "Done", suggestedCategory: "done" },
			{
				externalId: "Won't Do",
				name: "Won't Do",
				suggestedCategory: "canceled",
			},
		]);
		// An unknown name takes Jira's own status category.
		expect(ops?.statuses).toEqual([
			{
				externalId: "Waiting for vendor",
				name: "Waiting for vendor",
				suggestedCategory: "started",
			},
		]);
		expect(abc?.tasks.map((t) => t.externalRef)).toEqual([
			"ABC-5",
			"ABC-4",
			"ABC-3",
			"ABC-2",
			"ABC-1",
		]);
	});

	it("reads a story with repeated labels, points, epic, resolution and comments", async () => {
		const bundle = await read(importFixture("jira.csv"));
		const story = byRef(bundle.projects[0]?.tasks ?? [], "ABC-2");
		expect(story).toEqual({
			externalId: "10002",
			externalRef: "ABC-2",
			title: "Card payment",
			description: "Accept Visa and Mastercard.",
			type: "story",
			priority: "medium",
			statusExternalId: "Done",
			labels: ["frontend", "payments"],
			assigneeExternalId: "557058:bbbb-2222",
			parentExternalId: "10001",
			dueDate: null,
			estimate: 5,
			createdAt: "2024-01-05T10:00:00.000Z",
			completedAt: "2024-01-20T16:45:00.000Z",
			comments: [
				{
					authorExternalId: "557058:bbbb-2222",
					authorName: "Bruno Diaz",
					createdAt: "2024-02-01T10:30:00.000Z",
					body: "text with ; inside",
				},
				{
					authorExternalId: "557058:cccc-3333",
					authorName: "557058:cccc-3333",
					createdAt: "2024-02-02T09:05:00.000Z",
					body: "First line\nsecond line",
				},
			],
		});
	});

	it("links a sub-task to its parent even when the parent comes later in the file", async () => {
		const bundle = await read(importFixture("jira.csv"));
		const tasks = bundle.projects[0]?.tasks ?? [];
		const sub = byRef(tasks, "ABC-3");
		expect(sub.type).toBe("task");
		expect(sub.parentExternalId).toBe("10002");
		expect(sub.priority).toBe("high");
		const epic = byRef(tasks, "ABC-1");
		expect(epic.type).toBe("epic");
		expect(epic.parentExternalId).toBeNull();
	});

	it("writes its own words in English by default, under one status id in every language", async () => {
		const csv = [
			"Summary,Issue key,Issue id,Issue Type,Status,Attachment",
			"One,ABC-1,1,Task,,2024-01-01 10:00;acc;a.png;https://x.example/a.png",
		].join("\n");
		const en = await readJira(chunked(csv, 64));
		const es = await read(csv);
		expect(en.projects[0]?.statuses).toEqual([
			{
				externalId: "ocicat:no-status",
				name: "(no status)",
				suggestedCategory: "unstarted",
			},
		]);
		expect(es.projects[0]?.statuses[0]?.name).toBe("(sin estado)");
		expect(es.projects[0]?.tasks[0]?.statusExternalId).toBe(
			en.projects[0]?.tasks[0]?.statusExternalId,
		);
		expect(en.projects[0]?.tasks[0]?.description).toBe(
			"Attachments:\n- [a.png](https://x.example/a.png)",
		);
	});

	it("maps priorities, a won't-do bug with its attachment as a link, and a due date", async () => {
		const bundle = await read(importFixture("jira.csv"));
		const tasks = bundle.projects[0]?.tasks ?? [];
		const bug = byRef(tasks, "ABC-4");
		expect(bug.type).toBe("bug");
		expect(bug.priority).toBe("urgent");
		expect(bug.labels).toEqual(["bug"]);
		expect(bug.completedAt).toBe("2024-01-25T09:00:00.000Z");
		expect(bug.description).toBe(
			"It happens in the cart.\n\nAdjuntos:\n- [screenshot.png](https://acme.example.com/secure/attachment/20001/screenshot.png)",
		);
		const chore = byRef(tasks, "ABC-5");
		expect(chore.priority).toBe("low");
		expect(chore.assigneeExternalId).toBeNull();
		expect(chore.dueDate).toBe("2024-03-15");
		expect(chore.description).toBe(
			'Change "Buy now", and the footer.\nSecond line, with a comma.',
		);
		const ops = bundle.projects[1]?.tasks[0];
		expect(ops?.priority).toBe("none");
	});

	it("lists the assignees and comment authors once, with the names it knows", async () => {
		const bundle = await read(importFixture("jira.csv"));
		expect(bundle.people).toEqual([
			{ externalId: "557058:bbbb-2222", name: "Bruno Diaz", email: null },
			{ externalId: "557058:aaaa-1111", name: "Ana Perez", email: null },
			{ externalId: "557058:cccc-3333", name: "557058:cccc-3333", email: null },
		]);
	});

	it("warns about what it leaves out", async () => {
		const bundle = await read(importFixture("jira.csv"));
		expect(bundle.warnings.map((w) => [w.code, w.count])).toEqual([
			["attachments_as_links", 1],
			["sprints_skipped", 2],
		]);
	});

	it("does not depend on how the file is cut into chunks", async () => {
		const text = importFixture("jira.csv");
		expect(await read(text, 1)).toEqual(await read(text, 100_000));
	});

	it("reads a file saved with ';' and a BOM, and a parent by key in 'Parent id'", async () => {
		const text =
			"﻿Summary;Issue key;Issue id;Issue Type;Status;Priority;Parent id;Created\r\n" +
			"Child;XY-2;2;Subtarea;Abierta;Major;XY-1;2024-02-01 10:00\r\n" +
			"Parent;XY-1;1;Task;Cerrada;Minor;;2024-01-01 10:00\r\n";
		const bundle = await read(text, 5);
		const [project] = bundle.projects;
		expect(project?.externalId).toBe("XY");
		expect(project?.suggestedKey).toBe("XY");
		expect(
			project?.tasks.map((t) => [t.externalRef, t.parentExternalId]),
		).toEqual([
			["XY-2", "1"],
			["XY-1", null],
		]);
		expect(project?.tasks.map((t) => t.priority)).toEqual(["high", "low"]);
		expect(project?.statuses.map((s) => s.suggestedCategory)).toEqual([
			"unstarted",
			"done",
		]);
	});

	it("drops a parent that is not in the file, with a warning", async () => {
		const text =
			"Summary,Issue key,Issue id,Issue Type,Status,Parent\n" +
			"Sola,XY-3,3,Sub-task,To Do,99999\n";
		const bundle = await read(text);
		expect(bundle.projects[0]?.tasks[0]?.parentExternalId).toBeNull();
		expect(bundle.warnings.map((w) => w.code)).toEqual(["missing_parent"]);
	});

	it("keeps the first of two rows with the same issue", async () => {
		const text =
			"Summary,Issue key,Issue id,Status\nOne,XY-1,1,To Do\nAgain,XY-1,1,To Do\n";
		const bundle = await read(text);
		expect(bundle.projects[0]?.tasks.map((t) => t.title)).toEqual(["One"]);
		expect(bundle.warnings.map((w) => [w.code, w.count])).toEqual([
			["duplicate_task", 1],
		]);
	});

	it("rejects a file from another source, with nothing read", async () => {
		for (const other of [
			importFixture("linear.csv"),
			importFixture("trello.json"),
			JSON.stringify(JSON.parse(importFixture("trello.json"))),
			"",
			"just some text\n",
		]) {
			const e = await rejection(read(other));
			expect(e?.code).toBe("validation");
			expect(e?.text?.es).toBe(
				"Este archivo no parece una exportación de Jira",
			);
		}
	});

	it("says how to export in English when a CSV's columns are not Jira's English ones", async () => {
		const spanish =
			"Resumen,Clave de incidencia,ID de la incidencia,Tipo de Incidencia,Estado\n" +
			"Pago con tarjeta,ABC-2,10002,Historia,Listo\n";
		for (const text of [spanish, "Nombre;Fecha;Nota\nUno;hoy;x\n"]) {
			const e = await rejection(read(text));
			expect(e?.code).toBe("validation");
			expect(e?.text?.es).toBe(JIRA_ENGLISH_COLUMNS.es);
			expect(e?.details).toEqual({
				field: "file",
				reason: "jira_english_columns",
			});
		}
		expect(JIRA_ENGLISH_COLUMNS).toEqual({
			es: "No reconocemos las columnas. Pulso lee la exportación de Jira con las columnas en inglés: cambia el idioma de tu perfil de Jira a inglés y vuelve a exportar «Excel CSV (todos los campos)».",
			en: "We don't recognise the columns. Pulso reads the Jira export with English column names: switch your Jira profile language to English and export “Excel CSV (all fields)” again.",
		});
	});

	it("rejects a Jira header with no issues under it", async () => {
		const e = await rejection(read("Summary,Issue key,Issue id,Status\n"));
		expect(e?.code).toBe("validation");
		expect(e?.text?.es).toBe("El archivo no tiene tareas que importar");
	});

	it("rejects more than 20,000 issues and says how many there are", async () => {
		const lines = ["Summary,Issue key,Issue id,Status"];
		for (let i = 1; i <= 20_001; i++) lines.push(`T,XY-${i},${i},To Do`);
		const e = await rejection(read(lines.join("\n"), 1 << 16));
		expect(e?.code).toBe("validation");
		expect(e?.text?.es).toBe(
			"El archivo tiene 20.001 tareas; el máximo es 20.000.",
		);
	});
});
