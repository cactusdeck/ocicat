import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireIntersection, rootOf } from "../../test/intersection";
import { makeMember, makeTask, makeUser } from "../../testing/fixtures";
import type { FakeDb } from "../../testing/handlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { stubLayout } from "./dndLayout";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});

const TODO = "p1-s1";
const DOING = "p1-s2";
const task = (
	n: number,
	statusId: string,
	over: Partial<TaskSummaryDTO> = {},
) => makeTask({ number: n, statusId, ...over });
const epic = (n: number, title: string, rank: string) =>
	makeTask({ number: n, statusId: TODO, type: "epic", title, rank });

type Call = FakeDb["calls"][number];
const callsTo = (db: FakeDb, method: string, pattern: RegExp): Call[] =>
	db.calls.filter((c) => c.method === method && pattern.test(c.path));
const patches = (db: FakeDb) => callsTo(db, "PATCH", /^\/tasks\/[^/]+$/);
const moves = (db: FakeDb) => callsTo(db, "POST", /\/tasks\/[^/]+\/move$/);
const searches = (db: FakeDb) =>
	db.calls
		.filter((c) => c.path.endsWith("/tasks/search"))
		.map((c) => c.body as { within?: unknown });
const countsAsked = (db: FakeDb) =>
	db.calls
		.filter((c) => c.path.endsWith("/tasks/counts"))
		.map((c) => c.body as { groupBy: string; thenBy?: string });

/** What a person hears: the text without what is hidden from readers (initials of an avatar). */
const heard = (el: Element) => {
	const copy = el.cloneNode(true) as Element;
	for (const hidden of copy.querySelectorAll("[aria-hidden='true']"))
		hidden.remove();
	return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
};
const laneNames = async () =>
	(await screen.findAllByRole("heading", { level: 3 })).map(heard);
const lane = async (name: string) =>
	(
		await screen.findByRole("heading", {
			level: 3,
			name: new RegExp(`^${name}`),
		})
	).closest("[data-lane]") as HTMLElement;
const cell = async (laneName: string, status: string) =>
	within(await lane(laneName)).findByRole("group", {
		name: `${status} · ${laneName}`,
	});
const cardOf = async (title: string) =>
	(await screen.findByText(title)).closest("li") as HTMLElement;
const announced = () =>
	document.querySelector('[aria-live="assertive"]')?.textContent ?? "";
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

/** Ana has PUL-3; Beto is the first assigned of PUL-1 (no primary) and the primary of PUL-2; PUL-4 has nobody. */
const PEOPLE = () => [
	task(1, TODO, { assigneeIds: ["u2", "u1"], title: "First of Beto" }),
	task(2, DOING, {
		assigneeIds: ["u1", "u2"],
		primaryAssigneeId: "u2",
		title: "Second of Beto",
	}),
	task(3, TODO, { assigneeIds: ["u1"], title: "From Ana" }),
	task(4, TODO, { title: "Of nobody" }),
];

beforeEach(() => {
	localStorage.clear();
	stubLayout();
});
afterEach(() => vi.restoreAllMocks());

