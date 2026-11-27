import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { todayISO } from "../../api/today";
import { makeProject, makeTask, makeTheme } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { asGuest } from "../cycles/cycleTestKit";

const BASE = "/w/acme/p/PUL/calendar";
/** March 2026 starting on Monday: from Monday 23 February to Sunday 5 April. */
const MARCH = `${BASE}?month=2026-03`;

type Call = { method: string; path: string; body: unknown };
const searches = (db: { calls: Call[] }) =>
	db.calls
		.filter((c) => c.method === "POST" && c.path.endsWith("/tasks/search"))
		.map((c) => c.body as Record<string, unknown>);
/** The calendar's own searches (the epics of the filter bar are another one). */
const windowSearches = (db: { calls: Call[] }) =>
	searches(db).filter((b) => b.dueAfter !== undefined);
const patches = (db: { calls: Call[] }, id: string) =>
	db.calls.filter((c) => c.method === "PATCH" && c.path === `/tasks/${id}`);
const cell = (day: string) =>
	document.querySelector<HTMLElement>(`td[data-day="${day}"]`);
const cellOf = async (day: string) => {
	await waitFor(() => expect(cell(day)).not.toBeNull());
	return cell(day) as HTMLElement;
};
/** The ids of the cards a day's cell draws, in order. */
const cardsIn = (day: string) =>
	[...(cell(day)?.querySelectorAll("[data-card]") ?? [])].map((c) =>
		c.getAttribute("data-card"),
	);

const due = (
	n: number,
	dueDate: string | null,
	over: Partial<TaskSummaryDTO> = {},
) => makeTask({ number: n, title: `Tarea ${n}`, dueDate, ...over });

const seed = () => ({
	tasks: [
		due(1, "2026-03-10", { startDate: "2026-03-08", priority: "high" }),
		due(2, "2026-03-10", { priority: "low" }),
		// The grid's first and last days belong to the months around it.
		due(3, "2026-02-23"),
		due(4, "2026-04-05"),
		// Outside the six weeks.
		due(5, "2026-02-22"),
		due(6, "2026-04-06"),
		due(7, null),
		due(8, null, { priority: "high" }),
	],
});

/** jsdom has no media queries: this one says the screen is narrower than 640 px. */
function narrowScreen() {
	vi.spyOn(window, "matchMedia").mockImplementation(
		(query: string) =>
			({
				matches: query.includes("max-width: 639px"),
				media: query,
				addEventListener() {},
				removeEventListener() {},
				addListener() {},
				removeListener() {},
				onchange: null,
				dispatchEvent: () => false,
			}) as MediaQueryList,
	);
}

/** jsdom has no layout: each day of the grid is a 100 px square, seven to a row. */
function stubGrid() {
	const rect = (left: number, top: number, width: number, height: number) =>
		({
			left,
			top,
			width,
			height,
			right: left + width,
			bottom: top + height,
			x: left,
			y: top,
			toJSON: () => ({}),
		}) as DOMRect;
	vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
		function (this: Element) {
			const day = this.closest("td[data-day]");
			if (!day) return rect(0, 0, 0, 0);
			const i = [...document.querySelectorAll("td[data-day]")].indexOf(day);
			const left = (i % 7) * 100;
			const top = Math.floor(i / 7) * 100;
			return this === day
				? rect(left, top, 100, 100)
				: rect(left + 5, top + 20, 90, 20);
		},
	);
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("the Calendario tab", () => {
	it("comes after Cronograma and keeps the filters of the address", async () => {
		await renderApp("/w/acme/p/PUL/board?f=priority:high");
		const tab = await screen.findByRole("link", { name: "Calendario" });
		expect(tab).toHaveAttribute(
			"href",
			"/w/acme/p/PUL/calendar?f=priority%3Ahigh",
		);
		const nav = screen.getByRole("navigation", {
			name: "Secciones del proyecto",
		});
		const names = within(nav)
			.getAllByRole("link")
			.map((l) => l.textContent);
		expect(names.indexOf("Calendario")).toBe(names.indexOf("Cronograma") + 1);
	});
});

