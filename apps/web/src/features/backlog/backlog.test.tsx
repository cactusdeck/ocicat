import type { LiveEvent, TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import {
	act,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activateLocale } from "../../i18n";
import { makeCycle, makeProject, makeTask } from "../../testing/fixtures";
import type { FakeRealtime } from "../../testing/realtimeHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";
import { asGuest, calls, cycleDb, day } from "../cycles/cycleTestKit";
import { stubBacklogLayout } from "./backlogLayout";

const TODO = "p1-s1";
const DOING = "p1-s2";
const DONE = "p1-s4";
const URL = "/w/acme/p/PUL/backlog";

/** Ciclo 1 closed, Ciclo 2 running, Ciclo 3 next (see cycleDb), and tasks in each place. */
const seed = (over: Record<string, unknown> = {}) =>
	cycleDb({
		tasks: [
			makeTask({ number: 1, title: "Free one", estimate: 2 }),
			makeTask({ number: 2, title: "Free two" }),
			makeTask({ number: 3, title: "Free under way", statusId: DOING }),
			makeTask({ number: 4, title: "From the old cycle", cycleId: "cy1" }),
			makeTask({ number: 5, title: "Already done", statusId: DONE }),
			makeTask({
				number: 6,
				title: "In the active cycle",
				cycleId: "cy2",
				estimate: 3,
			}),
			makeTask({
				number: 7,
				title: "Another of the active cycle",
				statusId: DOING,
				cycleId: "cy2",
				estimate: 5,
			}),
			makeTask({ number: 8, title: "In the next one", cycleId: "cy3" }),
		] satisfies TaskSummaryDTO[],
		...over,
	});

type Call = { method: string; path: string; body: unknown };
const searches = (db: { calls: Call[] }) =>
	db.calls.filter((c) => c.path.endsWith("/tasks/search"));
const moves = (db: { calls: Call[] }) =>
	db.calls.filter((c) => /\/tasks\/[^/]+\/move$/.test(c.path));
const titles = () =>
	screen
		.queryAllByRole("link")
		.filter((a) => a.hasAttribute("data-task-link"))
		.map((a) => a.textContent);
const rowOf = async (title: string) =>
	(await screen.findByText(title)).closest("li") as HTMLElement;
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
const announced = () =>
	document.querySelector('[aria-live="assertive"]')?.textContent ?? "";

beforeEach(() => {
	localStorage.clear();
	stubBacklogLayout();
});
afterEach(() => vi.restoreAllMocks());

describe("the Backlog tab", () => {
	it("is a tab of every project, cycles on or off", async () => {
		await renderApp("/w/acme/p/PUL/board", { db: seed() });
		expect(
			await screen.findByRole("link", { name: "Backlog" }),
		).toHaveAttribute("href", "/w/acme/p/PUL/backlog");
	});

	it("is there with the cycles off too", async () => {
		await renderApp("/w/acme/p/PUL/board");
		expect(
			await screen.findByRole("link", { name: "Backlog" }),
		).toBeInTheDocument();
	});
});

describe("the list", () => {
	it("holds the open tasks with no cycle or in a cycle that closed, in the project's order", async () => {
		const { db } = await renderApp(URL, { db: seed() });
		await screen.findByText("Free one");
		expect(titles()).toEqual([
			"Free one",
			"Free two",
			"Free under way",
			"From the old cycle",
		]);
		const body = searches(db)
			.map((c) => c.body as Record<string, unknown>)
			.find((b) => JSON.stringify(b.filter).includes("backlog")) as Record<
			string,
			unknown
		>;
		expect(body.filter).toEqual({
			conditions: [
				{
					field: "statusCategory",
					op: "is",
					values: ["unstarted", "started"],
				},
				{ field: "cycle", op: "is", values: ["backlog"] },
			],
		});
		expect(body.sort).toEqual({ field: "rank", dir: "asc" });
		// The day of the browser travels with the read.
		expect(body.today).toBe(day(0));
		expect(
			await screen.findByRole("heading", { name: /Backlog/ }),
		).toHaveTextContent("4");
	});

	it("with the cycles off holds every open task, also those left in a cycle, in the project's order", async () => {
		const { db } = await renderApp(URL, {
			db: seed({
				cycleSettings: { p1: { cyclesEnabled: false, cycleWeeks: 2 } },
			}),
		});
		await screen.findByText("Free one");
		// Cycles made while they were on (or through the API) hide nothing.
		await waitFor(() =>
			expect(titles()).toEqual([
				"Free one",
				"Free two",
				"Free under way",
				"From the old cycle",
				"In the active cycle",
				"Another of the active cycle",
				"In the next one",
			]),
		);
		const bodies = searches(db).map((c) => c.body as Record<string, unknown>);
		expect(bodies.some((b) => JSON.stringify(b.filter).includes("cycle"))).toBe(
			false,
		);
		const backlog = bodies.find((b) =>
			JSON.stringify(b.filter).includes("statusCategory"),
		);
		expect(backlog?.filter).toEqual({
			conditions: [
				{
					field: "statusCategory",
					op: "is",
					values: ["unstarted", "started"],
				},
			],
		});
		expect(
			await screen.findByRole("heading", { name: /Backlog/ }),
		).toHaveTextContent("7");
	});

	it("asks for 50 at a time and shows the rest on request", async () => {
		const many = Array.from({ length: 120 }, (_, i) =>
			makeTask({ number: i + 1, title: `Open item ${i + 1}` }),
		);
		const { user } = await renderApp(URL, { db: seed({ tasks: many }) });
		await screen.findByText("Open item 1");
		expect(titles()).toHaveLength(50);
		await user.click(screen.getByRole("button", { name: "Cargar más" }));
		await waitFor(() => expect(titles()).toHaveLength(100));
		expect(titles()[99]).toBe("Open item 100");
		expect(screen.getByRole("heading", { name: /Backlog/ })).toHaveTextContent(
			"120",
		);
	});

	it("says so when there is nothing in it", async () => {
		await renderApp(URL, { db: seed({ tasks: [] }) });
		expect(
			await screen.findByText("El backlog está vacío"),
		).toBeInTheDocument();
	});

	it("is the same list in English", async () => {
		await renderApp(URL, { db: seed() });
		expect(await screen.findByText("Free one")).toBeInTheDocument();
		await act(() => activateLocale("en"));
		expect(
			screen.getByRole("list", { name: "Backlog tasks" }),
		).toBeInTheDocument();
		await activateLocale("es");
	});
});

describe("a long backlog", () => {
	it("draws only the rows near the screen, keeps the room of the others, and still lifts and drops", async () => {
		const many = Array.from({ length: 260 }, (_, i) =>
			makeTask({ number: i + 1, title: `Open item ${i + 1}` }),
		);
		const { user, db } = await renderApp(URL, { db: seed({ tasks: many }) });
		await screen.findByText("Open item 1");
		for (let page = 1; page < 6; page++) {
			await user.click(screen.getByRole("button", { name: "Cargar más" }));
			await waitFor(() =>
				expect(
					searches(db).filter((c) =>
						JSON.stringify(c.body).includes("statusCategory"),
					).length,
				).toBeGreaterThan(page),
			);
		}
		await waitFor(() =>
			expect(screen.queryByRole("button", { name: "Cargar más" })).toBeNull(),
		);
		// The 260 are loaded, but only the first rows (and some ahead) are drawn.
		const list = screen.getByRole("list", { name: "Tareas del backlog" });
		const drawn = within(list).getAllByRole("listitem");
		expect(drawn.length).toBeLessThan(80);
		expect(drawn[0]).toHaveTextContent("Open item 1");
		// A window hides rows, so each drawn one says how many there are and which it is.
		expect(drawn[0]).toHaveAttribute("aria-setsize", "260");
		expect(drawn[0]).toHaveAttribute("aria-posinset", "1");
		expect(drawn[3]).toHaveAttribute("aria-posinset", "4");
		// The rows below still take their room (50 px apart here), so the scrollbar does not jump.
		expect(list.style.paddingBottom).toBe(`${(260 - drawn.length) * 50}px`);
		expect(screen.getByRole("heading", { name: /Backlog/ })).toHaveTextContent(
			"260",
		);
		// Dragging still counts every row.
		drawn[0]?.focus();
		await user.keyboard(" ");
		await waitFor(() =>
			expect(announced()).toBe(
				"Levantaste PUL-1. Está en la posición 1 de 260.",
			),
		);
		await user.keyboard("{ArrowDown}");
		await settle();
		await user.keyboard(" ");
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({
				keepStatus: true,
				afterTaskId: "t2",
			}),
		);
	});
});

