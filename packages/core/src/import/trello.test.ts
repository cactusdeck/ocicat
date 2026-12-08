import { describe, expect, it } from "vitest";
import { importFixture } from "../testing/importFixtures";
import { rejection } from "../testing/taskFixtures";
import type { ImportTask } from "./model";
import { readTrello } from "./trello";

const CARD = {
	open: "659e78b0a1b2c3d4e5f60301",
	doing: "65a0f888a1b2c3d4e5f60302",
	done: "65a53a60a1b2c3d4e5f60303",
	closed: "65ab99a0a1b2c3d4e5f60304",
	inArchivedList: "65952594a1b2c3d4e5f60305",
};
const card = (tasks: ImportTask[], id: string) => {
	const task = tasks.find((t) => t.externalId === id);
	if (!task) throw new Error(`no ${id}`);
	return task;
};

describe("readTrello", () => {
	it("reads the export as a stream: in small pieces it gives the same bundle as whole", async () => {
		const text = importFixture("trello.json");
		async function* pieces(size: number) {
			for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
		}
		const whole = await readTrello(text);
		for (const size of [1, 7, 64, 1000])
			expect(await readTrello(pieces(size))).toEqual(whole);
	});

	it("makes one project from the board, with its open lists as statuses in order", async () => {
		const bundle = await readTrello(importFixture("trello.json"), "es");
		expect(bundle.source).toBe("trello");
		const [board] = bundle.projects;
		expect(bundle.projects).toHaveLength(1);
		expect(board?.externalId).toBe("65952594a1b2c3d4e5f60001");
		expect(board?.name).toBe("Lanzamiento app");
		expect(board?.suggestedKey).toBe("LA");
		expect(board?.statuses).toEqual([
			{
				externalId: "65952594a1b2c3d4e5f60201",
				name: "Por hacer",
				suggestedCategory: "unstarted",
			},
			{
				externalId: "65952594a1b2c3d4e5f60202",
				name: "Haciendo",
				suggestedCategory: "started",
			},
			{
				externalId: "65952594a1b2c3d4e5f60203",
				name: "Hecho",
				suggestedCategory: "done",
			},
			{
				externalId: "trello:archived",
				name: "Archivadas",
				suggestedCategory: "canceled",
			},
		]);
	});

	it("names the archived status in English by default", async () => {
		const bundle = await readTrello(importFixture("trello.json"));
		expect(bundle.projects[0]?.statuses.at(-1)).toEqual({
			externalId: "trello:archived",
			name: "Archived",
			suggestedCategory: "canceled",
		});
	});

	it("reads a card with members, labels, due date, checklist, attachment and comments", async () => {
		const bundle = await readTrello(importFixture("trello.json"), "es");
		expect(card(bundle.projects[0]?.tasks ?? [], CARD.open)).toEqual({
			externalId: CARD.open,
			externalRef: "https://trello.com/c/AbCd0001",
			title: "Diseñar pantalla de inicio",
			description:
				"Usar la paleta nueva.\n\n" +
				"**Pantallas**\n- [x] Inicio\n- [ ] Perfil\n\n" +
				"Adjuntos:\n- [boceto.png](https://trello.example.com/1/cards/659e78b0a1b2c3d4e5f60301/attachments/boceto.png)",
			type: "task",
			priority: "none",
			statusExternalId: "65952594a1b2c3d4e5f60201",
			labels: ["Diseño"],
			assigneeExternalId: "5a1b2c3d4e5f600000000001",
			parentExternalId: null,
			dueDate: "2024-02-15",
			estimate: null,
			createdAt: "2024-01-10T11:00:00.000Z",
			completedAt: null,
			comments: [
				{
					authorExternalId: "5a1b2c3d4e5f600000000001",
					authorName: "Ana Pérez",
					createdAt: "2024-01-16T09:30:00.000Z",
					body: "Primer boceto subido.",
				},
				{
					authorExternalId: "5a1b2c3d4e5f600000000009",
					authorName: "Diego Soto",
					createdAt: "2024-01-17T10:00:00.000Z",
					body: "Ojo con el modo oscuro.",
				},
			],
		});
	});

	it("names a label without a name by its color and leaves an empty description null", async () => {
		const bundle = await readTrello(importFixture("trello.json"));
		const doing = card(bundle.projects[0]?.tasks ?? [], CARD.doing);
		expect(doing.labels).toEqual(["red"]);
		expect(doing.description).toBeNull();
		expect(doing.completedAt).toBeNull();
	});

	it("puts closed cards and cards of archived lists in the canceled status", async () => {
		const bundle = await readTrello(importFixture("trello.json"));
		const tasks = bundle.projects[0]?.tasks ?? [];
		for (const id of [CARD.closed, CARD.inArchivedList]) {
			const t = card(tasks, id);
			expect(t.statusExternalId).toBe("trello:archived");
			expect(t.completedAt).not.toBeNull();
		}
		expect(card(tasks, CARD.done).completedAt).toBe("2024-01-30T12:00:00.000Z");
	});

	it("lists the board members and anyone else who commented", async () => {
		const bundle = await readTrello(importFixture("trello.json"));
		expect(bundle.people).toEqual([
			{
				externalId: "5a1b2c3d4e5f600000000001",
				name: "Ana Pérez",
				email: null,
			},
			{
				externalId: "5a1b2c3d4e5f600000000002",
				name: "Bruno Díaz",
				email: null,
			},
			{
				externalId: "5a1b2c3d4e5f600000000009",
				name: "Diego Soto",
				email: null,
			},
		]);
		expect(bundle.warnings.map((w) => [w.code, w.count])).toEqual([
			["attachments_as_links", 1],
		]);
	});

	it("adds no canceled status when nothing is archived, and keeps the first of several members", async () => {
		const bundle = await readTrello(
			JSON.stringify({
				id: "b1",
				name: "Tablero",
				lists: [{ id: "l1", name: "To Do", closed: false, pos: 1 }],
				members: [],
				cards: [
					{ id: "c1", name: "Uno", idList: "l1", idMembers: ["m1", "m2"] },
					{ id: "c2", name: "Perdida", idList: "nope" },
				],
			}),
		);
		const [board] = bundle.projects;
		expect(board?.statuses.map((s) => s.externalId)).toEqual(["l1"]);
		expect(board?.tasks.map((t) => [t.title, t.assigneeExternalId])).toEqual([
			["Uno", "m1"],
		]);
		expect(board?.tasks[0]?.createdAt).toBeNull();
		expect(bundle.people.map((p) => [p.externalId, p.name])).toEqual([
			["m1", "m1"],
		]);
		expect(bundle.warnings.map((w) => [w.code, w.count])).toEqual([
			["orphan_card", 1],
			["extra_assignees", 1],
		]);
	});

	it("warns that comments may be missing when the export hit Trello's 1,000 actions", async () => {
		const actions = Array.from({ length: 1000 }, (_, i) => ({
			id: `a${i}`,
			type: "updateCard",
			date: "2024-01-01T00:00:00.000Z",
		}));
		const bundle = await readTrello(
			JSON.stringify({ id: "b1", name: "T", lists: [], cards: [], actions }),
		);
		expect(bundle.warnings.map((w) => w.code)).toEqual([
			"comments_may_be_missing",
		]);
	});

	it("ignores fields of the wrong type instead of failing", async () => {
		const bundle = await readTrello(
			JSON.stringify({
				id: "b1",
				name: "T",
				lists: [{ id: "l1", name: 5 }, null],
				cards: [
					null,
					{ id: "c1", name: ["x"], idList: "l1", labels: "no", due: 7 },
				],
				actions: [{ type: "commentCard", data: null }],
				checklists: "no",
			}),
		);
		const [board] = bundle.projects;
		expect(board?.statuses).toEqual([
			{ externalId: "l1", name: "l1", suggestedCategory: "unstarted" },
		]);
		expect(board?.tasks.map((t) => [t.title, t.labels, t.dueDate])).toEqual([
			["", [], null],
		]);
	});

	it("rejects a file that is not a Trello board export", async () => {
		for (const other of [
			importFixture("jira.csv"),
			"",
			"[]",
			"null",
			'{"cards": []}',
			JSON.stringify({ id: "b", name: "x", cards: {}, lists: [] }),
		]) {
			const e = await rejection(readTrello(other));
			expect(e?.code).toBe("validation");
			expect(e?.text?.es).toBe(
				"Este archivo no parece una exportación de Trello",
			);
		}
	});

	it("rejects more than 20,000 cards and says how many there are", async () => {
		const cards = Array.from({ length: 20_001 }, (_, i) => ({
			id: `c${i}`,
			name: "T",
			idList: "l1",
		}));
		const e = await rejection(
			readTrello(
				JSON.stringify({
					id: "b1",
					name: "T",
					lists: [{ id: "l1", name: "To Do" }],
					cards,
				}),
			),
		);
		expect(e?.text?.es).toBe(
			"El archivo tiene 20.001 tareas; el máximo es 20.000.",
		);
	});
});