describe("the month", () => {
	it("asks for the tasks due between the grid's first and last day, in the project's order", async () => {
		const { db } = await renderApp(MARCH, { db: seed() });
		await cellOf("2026-03-10");
		await waitFor(() => expect(windowSearches(db)).not.toHaveLength(0));
		const body = windowSearches(db)[0] as Record<string, unknown>;
		expect(body.dueAfter).toBe("2026-02-23");
		expect(body.dueBefore).toBe("2026-04-05");
		expect(body.projectId).toBe("p1");
		expect(body.sort).toEqual({ field: "rank", dir: "asc" });
	});

	it("draws six weeks and puts each task on its due date, the first and last days included", async () => {
		await renderApp(MARCH, { db: seed() });
		expect(
			await screen.findByRole("heading", { name: /marzo de 2026/i }),
		).toBeInTheDocument();
		await waitFor(() => expect(cardsIn("2026-03-10")).toEqual(["t1", "t2"]));
		expect(document.querySelectorAll("td[data-day]")).toHaveLength(42);
		expect(cardsIn("2026-02-23")).toEqual(["t3"]);
		expect(cardsIn("2026-04-05")).toEqual(["t4"]);
		expect(document.querySelector('[data-card="t5"]')).toBeNull();
		expect(document.querySelector('[data-card="t6"]')).toBeNull();
		const table = screen.getByRole("table", { name: /marzo de 2026/i });
		const heads = within(table)
			.getAllByRole("columnheader")
			.map((h) => h.textContent);
		expect(heads[0]).toMatch(/^lun/i);
		expect(heads).toHaveLength(7);
		expect(cell("2026-02-23")).toHaveAttribute("data-outside", "true");
		expect(cell("2026-03-01")).not.toHaveAttribute("data-outside");
	});

	it("starts the week on the workspace's day", async () => {
		const { db } = await renderApp(MARCH, {
			db: { ...seed(), theme: makeTheme({ weekStartsOn: 0 }) },
		});
		await waitFor(() =>
			expect(windowSearches(db).at(-1)?.dueAfter).toBe("2026-03-01"),
		);
		expect(windowSearches(db).at(-1)?.dueBefore).toBe("2026-04-11");
		const table = await screen.findByRole("table", { name: /marzo de 2026/i });
		await waitFor(() =>
			expect(
				within(table).getAllByRole("columnheader")[0]?.textContent,
			).toMatch(/^dom/i),
		);
		await waitFor(() => expect(cell("2026-03-01")).not.toBeNull());
		expect(cell("2026-02-23")).toBeNull();
	});

	it("without a month, or with one that is not real, shows today's and marks today", async () => {
		const today = todayISO();
		const { db } = await renderApp(`${BASE}?month=2026-13`, { db: seed() });
		const day = await cellOf(today);
		expect(day).toHaveAttribute("aria-current", "date");
		await waitFor(() => expect(windowSearches(db)).not.toHaveLength(0));
		const body = windowSearches(db)[0] as Record<string, unknown>;
		expect(String(body.dueAfter) <= today).toBe(true);
		expect(String(body.dueBefore) >= today).toBe(true);
	});

	it("Anterior, Siguiente and Hoy change the month and the address", async () => {
		const { db, user, path } = await renderApp(MARCH, { db: seed() });
		await cellOf("2026-03-10");
		await user.click(screen.getByRole("button", { name: "Mes siguiente" }));
		await waitFor(() => expect(path()).toBe(`${BASE}?month=2026-04`));
		expect(
			await screen.findByRole("heading", { name: /abril de 2026/i }),
		).toBeInTheDocument();
		await waitFor(() =>
			expect(windowSearches(db).at(-1)?.dueAfter).toBe("2026-03-30"),
		);
		await user.click(screen.getByRole("button", { name: "Mes anterior" }));
		await user.click(screen.getByRole("button", { name: "Mes anterior" }));
		await waitFor(() => expect(path()).toBe(`${BASE}?month=2026-02`));
		await user.click(screen.getByRole("button", { name: "Hoy" }));
		await waitFor(() =>
			expect(path()).toBe(`${BASE}?month=${todayISO().slice(0, 7)}`),
		);
		await cellOf(todayISO());
	});

	it("follows the filters of the address", async () => {
		const { db } = await renderApp(`${MARCH}&f=priority:high`, {
			db: seed(),
		});
		await waitFor(() => expect(cardsIn("2026-03-10")).toEqual(["t1"]));
		expect(windowSearches(db)[0]?.filter).toEqual({
			conditions: [{ field: "priority", op: "is", values: ["high"] }],
		});
	});

	it("passes the accessibility checks", async () => {
		await renderApp(MARCH, { db: seed() });
		await waitFor(() => expect(cardsIn("2026-03-10")).toEqual(["t1", "t2"]));
		await expectNoA11yViolations();
	});
});