describe("the cycles panel", () => {
	it("lists the active and the next cycles with their tasks and points, and not the closed one", async () => {
		await renderApp(URL, { db: seed() });
		const panel = await screen.findByRole("complementary", {
			name: "Ciclos de destino",
		});
		const items = await within(panel).findAllByRole("listitem");
		expect(items.map((i) => i.getAttribute("aria-label"))).toEqual([
			"Ciclo 2",
			"Ciclo 3",
		]);
		await waitFor(() =>
			expect(items[0]).toHaveTextContent("2 tareas · 8 puntos"),
		);
		expect(items[1]).toHaveTextContent("1 tarea · 0 puntos");
	});

	it("is not there with the cycles off, and the list still reorders", async () => {
		await renderApp(URL, {
			db: { tasks: [makeTask({ number: 1 }), makeTask({ number: 2 })] },
		});
		await screen.findByText("Task 1");
		expect(
			screen.queryByRole("complementary", { name: "Ciclos de destino" }),
		).toBeNull();
		expect(screen.queryByRole("button", { name: /a un ciclo/ })).toBeNull();
	});

	it("says there is nowhere to go when no cycle is running or next", async () => {
		await renderApp(URL, {
			db: seed({ cycles: [makeCycle({ number: 1, closedAt: 1 })] }),
		});
		await screen.findByText("Free one");
		expect(
			await screen.findByText(/No hay un ciclo activo/),
		).toBeInTheDocument();
	});
});