describe("choosing lanes", () => {
	it("the 'Vista' menu offers 'Carriles': 'Ninguno', 'Persona', 'Épica'; 'Persona' goes to the address and draws a lane per person", async () => {
		const { user, path } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: PEOPLE() },
		});
		await screen.findByText("From Ana");
		expect(screen.queryByRole("heading", { level: 3 })).toBeNull();
		await user.click(await screen.findByRole("button", { name: "Vista" }));
		const menu = await screen.findByRole("menu");
		expect(within(menu).getByText("Carriles")).toBeInTheDocument();
		const choices = ["Ninguno", "Persona", "Épica"].map((name) =>
			within(menu).getByRole("menuitemcheckbox", { name }),
		);
		expect(choices[0]).toBeChecked();
		await user.click(choices[1] as HTMLElement);
		await waitFor(() =>
			expect(path()).toBe("/w/acme/p/PUL/board?lanes=assignee"),
		);
		expect(await laneNames()).toEqual([
			"Ana Perez 1",
			"Beto Ruiz 2",
			"Sin asignar 1",
		]);
		// The columns are still there, above the lanes, with their counts.
		expect(
			(await screen.findAllByRole("heading", { level: 2 })).map(heard),
		).toEqual([
			"Por hacer 3",
			"En curso 1",
			"En revisión 0",
			"Hecho 0",
			"Cancelado 0",
		]);
	});

	it("is kept in a saved view and comes back with it", async () => {
		const { db, user, path } = await renderApp(
			"/w/acme/p/PUL/board?lanes=epic",
			{ db: { tasks: PEOPLE() } },
		);
		await user.click(
			await screen.findByRole("button", { name: "Sin guardar" }),
		);
		await user.click(await screen.findByText("Guardar como nueva…"));
		const dialog = await screen.findByRole("dialog", { name: "Guardar vista" });
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre" }),
			"Por épica",
		);
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		await waitFor(() => expect(db.views).toHaveLength(1));
		expect((db.views[0]?.config as { lanes?: string } | undefined)?.lanes).toBe(
			"epic",
		);
		await waitFor(() => expect(path()).toMatch(/lanes=epic/));
		expect(path()).toMatch(/view=/);
	});
});