describe("a full day", () => {
	const five = () => ({
		tasks: [1, 2, 3, 4, 5].map((n) => due(n, "2026-03-12", { rank: `r${n}` })),
	});

	it("shows three cards and «+2 más», which opens the five", async () => {
		const { user } = await renderApp(MARCH, { db: five() });
		await waitFor(() =>
			expect(cardsIn("2026-03-12")).toEqual(["t1", "t2", "t3"]),
		);
		const more = within(cell("2026-03-12") as HTMLElement).getByRole("button", {
			name: /\+2 más/,
		});
		await user.click(more);
		const list = await screen.findByRole("region", { name: /12 de marzo/ });
		expect(
			within(list)
				.getAllByRole("link")
				.map((l) => l.textContent),
		).toEqual(["Tarea 1", "Tarea 2", "Tarea 3", "Tarea 4", "Tarea 5"]);
		expect(list).toContainElement(document.activeElement as HTMLElement);
		await user.click(
			within(list).getByRole("button", { name: "Cerrar la lista del día" }),
		);
		expect(screen.queryByRole("region", { name: /12 de marzo/ })).toBeNull();
		expect(more).toHaveFocus();
	});
});

describe("the chosen day and the month", () => {
	it("a month reached by the address (Back, Forward, a link) closes the list of a day of another month", async () => {
		const { user, go } = await renderApp(MARCH, {
			db: {
				tasks: [1, 2, 3, 4, 5].map((n) =>
					due(n, "2026-03-12", { rank: `r${n}` }),
				),
			},
		});
		await waitFor(() =>
			expect(cardsIn("2026-03-12")).toEqual(["t1", "t2", "t3"]),
		);
		await user.click(screen.getByRole("button", { name: /\+2 más/ }));
		expect(
			await screen.findByRole("region", { name: /12 de marzo/ }),
		).toBeInTheDocument();
		go(`${BASE}?month=2026-04`);
		expect(
			await screen.findByRole("heading", { name: /abril de 2026/i }),
		).toBeInTheDocument();
		expect(screen.queryByRole("region", { name: /marzo/ })).toBeNull();
	});

	it("leaving a month and coming back neither reopens its day's list nor moves the focus", async () => {
		const { user, go } = await renderApp(MARCH, {
			db: {
				tasks: [1, 2, 3, 4, 5].map((n) =>
					due(n, "2026-03-12", { rank: `r${n}` }),
				),
			},
		});
		await waitFor(() =>
			expect(cardsIn("2026-03-12")).toEqual(["t1", "t2", "t3"]),
		);
		await user.click(screen.getByRole("button", { name: /\+2 más/ }));
		await screen.findByRole("region", { name: /12 de marzo/ });
		await user.click(screen.getByRole("button", { name: "Mes siguiente" }));
		await screen.findByRole("heading", { name: /abril de 2026/i });
		const previous = screen.getByRole("button", { name: "Mes anterior" });
		await user.click(previous);
		await screen.findByRole("heading", { name: /marzo de 2026/i });
		await waitFor(() =>
			expect(cardsIn("2026-03-12")).toEqual(["t1", "t2", "t3"]),
		);
		expect(screen.queryByRole("region", { name: /12 de marzo/ })).toBeNull();
		expect(previous).toHaveFocus();
		// The browser's Back and Forward too.
		go(`${BASE}?month=2026-04`);
		await screen.findByRole("heading", { name: /abril de 2026/i });
		go(MARCH);
		await screen.findByRole("heading", { name: /marzo de 2026/i });
		expect(screen.queryByRole("region", { name: /12 de marzo/ })).toBeNull();
	});

	it("on a narrow screen, going back to a month chooses its own day again", async () => {
		narrowScreen();
		const { user, go } = await renderApp(MARCH, { db: seed() });
		await user.click(
			await screen.findByRole("button", { name: "10 de marzo: 2 tareas" }),
		);
		go(`${BASE}?month=2026-04`);
		// April: today is not in it, so its first day is the chosen one.
		expect(
			await screen.findByRole("region", { name: /1 de abril/ }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: /^1 de abril:/ }),
		).toHaveAttribute("aria-pressed", "true");
	});
});