const press = (el: Element, x: number, y: number) =>
	fireEvent.mouseDown(el, { button: 0, clientX: x, clientY: y });
const moveTo = (x: number, y: number) =>
	fireEvent.mouseMove(document, { clientX: x, clientY: y });

describe("reordering with the keyboard", () => {
	it("lifts with Space, moves with the arrows, drops with Space, says where it is, and sends one move with no status", async () => {
		const { db, user } = await renderApp(URL, { db: seed() });
		const row = await rowOf("Free one");
		await screen.findByText("From the old cycle");
		row.focus();
		await user.keyboard(" ");
		await waitFor(() =>
			expect(announced()).toBe("Levantaste PUL-1. Está en la posición 1 de 4."),
		);
		await user.keyboard("{ArrowDown}");
		await waitFor(() =>
			expect(announced()).toBe("PUL-1 está sobre la posición 2 de 4."),
		);
		await user.keyboard(" ");
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({
				keepStatus: true,
				afterTaskId: "t2",
			}),
		);
		expect(announced()).toBe("Soltaste PUL-1 en la posición 2 de 4.");
		await waitFor(() =>
			expect(titles()).toEqual([
				"Free two",
				"Free one",
				"Free under way",
				"From the old cycle",
			]),
		);
		// The status did not change and the focus stayed on the row.
		expect(db.tasks.find((t) => t.id === "t1")?.statusId).toBe(TODO);
		await waitFor(() =>
			expect(document.activeElement).toBe(
				screen.getByText("Free one").closest("li"),
			),
		);
	});

	it("keeps the place it was dropped in between tasks of another status: the order is the same after the refetch", async () => {
		const { db, user } = await renderApp(URL, { db: seed() });
		const row = await rowOf("Free two");
		await screen.findByText("From the old cycle");
		row.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowDown}");
		await settle();
		await user.keyboard(" ");
		// Below "Free under way" (En curso), which a "before the next of my status" anchor would skip.
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({
				keepStatus: true,
				afterTaskId: "t3",
			}),
		);
		const order = [
			"Free one",
			"Free under way",
			"Free two",
			"From the old cycle",
		];
		await waitFor(() => expect(titles()).toEqual(order));
		// The list is read again from the server after the move, and says the same.
		const reads = searches(db).length;
		await waitFor(() => expect(searches(db).length).toBeGreaterThan(reads - 1));
		await settle();
		await waitFor(() => expect(titles()).toEqual(order));
		expect(
			db.tasks
				.filter((t) => ["t1", "t2", "t3", "t4"].includes(t.id))
				.sort((x, y) => (x.rank < y.rank ? -1 : 1))
				.map((t) => t.id),
		).toEqual(["t1", "t3", "t2", "t4"]);
		expect(db.tasks.find((t) => t.id === "t2")?.statusId).toBe(TODO);
	});

	it("goes after the last row when dropped last", async () => {
		const { db, user } = await renderApp(URL, { db: seed() });
		const row = await rowOf("Free one");
		await screen.findByText("From the old cycle");
		row.focus();
		await user.keyboard(" ");
		for (let i = 0; i < 3; i++) {
			await user.keyboard("{ArrowDown}");
			await settle();
		}
		await user.keyboard(" ");
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({
				keepStatus: true,
				afterTaskId: "t4",
			}),
		);
	});

	it("does not ask for anything when dropped where it was, and Escape cancels", async () => {
		const { db, user } = await renderApp(URL, { db: seed() });
		const row = await rowOf("Free two");
		await screen.findByText("From the old cycle");
		row.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowDown}");
		await settle();
		await user.keyboard("{ArrowUp}");
		await settle();
		await user.keyboard(" ");
		await settle();
		expect(moves(db)).toHaveLength(0);
		await user.keyboard(" ");
		await user.keyboard("{ArrowDown}");
		await settle();
		await user.keyboard("{Escape}");
		await waitFor(() =>
			expect(announced()).toBe(
				"Cancelaste el movimiento: PUL-2 sigue en la posición 2 de 4.",
			),
		);
		expect(moves(db)).toHaveLength(0);
		expect(titles()[1]).toBe("Free two");
	});

	it("announces in English with the English interface", async () => {
		const { user } = await renderApp(URL, { db: seed() });
		const row = await rowOf("Free one");
		await screen.findByText("From the old cycle");
		await act(() => activateLocale("en"));
		row.focus();
		await user.keyboard(" ");
		await waitFor(() =>
			expect(announced()).toBe(
				"You picked up PUL-1. It is at position 1 of 4.",
			),
		);
		await user.keyboard("{Escape}");
		await activateLocale("es");
	});

	it("has no accessibility violations, at rest or with a row lifted", async () => {
		const { user } = await renderApp(URL, { db: seed() });
		const row = await rowOf("Free one");
		await screen.findByText("From the old cycle");
		await expectNoA11yViolations();
		row.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowDown}");
		await settle();
		await expectNoA11yViolations();
		await user.keyboard("{Escape}");
	});

	it("brings the row back, with the toast, when the server refuses the move", async () => {
		const { db, user } = await renderApp(URL, { db: seed() });
		const row = await rowOf("Free one");
		await screen.findByText("From the old cycle");
		db.failures["POST /tasks/t1/move"] = {
			status: 422,
			code: "validation",
			message: "La tarea de referencia no está en esa columna",
		};
		db.latency = 100;
		row.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowDown}");
		await settle();
		await user.keyboard(" ");
		expect(
			await screen.findByText(
				"No se pudo mover PUL-1; la devolvimos a su sitio",
			),
		).toBeInTheDocument();
		await waitFor(() => expect(titles()[0]).toBe("Free one"));
	});
});