describe("person lanes", () => {
	it("one lane per person in charge (the primary, else the first assigned), by name, 'Sin asignar' last, cards in their cells", async () => {
		const { db } = await renderApp("/w/acme/p/PUL/board?lanes=assignee", {
			db: { tasks: PEOPLE() },
		});
		expect(await laneNames()).toEqual([
			"Ana Perez 1",
			"Beto Ruiz 2",
			"Sin asignar 1",
		]);
		expect(
			within(await cell("Beto Ruiz", "Por hacer")).getByText("First of Beto"),
		).toBeInTheDocument();
		expect(
			within(await cell("Beto Ruiz", "En curso")).getByText("Second of Beto"),
		).toBeInTheDocument();
		expect(
			within(await cell("Sin asignar", "Por hacer")).getByText("Of nobody"),
		).toBeInTheDocument();
		// Two-level counts, and each cell asks for its own tasks (lane, then column).
		expect(countsAsked(db)).toContainEqual(
			expect.objectContaining({ groupBy: "owner", thenBy: "status" }),
		);
		await waitFor(() =>
			expect(searches(db).map((s) => s.within)).toContainEqual([
				{ field: "owner", key: "u2" },
				{ field: "status", key: DOING },
			]),
		);
		// A cell the counts say is empty asks for nothing.
		expect(searches(db).map((s) => s.within)).not.toContainEqual([
			{ field: "owner", key: "u1" },
			{ field: "status", key: DOING },
		]);
		await expectNoA11yViolations();
	});

	it("a lane past the first three looks whether it is near only once the first lanes have their cards (their short first layout never loads it)", async () => {
		const more = ["Carla", "Dani", "Eva"].map((name, i) =>
			makeUser({
				id: `u${i + 3}`,
				name: `${name} Gil`,
				email: `${name.toLowerCase()}@example.com`,
			}),
		);
		const people = [ana, beto, ...more];
		const asked = (db: FakeDb, userId: string) =>
			searches(db).some((s) =>
				JSON.stringify(s.within ?? null).includes(`"${userId}"`),
			);
		const { db } = await renderApp("/w/acme/p/PUL/board?lanes=assignee", {
			db: {
				users: people,
				members: {
					w1: people.map((p, i) => makeMember(p, i === 0 ? "admin" : "member")),
				},
				tasks: people.map((p, i) =>
					task(i + 1, TODO, { assigneeIds: [p.id], title: `Of ${p.name}` }),
				),
				// The first lanes' cards take a while: until they come, every lane is short.
				searchLatency: 400,
			},
		});
		const dani = await lane("Dani Gil");
		// The board's first layout: the first three lanes are still empty, Dani's is "near".
		fireIntersection(dani);
		await settle();
		expect(asked(db, "u4")).toBe(false);
		// The first three lanes have their cards; Dani's lane is not asked for until it comes near.
		expect(await screen.findByText("Of Carla Gil")).toBeInTheDocument();
		await settle();
		expect(asked(db, "u4")).toBe(false);
		await waitFor(() => expect(rootOf(dani)).toBeDefined());
		fireIntersection(dani);
		expect(await screen.findByText("Of Dani Gil")).toBeInTheDocument();
		expect(asked(db, "u5")).toBe(false);
	});

	it("a lane with nothing that matches the filter is hidden", async () => {
		await renderApp("/w/acme/p/PUL/board?lanes=assignee&f=priority:high", {
			db: {
				tasks: [
					task(1, TODO, { assigneeIds: ["u1"], priority: "high" }),
					task(2, TODO, { assigneeIds: ["u2"], priority: "low" }),
					task(3, TODO, { priority: "low" }),
				],
			},
		});
		expect(await laneNames()).toEqual(["Ana Perez 1"]);
	});

	it("folds a lane and opens it again; folded, it shows no cells", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/board?lanes=assignee", {
			db: { tasks: PEOPLE() },
		});
		const beto = await lane("Beto Ruiz");
		const toggle = within(beto).getByRole("button", { name: /^Beto Ruiz/ });
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		await user.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(within(beto).queryByRole("group")).toBeNull();
		expect(screen.queryByText("First of Beto")).toBeNull();
		await user.click(toggle);
		expect(await within(beto).findByText("First of Beto")).toBeInTheDocument();
	});

	it("with more than 50 people, 50 lanes by name and the rest under 'Otros', folded, which takes no drops and is not offered", async () => {
		const many = Array.from({ length: 52 }, (_, i) =>
			makeUser({
				id: `p${String(i).padStart(2, "0")}`,
				name: `Person ${String(i).padStart(2, "0")}`,
				email: `p${i}@example.com`,
			}),
		);
		const { user } = await renderApp("/w/acme/p/PUL/board?lanes=assignee", {
			db: {
				users: [ana, beto, ...many],
				members: {
					w1: [
						makeMember(ana, "admin"),
						makeMember(beto, "member"),
						...many.map((p) => makeMember(p, "member")),
					],
				},
				tasks: many.map((p, i) => task(i + 1, TODO, { assigneeIds: [p.id] })),
			},
		});
		const names = await laneNames();
		expect(names).toHaveLength(51);
		expect(names[0]).toBe("Person 00 1");
		expect(names[49]).toBe("Person 49 1");
		expect(names[50]).toBe("Otros 2");
		const others = await lane("Otros");
		expect(
			within(others).getByRole("button", { name: /^Otros/ }),
		).toHaveAttribute("aria-expanded", "false");
		// The lane menu offers the lanes on screen only.
		await user.click(
			await screen.findByRole("button", { name: "Mover PUL-1" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Mover a carril…" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "Mover PUL-1 a otro carril",
		});
		expect(
			within(dialog).getByRole("button", { name: "Person 49" }),
		).toBeInTheDocument();
		expect(
			within(dialog).queryByRole("button", { name: "Person 50" }),
		).toBeNull();
		expect(within(dialog).queryByRole("button", { name: "Otros" })).toBeNull();
	});
});