describe("skipping the grid", () => {
	it("a link before the grid takes the focus past it, to the list of the day and the tasks without a due date", async () => {
		const { user } = await renderApp(MARCH, { db: seed() });
		const noDue = await screen.findByRole("link", {
			name: "2 sin fecha límite",
		});
		await user.click(
			screen.getByRole("link", { name: "Saltar el calendario" }),
		);
		const after = document.activeElement as HTMLElement;
		expect(after.closest("table")).toBeNull();
		expect(after).toContainElement(noDue);
		await user.tab();
		expect(noDue).toHaveFocus();
	});
});

describe("on a narrow screen", () => {
	it("each day says how many tasks it has, and the chosen day's list shows below", async () => {
		narrowScreen();
		const { user } = await renderApp(MARCH, { db: seed() });
		const day = await screen.findByRole("button", {
			name: "10 de marzo: 2 tareas",
		});
		expect(document.querySelector("td [data-card]")).toBeNull();
		await user.click(day);
		expect(day).toHaveAttribute("aria-pressed", "true");
		const list = await screen.findByRole("region", { name: /10 de marzo/ });
		expect(
			within(list)
				.getAllByRole("link")
				.map((l) => l.textContent),
		).toEqual(["Tarea 1", "Tarea 2"]);
		await user.click(
			screen.getByRole("button", { name: "23 de febrero: 1 tarea" }),
		);
		expect(
			await screen.findByRole("region", { name: /23 de febrero/ }),
		).toBeInTheDocument();
	});
});

describe("opening a task", () => {
	it("a click on a card opens it in the side panel", async () => {
		const { user, path } = await renderApp(MARCH, { db: seed() });
		await waitFor(() => expect(cardsIn("2026-03-10")).toEqual(["t1", "t2"]));
		await user.click(
			within(cell("2026-03-10") as HTMLElement).getByRole("link", {
				name: "Tarea 1",
			}),
		);
		await waitFor(() => expect(path()).toMatch(/peek=PUL-1/));
		expect(path()).toMatch(/month=2026-03/);
	});
});