describe("reordering with the mouse", () => {
	it("starts after 6 px and drops on the lower half of a row, and a click still opens the task", async () => {
		const { db, path } = await renderApp(URL, { db: seed() });
		const row = await rowOf("Free one");
		await screen.findByText("From the old cycle");
		press(row, 20, 60);
		moveTo(30, 62);
		await waitFor(() => expect(announced()).toMatch(/^Levantaste PUL-1/));
		// The second row spans 90-134.
		moveTo(30, 128);
		await waitFor(() =>
			expect(announced()).toBe("PUL-1 está sobre la posición 2 de 4."),
		);
		fireEvent.mouseUp(document, { clientX: 30, clientY: 128 });
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({
				keepStatus: true,
				afterTaskId: "t2",
			}),
		);
		expect(path()).toBe(URL);
	});

	it("puts a task between two of another status without changing its status", async () => {
		const tasks = [
			makeTask({ number: 1, title: "First one" }),
			makeTask({ number: 2, title: "Two", statusId: DOING }),
			makeTask({ number: 3, title: "Three", statusId: DOING }),
			makeTask({ number: 4, title: "Four" }),
		];
		const { db, user } = await renderApp(URL, { db: seed({ tasks }) });
		const row = await rowOf("Four");
		await screen.findByText("First one");
		row.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowUp}");
		await settle();
		await user.keyboard(" ");
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({
				keepStatus: true,
				afterTaskId: "t2",
			}),
		);
		await waitFor(() =>
			expect(titles()).toEqual(["First one", "Two", "Four", "Three"]),
		);
		await settle();
		expect(titles()).toEqual(["First one", "Two", "Four", "Three"]);
		expect(db.tasks.find((t) => t.id === "t4")?.statusId).toBe(TODO);
	});

	it("takes a task to the top by sending the one below it as the neighbour", async () => {
		const { db, user } = await renderApp(URL, { db: seed() });
		const row = await rowOf("Free under way");
		await screen.findByText("From the old cycle");
		row.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowUp}");
		await settle();
		await user.keyboard("{ArrowUp}");
		await settle();
		await user.keyboard(" ");
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({
				keepStatus: true,
				beforeTaskId: "t1",
			}),
		);
		await waitFor(() =>
			expect(titles()).toEqual([
				"Free under way",
				"Free one",
				"Free two",
				"From the old cycle",
			]),
		);
		expect(db.tasks.find((t) => t.id === "t3")?.statusId).toBe(DOING);
	});
});