describe("epic lanes", () => {
	it("one lane per epic in the project's order, a sub-task under its parent's epic, a trashed epic's tasks under 'Sin épica', which is last", async () => {
		await renderApp("/w/acme/p/PUL/board?lanes=epic", {
			db: {
				tasks: [
					epic(10, "Payments", "r0002"),
					epic(11, "Login", "r0001"),
					task(1, TODO, { epicId: "t10", title: "Charge" }),
					task(2, DOING, { parentId: "t1", title: "Sub of charging" }),
					task(3, TODO, { epicId: "t11", title: "Sign up" }),
					// Its epic is in the trash: it reads as having none.
					task(4, TODO, { epicId: "t99", title: "Orphan" }),
				],
			},
		});
		// The epics themselves have no epic: they are in "Sin épica" too.
		expect(await laneNames()).toEqual([
			"PUL-11 Login 1",
			"PUL-10 Payments 2",
			"Sin épica 3",
		]);
		expect(
			within(await cell("PUL-10 Payments", "En curso")).getByText(
				"Sub of charging",
			),
		).toBeInTheDocument();
		expect(
			within(await cell("Sin épica", "Por hacer")).getByText("Orphan"),
		).toBeInTheDocument();
	});

	it("'Mover a carril…' changes only the epic (PATCH { epicId }), and the card shows in its new lane at once", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board?lanes=epic", {
			db: {
				tasks: [
					epic(10, "Payments", "r0002"),
					epic(11, "Login", "r0001"),
					task(1, TODO, { epicId: "t10", title: "Charge" }),
					task(3, TODO, { epicId: "t11", title: "Sign up" }),
				],
			},
		});
		db.latency = 300;
		await user.click(
			await screen.findByRole("button", { name: "Mover PUL-1" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Mover a carril…" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "Mover PUL-1 a otro carril",
		});
		// Its own lane is not offered.
		expect(
			within(dialog).queryByRole("button", { name: "PUL-10 Payments" }),
		).toBeNull();
		await user.click(
			within(dialog).getByRole("button", { name: "PUL-11 Login" }),
		);
		expect(
			await within(await cell("PUL-11 Login", "Por hacer")).findByText(
				"Charge",
			),
		).toBeInTheDocument();
		await waitFor(() => expect(patches(db)).toHaveLength(1));
		expect(patches(db)[0]?.body).toEqual({ epicId: "t11" });
		expect(moves(db)).toHaveLength(0);
	});
});