describe("moving a due date", () => {
	const changeDue = async (
		user: Awaited<ReturnType<typeof renderApp>>["user"],
		ref: string,
		to: string,
	) => {
		await user.click(
			await screen.findByRole("button", { name: `Acciones de ${ref}` }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Cambiar fecha límite…" }),
		);
		const dialog = await screen.findByRole("dialog");
		const input = within(dialog).getByLabelText("Fecha límite");
		await user.clear(input);
		await user.type(input, to);
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
	};

	it("«Cambiar fecha límite…» sends one PATCH, the start moving with it, and the card is on the new day before the answer", async () => {
		const { db, user } = await renderApp(MARCH, {
			db: { ...seed(), latency: 400 },
		});
		await waitFor(() => expect(cardsIn("2026-03-10")).toEqual(["t1", "t2"]));
		await changeDue(user, "PUL-1", "2026-03-05");
		await waitFor(() => expect(cardsIn("2026-03-05")).toEqual(["t1"]));
		expect(cardsIn("2026-03-10")).toEqual(["t2"]);
		// Not saved yet: the server still has the old date.
		expect(db.tasks.find((t) => t.id === "t1")?.dueDate).toBe("2026-03-10");
		await waitFor(() =>
			expect(db.tasks.find((t) => t.id === "t1")?.dueDate).toBe("2026-03-05"),
		);
		expect(patches(db, "t1")).toHaveLength(1);
		expect(patches(db, "t1")[0]?.body).toEqual({
			dueDate: "2026-03-05",
			startDate: "2026-03-03",
		});
		expect(db.tasks.find((t) => t.id === "t1")?.startDate).toBe("2026-03-03");
		expect(cardsIn("2026-03-05")).toEqual(["t1"]);
		// The focus stays on the card, now in its new day.
		await waitFor(() =>
			expect(
				within(cell("2026-03-05") as HTMLElement).getByRole("button", {
					name: "Acciones de PUL-1",
				}),
			).toHaveFocus(),
		);
		expect(document.getElementById("pulso-live")?.textContent).toMatch(/PUL-1/);
	});

	it("cancelling sends nothing, gives the focus back to the menu, and the next opening starts from the task's date", async () => {
		const { db, user } = await renderApp(MARCH, { db: seed() });
		await waitFor(() => expect(cardsIn("2026-03-10")).toEqual(["t1", "t2"]));
		const trigger = screen.getByRole("button", { name: "Acciones de PUL-1" });
		await user.click(trigger);
		await user.click(
			await screen.findByRole("menuitem", { name: "Cambiar fecha límite…" }),
		);
		let dialog = await screen.findByRole("dialog", {
			name: "Fecha límite de PUL-1",
		});
		const input = within(dialog).getByLabelText("Fecha límite");
		expect(input).toHaveValue("2026-03-10");
		await user.clear(input);
		await user.type(input, "2026-03-01");
		// The start (8 March) would move too: the dialog says so before saving.
		expect(within(dialog).getByText(/27 de febrero/)).toBeInTheDocument();
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() => expect(trigger).toHaveFocus());
		await user.click(trigger);
		await user.click(
			await screen.findByRole("menuitem", { name: "Cambiar fecha límite…" }),
		);
		dialog = await screen.findByRole("dialog", {
			name: "Fecha límite de PUL-1",
		});
		expect(within(dialog).getByLabelText("Fecha límite")).toHaveValue(
			"2026-03-10",
		);
		expect(patches(db, "t1")).toHaveLength(0);
	});

	it("on a narrow screen the focus follows the card to its new day's button", async () => {
		narrowScreen();
		const { db, user } = await renderApp(MARCH, { db: seed() });
		await user.click(
			await screen.findByRole("button", { name: "10 de marzo: 2 tareas" }),
		);
		await changeDue(user, "PUL-2", "2026-03-05");
		const day = await screen.findByRole("button", {
			name: "5 de marzo: 1 tarea",
		});
		await waitFor(() => expect(day).toHaveFocus());
		await waitFor(() => expect(patches(db, "t2")).toHaveLength(1));
	});

	it("a later due date does not touch the start", async () => {
		const { db, user } = await renderApp(MARCH, { db: seed() });
		await waitFor(() => expect(cardsIn("2026-03-10")).toEqual(["t1", "t2"]));
		await changeDue(user, "PUL-1", "2026-03-20");
		await waitFor(() => expect(patches(db, "t1")).toHaveLength(1));
		expect(patches(db, "t1")[0]?.body).toEqual({ dueDate: "2026-03-20" });
	});

	it("when the server refuses, the card goes back to its day and a toast says why", async () => {
		const { db, user } = await renderApp(MARCH, {
			db: {
				...seed(),
				failures: {
					"PATCH /tasks/t1": {
						status: 500,
						code: "internal",
						message: "El servidor no pudo guardar",
					},
				},
			},
		});
		await waitFor(() => expect(cardsIn("2026-03-10")).toEqual(["t1", "t2"]));
		await changeDue(user, "PUL-1", "2026-03-05");
		expect(
			await screen.findByText("El servidor no pudo guardar"),
		).toBeVisible();
		await waitFor(() => expect(cardsIn("2026-03-10")).toEqual(["t1", "t2"]));
		expect(cardsIn("2026-03-05")).toEqual([]);
		expect(patches(db, "t1")).toHaveLength(1);
	});

	it("dragging a card to another day moves its due date", async () => {
		stubGrid();
		const { db } = await renderApp(MARCH, { db: seed() });
		await waitFor(() => expect(cardsIn("2026-03-10")).toEqual(["t1", "t2"]));
		const card = cell("2026-03-10")?.querySelector(
			'[data-card="t2"]',
		) as HTMLElement;
		// 2026-03-10 is the second day of the third week; 2026-03-12 the fourth.
		fireEvent.mouseDown(card, { button: 0, clientX: 120, clientY: 230 });
		fireEvent.mouseMove(document, { clientX: 130, clientY: 235 });
		fireEvent.mouseMove(document, { clientX: 340, clientY: 250 });
		fireEvent.mouseMove(document, { clientX: 350, clientY: 250 });
		fireEvent.mouseUp(document, { clientX: 350, clientY: 250 });
		await waitFor(() => expect(cardsIn("2026-03-12")).toEqual(["t2"]));
		await waitFor(() => expect(patches(db, "t2")).toHaveLength(1));
		expect(patches(db, "t2")[0]?.body).toEqual({ dueDate: "2026-03-12" });
	});

	it("a guest sees the tasks but cannot move them", async () => {
		await renderApp(MARCH, { db: { ...seed(), ...asGuest } });
		await waitFor(() => expect(cardsIn("2026-03-10")).toEqual(["t1", "t2"]));
		expect(screen.queryByRole("button", { name: /Acciones de/ })).toBeNull();
		expect(document.querySelector("[aria-roledescription]")).toBeNull();
	});

	it("an archived project is read-only too", async () => {
		await renderApp(MARCH, {
			db: { ...seed(), projects: [makeProject({ archivedAt: 1 })] },
		});
		await waitFor(() => expect(cardsIn("2026-03-10")).toEqual(["t1", "t2"]));
		expect(screen.queryByRole("button", { name: /Acciones de/ })).toBeNull();
	});
});