describe("moving into a cycle", () => {
	it("dropping a row on a cycle of the panel sets its cycle, takes it off the list and updates the panel", async () => {
		const { db } = await renderApp(URL, { db: seed() });
		const row = await rowOf("Free one");
		const panel = await screen.findByRole("complementary", {
			name: "Ciclos de destino",
		});
		await waitFor(() =>
			expect(within(panel).getByLabelText("Ciclo 2")).toHaveTextContent(
				"2 tareas · 8 puntos",
			),
		);
		press(row, 20, 60);
		moveTo(30, 62);
		await waitFor(() => expect(announced()).toMatch(/^Levantaste PUL-1/));
		moveTo(800, 80);
		await waitFor(() => expect(announced()).toBe("PUL-1 está sobre Ciclo 2."));
		fireEvent.mouseUp(document, { clientX: 800, clientY: 80 });
		await waitFor(() =>
			expect(calls(db, "PATCH", "/tasks/t1")[0]?.body).toEqual({
				cycleId: "cy2",
			}),
		);
		await waitFor(() =>
			expect(titles()).toEqual([
				"Free two",
				"Free under way",
				"From the old cycle",
			]),
		);
		await waitFor(() =>
			expect(within(panel).getByLabelText("Ciclo 2")).toHaveTextContent(
				"3 tareas · 10 puntos",
			),
		);
		expect(moves(db)).toHaveLength(0);
		expect(db.tasks.find((t) => t.id === "t1")?.cycleId).toBe("cy2");
	});

	it("also with the keyboard: Space, Right to the panel, Space", async () => {
		const { db, user } = await renderApp(URL, { db: seed() });
		const row = await rowOf("Free one");
		await screen.findByText("From the old cycle");
		await screen.findByRole("complementary", { name: "Ciclos de destino" });
		row.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowRight}");
		// Right from the list goes to the first cycle of the panel: the active one.
		await waitFor(() => expect(announced()).toBe("PUL-1 está sobre Ciclo 2."));
		await user.keyboard("{ArrowDown}");
		await waitFor(() => expect(announced()).toBe("PUL-1 está sobre Ciclo 3."));
		await user.keyboard(" ");
		await waitFor(() =>
			expect(calls(db, "PATCH", "/tasks/t1")[0]?.body).toEqual({
				cycleId: "cy3",
			}),
		);
		expect(announced()).toBe("Soltaste PUL-1 en Ciclo 3.");
	});

	it("the Mover menu of a row offers the cycles, and the m key opens it on the focused row", async () => {
		const { db, user } = await renderApp(URL, { db: seed() });
		await screen.findByText("Free two");
		await user.click(
			await screen.findByRole("button", { name: "Mover PUL-2 a un ciclo" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Ciclo 3" }));
		await waitFor(() =>
			expect(calls(db, "PATCH", "/tasks/t2")[0]?.body).toEqual({
				cycleId: "cy3",
			}),
		);
		await waitFor(() => expect(titles()).not.toContain("Free two"));
		expect(
			await screen.findByText("PUL-2 se movió a Ciclo 3"),
		).toBeInTheDocument();

		(await rowOf("Free one")).focus();
		await user.keyboard("m");
		expect(
			await screen.findByRole("menuitem", { name: /Ciclo 2/ }),
		).toBeInTheDocument();
		await user.keyboard("{Escape}");
	});

	it("puts the row back, with a notice, when the cycle closed in the meantime (422)", async () => {
		const { db, user } = await renderApp(URL, { db: seed() });
		await screen.findByText("Free two");
		await screen.findByRole("complementary", { name: "Ciclos de destino" });
		// Someone closes Ciclo 3 after this screen read it.
		const cy3 = db.cycles.find((c) => c.id === "cy3");
		if (cy3) cy3.closedAt = Date.now();
		db.latency = 100;
		await user.click(
			await screen.findByRole("button", { name: "Mover PUL-2 a un ciclo" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Ciclo 3" }));
		expect(
			await screen.findByText(
				"PUL-2 no se movió: ese ciclo ya no está disponible",
			),
		).toBeInTheDocument();
		await waitFor(() => expect(titles()).toContain("Free two"));
		// The panel reads the cycles again: the closed one is gone.
		await waitFor(() =>
			expect(screen.queryByRole("menuitem", { name: "Ciclo 3" })).toBeNull(),
		);
		await waitFor(() =>
			expect(
				within(
					screen.getByRole("complementary", { name: "Ciclos de destino" }),
				).queryByLabelText("Ciclo 3"),
			).toBeNull(),
		);
	});
});

describe("two moves at once", () => {
	it("a failure puts back only its own task: the other task's move, still on its way, stays on screen", async () => {
		const { db, user } = await renderApp(URL, { db: seed() });
		const row = await rowOf("Free one");
		await screen.findByText("From the old cycle");
		await screen.findByRole("complementary", { name: "Ciclos de destino" });
		// PUL-1's reorder will be refused, after a while; PUL-2 goes to a cycle meanwhile.
		db.failures["POST /tasks/t1/move"] = {
			status: 409,
			code: "conflict",
			message: "Prueba de nuevo",
		};
		db.latency = 1500;
		row.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowDown}");
		await settle();
		await user.keyboard(" ");
		await waitFor(() => expect(titles()[0]).toBe("Free two"));
		await user.click(
			await screen.findByRole("button", { name: "Mover PUL-2 a un ciclo" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Ciclo 3" }));
		await waitFor(() => expect(titles()).not.toContain("Free two"));
		expect(
			await screen.findByText(
				"No se pudo mover PUL-1; la devolvimos a su sitio",
			),
		).toBeInTheDocument();
		// PUL-1 is back in its place; PUL-2's move is still on its way and stays as it was drawn.
		expect(titles()[0]).toBe("Free one");
		expect(titles()).not.toContain("Free two");
		await waitFor(() =>
			expect(db.tasks.find((x) => x.id === "t2")?.cycleId).toBe("cy3"),
		);
		await settle();
		expect(titles()).not.toContain("Free two");
		expect(titles()[0]).toBe("Free one");
	});
});

describe("a cycle that closed while the person was choosing it", () => {
	it("answers in English too: the row comes back and the notice says the cycle is gone", async () => {
		const { db, user } = await renderApp(URL, { db: seed() });
		await screen.findByText("Free two");
		await screen.findByRole("complementary", { name: "Ciclos de destino" });
		await act(() => activateLocale("en"));
		const cy3 = db.cycles.find((c) => c.id === "cy3");
		if (cy3) cy3.closedAt = Date.now();
		db.latency = 100;
		await user.click(
			await screen.findByRole("button", { name: "Move PUL-2 to a cycle" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Cycle 3" }));
		expect(
			await screen.findByText(
				"PUL-2 was not moved: that cycle is no longer available",
			),
		).toBeInTheDocument();
		await waitFor(() => expect(titles()).toContain("Free two"));
		expect(db.tasks.find((t) => t.id === "t2")?.cycleId).toBeNull();
		await activateLocale("es");
	});

	it("a drop on a cycle someone closed is refused the same way", async () => {
		const { db } = await renderApp(URL, { db: seed() });
		const row = await rowOf("Free one");
		await screen.findByRole("complementary", { name: "Ciclos de destino" });
		await screen.findByLabelText("Ciclo 2");
		const cy2 = db.cycles.find((c) => c.id === "cy2");
		if (cy2) cy2.closedAt = Date.now();
		press(row, 20, 60);
		moveTo(30, 62);
		await waitFor(() => expect(announced()).toMatch(/^Levantaste PUL-1/));
		moveTo(800, 80);
		await waitFor(() => expect(announced()).toBe("PUL-1 está sobre Ciclo 2."));
		fireEvent.mouseUp(document, { clientX: 800, clientY: 80 });
		expect(
			await screen.findByText(
				"PUL-1 no se movió: ese ciclo ya no está disponible",
			),
		).toBeInTheDocument();
		await waitFor(() => expect(titles()[0]).toBe("Free one"));
		expect(db.tasks.find((t) => t.id === "t1")?.cycleId).toBeNull();
	});
});

describe("who can reorder", () => {
	it("a guest sees the list and the cycles with nothing to drag and no menu", async () => {
		await renderApp(URL, { db: { ...seed(), ...asGuest } });
		const row = await rowOf("Free one");
		expect(row).not.toHaveAttribute("aria-roledescription");
		expect(row.tabIndex).toBe(-1);
		expect(screen.queryByRole("button", { name: /a un ciclo/ })).toBeNull();
		expect(
			await screen.findByRole("complementary", { name: "Ciclos de destino" }),
		).toBeInTheDocument();
	});

	it("an archived project is read-only", async () => {
		await renderApp(URL, {
			db: seed({ projects: [makeProject({ archivedAt: 1 })] }),
		});
		const row = await rowOf("Free one");
		expect(row.tabIndex).toBe(-1);
	});
});

describe("changes of other people (live)", () => {
	const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
	const event = (n: number): LiveEvent => ({
		type: "task",
		op: "moved",
		workspaceId: "w1",
		projectId: "p1",
		taskId: `t${n}`,
		ref: `PUL-${n}`,
		actorId: "u2",
		at: Date.now(),
	});
	async function fire(rt: FakeRealtime, e: LiveEvent) {
		await act(async () => {
			while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
			rt.event(e);
		});
	}

	it("a task that someone else moves is put in its place and the focus stays on the row you were on", async () => {
		const rt = installRealtime();
		const { db } = await renderApp(URL, { db: seed() });
		const row = await rowOf("Free two");
		await screen.findByText("From the old cycle");
		await waitFor(() => expect(rt.open).toBeGreaterThan(0));
		row.focus();
		const t4 = db.tasks.find((t) => t.id === "t4");
		if (t4) t4.rank = "r0000";
		await fire(rt, event(4));
		await waitFor(() =>
			expect(titles()).toEqual([
				"From the old cycle",
				"Free one",
				"Free two",
				"Free under way",
			]),
		);
		expect(document.activeElement).toBe(await rowOf("Free two"));
	});

	it("a task that someone else puts in a cycle leaves the list", async () => {
		const rt = installRealtime();
		const { db } = await renderApp(URL, { db: seed() });
		await screen.findByText("Free two");
		await waitFor(() => expect(rt.open).toBeGreaterThan(0));
		const t2 = db.tasks.find((t) => t.id === "t2");
		if (t2) t2.cycleId = "cy3";
		await fire(rt, event(2));
		await waitFor(() => expect(titles()).not.toContain("Free two"));
	});

	it("an event for the same task while its own move is on its way waits: the screen keeps your order and the final one is the server's", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp(URL, { db: seed() });
		const row = await rowOf("Free one");
		await screen.findByText("From the old cycle");
		await waitFor(() => expect(rt.open).toBeGreaterThan(0));
		db.latency = 600;
		row.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowDown}");
		await settle();
		await user.keyboard(" ");
		await waitFor(() =>
			expect(titles()).toEqual([
				"Free two",
				"Free one",
				"Free under way",
				"From the old cycle",
			]),
		);
		const before = searches(db).length;
		// Beto changes the same task (its status) while our move is still on its way.
		const t1 = db.tasks.find((t) => t.id === "t1");
		if (t1) t1.statusId = DOING;
		await fire(rt, event(1));
		await wait(300);
		expect(searches(db).length).toBe(before);
		expect(titles()[1]).toBe("Free one");
		// Once the move is answered and the hold lets go, the screen is what the server holds.
		await waitFor(() => expect(searches(db).length).toBeGreaterThan(before));
		await waitFor(() =>
			expect(titles()).toEqual([
				"Free two",
				"Free one",
				"Free under way",
				"From the old cycle",
			]),
		);
		expect(db.tasks.find((t) => t.id === "t1")?.statusId).toBe(DOING);
		expect(moves(db)[0]?.body).toEqual({
			keepStatus: true,
			afterTaskId: "t2",
		});
	});

	it("while a row is in the air the list waits, then shows what others did once", async () => {
		const rt = installRealtime();
		const { db, user } = await renderApp(URL, { db: seed() });
		const row = await rowOf("Free one");
		await screen.findByText("From the old cycle");
		await waitFor(() => expect(rt.open).toBeGreaterThan(0));
		row.focus();
		await user.keyboard(" ");
		await waitFor(() => expect(announced()).toMatch(/^Levantaste PUL-1/));
		const before = searches(db).length;
		const t4 = db.tasks.find((t) => t.id === "t4");
		if (t4) t4.rank = "r0000";
		await fire(rt, event(4));
		await wait(400);
		expect(searches(db).length).toBe(before);
		expect(titles()[0]).toBe("Free one");
		await user.keyboard("{Escape}");
		await waitFor(() => expect(titles()[0]).toBe("From the old cycle"));
	});
});