describe("moving between cells", () => {
	const press = (el: Element, x: number, y: number) =>
		fireEvent.mouseDown(el, { button: 0, clientX: x, clientY: y });
	const moveTo = (x: number, y: number) =>
		fireEvent.mouseMove(document, { clientX: x, clientY: y });

	it("dragging from Ana's 'Por hacer' to Beto's 'En curso' makes Beto the person in charge and changes the status, in one gesture", async () => {
		const { db } = await renderApp("/w/acme/p/PUL/board?lanes=assignee", {
			db: { tasks: PEOPLE() },
		});
		const card = await cardOf("From Ana");
		await within(await cell("Beto Ruiz", "En curso")).findByText(
			"Second of Beto",
		);
		// Lanes are 1000 px apart: Ana's is the first, Beto's the second; En curso is 300 px right.
		press(card, 20, 60);
		moveTo(30, 62);
		await waitFor(() => expect(announced()).toMatch(/^Levantaste PUL-3/));
		moveTo(320, 1000 + 40 + 70);
		await waitFor(() =>
			expect(announced()).toBe(
				"PUL-3 está sobre En curso · Beto Ruiz, posición 2 de 2.",
			),
		);
		fireEvent.mouseUp(document, { clientX: 320, clientY: 1110 });
		expect(
			await within(await cell("Beto Ruiz", "En curso")).findByText("From Ana"),
		).toBeInTheDocument();
		await waitFor(() => expect(moves(db)).toHaveLength(1));
		expect(patches(db)[0]?.body).toEqual({
			primaryAssigneeId: "u2",
			addAssigneeIds: ["u2"],
		});
		expect(moves(db)[0]?.body).toEqual({ statusId: DOING, afterTaskId: "t2" });
	});

	it("with the keyboard: ↓ goes to the lane below, → to the next column of the same lane, Space drops there", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board?lanes=assignee", {
			db: { tasks: PEOPLE() },
		});
		const card = await cardOf("From Ana");
		await screen.findByText("Second of Beto");
		card.focus();
		await user.keyboard(" ");
		await waitFor(() =>
			expect(announced()).toBe(
				"Levantaste PUL-3. Está en Por hacer · Ana Perez, posición 1 de 1.",
			),
		);
		await user.keyboard("{ArrowDown}");
		await waitFor(() =>
			expect(announced()).toBe(
				"PUL-3 está sobre Por hacer · Beto Ruiz, posición 1 de 2.",
			),
		);
		await user.keyboard("{ArrowRight}");
		await waitFor(() =>
			expect(announced()).toBe(
				"PUL-3 está sobre En curso · Beto Ruiz, posición 1 de 2.",
			),
		);
		await user.keyboard(" ");
		await waitFor(() => expect(moves(db)).toHaveLength(1));
		expect(patches(db)[0]?.body).toEqual({
			primaryAssigneeId: "u2",
			addAssigneeIds: ["u2"],
		});
		expect(moves(db)[0]?.body).toEqual({ statusId: DOING, afterTaskId: null });
	});

	it("already assigned, the card only becomes theirs (no second assignment)", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board?lanes=assignee", {
			db: { tasks: PEOPLE() },
		});
		// PUL-1 is Beto's (first assigned) and Ana's too: to Ana's lane, Ana becomes primary.
		await user.click(
			await screen.findByRole("button", { name: "Mover PUL-1" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Mover a carril…" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(within(dialog).getByRole("button", { name: "Ana Perez" }));
		await waitFor(() => expect(patches(db)).toHaveLength(1));
		expect(patches(db)[0]?.body).toEqual({ primaryAssigneeId: "u1" });
	});

	it("to 'Sin asignar' the card loses its people", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board?lanes=assignee", {
			db: { tasks: PEOPLE() },
		});
		await user.click(
			await screen.findByRole("button", { name: "Mover PUL-3" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Mover a carril…" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", { name: "Sin asignar" }),
		);
		await waitFor(() => expect(patches(db)).toHaveLength(1));
		expect(patches(db)[0]?.body).toEqual({ removeAssigneeIds: ["u1"] });
	});

	it("into the lane of someone without access to the project: refused, the card comes back and the person is told why", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board?lanes=assignee", {
			db: {
				// Beto is a guest now: he keeps his old tasks but cannot be given new ones.
				members: { w1: [makeMember(ana, "admin"), makeMember(beto, "guest")] },
				tasks: PEOPLE(),
			},
		});
		db.latency = 100;
		await user.click(
			await screen.findByRole("button", { name: "Mover PUL-3" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Mover a carril…" }),
		);
		await user.click(
			within(await screen.findByRole("dialog")).getByRole("button", {
				name: "Beto Ruiz",
			}),
		);
		expect(
			await screen.findByText(
				"Beto Ruiz no puede recibir tareas de este proyecto; PUL-3 volvió a su sitio",
			),
		).toBeInTheDocument();
		expect(
			await within(await cell("Ana Perez", "Por hacer")).findByText("From Ana"),
		).toBeInTheDocument();
		expect(
			within(await cell("Beto Ruiz", "Por hacer")).queryByText("From Ana"),
		).toBeNull();
		expect(moves(db)).toHaveLength(0);
	});

	it("in another order, a card dropped in another lane of the same column only changes its lane", async () => {
		const { db, user } = await renderApp(
			"/w/acme/p/PUL/board?lanes=assignee&sort=priority.asc",
			{ db: { tasks: PEOPLE() } },
		);
		const card = await cardOf("From Ana");
		await screen.findByText("First of Beto");
		card.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowDown}");
		await waitFor(() =>
			expect(announced()).toBe("PUL-3 está sobre Por hacer · Beto Ruiz."),
		);
		await settle();
		await user.keyboard(" ");
		await waitFor(() => expect(patches(db)).toHaveLength(1));
		expect(moves(db)).toHaveLength(0);
	});
});