describe("the tasks without a due date", () => {
	it("a link counts them with the filters of the address and opens the list with due is none", async () => {
		const { db } = await renderApp(`${MARCH}&f=priority:high`, {
			db: seed(),
		});
		const link = await screen.findByRole("link", {
			name: "1 sin fecha límite",
		});
		expect(link).toHaveAttribute(
			"href",
			"/w/acme/p/PUL/list?f=priority%3Ahigh%3Bdue%3Anone",
		);
		const count = searches(db).find((b) => b.limit === 1);
		expect(count?.filter).toEqual({
			conditions: [
				{ field: "priority", op: "is", values: ["high"] },
				{ field: "due", op: "is", values: ["none"] },
			],
		});
		expect(count).not.toHaveProperty("dueAfter");
	});

	it("says it in the plural", async () => {
		await renderApp(MARCH, { db: seed() });
		expect(
			await screen.findByRole("link", { name: "2 sin fecha límite" }),
		).toBeInTheDocument();
	});

	it("is not there when every task has a due date", async () => {
		await renderApp(MARCH, {
			db: { tasks: [due(1, "2026-03-10")] },
		});
		await waitFor(() => expect(cardsIn("2026-03-10")).toEqual(["t1"]));
		expect(screen.queryByRole("link", { name: /sin fecha límite/ })).toBeNull();
	});
});