describe("a move that is half done or cannot be done", () => {
	it("the lane changed but the status did not: the card stays in its new lane, in its old column, and the notice says so", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board?lanes=assignee", {
			db: { tasks: PEOPLE() },
		});
		const card = await cardOf("From Ana");
		await screen.findByText("Second of Beto");
		db.failures["POST /tasks/t3/move"] = {
			status: 409,
			code: "conflict",
			message: "Prueba de nuevo",
		};
		card.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowDown}");
		await user.keyboard("{ArrowRight}");
		await waitFor(() =>
			expect(announced()).toMatch(/^PUL-3 está sobre En curso · Beto Ruiz/),
		);
		await user.keyboard(" ");
		expect(
			await screen.findByText(
				"PUL-3 quedó en el carril Beto Ruiz, pero no pudimos moverla a En curso",
			),
		).toBeInTheDocument();
		expect(patches(db)).toHaveLength(1);
		expect(db.tasks.find((x) => x.id === "t3")?.primaryAssigneeId).toBe("u2");
		expect(
			await within(await cell("Beto Ruiz", "Por hacer")).findByText("From Ana"),
		).toBeInTheDocument();
		expect(
			within(await cell("Beto Ruiz", "En curso")).queryByText("From Ana"),
		).toBeNull();
		await waitFor(() =>
			expect(
				screen.queryByRole("heading", { level: 3, name: /^Ana Perez/ }),
			).toBeNull(),
		);
	});

	const epicBoard = () => [
		epic(10, "Payments", "r0002"),
		epic(11, "Login", "r0001"),
		task(1, TODO, { epicId: "t10", title: "Charge" }),
		task(2, DOING, { parentId: "t1", title: "Sub of charging" }),
		task(3, TODO, { epicId: "t11", title: "Sign up" }),
	];

	it("an epic cannot go into an epic's lane: the lane menu offers them disabled and says why", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board?lanes=epic", {
			db: { tasks: epicBoard() },
		});
		await user.click(
			await screen.findByRole("button", { name: "Mover PUL-10" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Mover a carril…" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "Mover PUL-10 a otro carril",
		});
		const login = within(dialog).getByRole("button", { name: "PUL-11 Login" });
		expect(login).toBeDisabled();
		expect(login).toHaveAccessibleDescription(
			"Una épica no puede tener épica.",
		);
		expect(
			within(dialog).getByRole("button", { name: "PUL-10 Payments" }),
		).toBeDisabled();
		expect(patches(db)).toHaveLength(0);
	});

	it("a sub-task whose epic is its parent's cannot go to 'Sin épica': disabled in the menu, and a drag there is refused with the reason", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board?lanes=epic", {
			db: { tasks: epicBoard() },
		});
		await user.click(
			await screen.findByRole("button", { name: "Mover PUL-2" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Mover a carril…" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "Mover PUL-2 a otro carril",
		});
		const none = within(dialog).getByRole("button", { name: "Sin épica" });
		expect(none).toBeDisabled();
		expect(none).toHaveAccessibleDescription(
			"Su épica viene de su tarea madre: cámbiala en la madre.",
		);
		// Another epic is fine: it gets an epic of its own.
		expect(
			within(dialog).getByRole("button", { name: "PUL-11 Login" }),
		).toBeEnabled();
		await user.keyboard("{Escape}");
		const card = await cardOf("Sub of charging");
		card.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowDown}");
		await waitFor(() =>
			expect(announced()).toBe(
				"PUL-2 no puede ir a En curso · Sin épica. Su épica viene de su tarea madre: cámbiala en la madre.",
			),
		);
		await user.keyboard(" ");
		await settle();
		expect(patches(db)).toHaveLength(0);
		expect(moves(db)).toHaveLength(0);
		expect(
			within(await cell("PUL-10 Payments", "En curso")).getByText(
				"Sub of charging",
			),
		).toBeInTheDocument();
	});
});
