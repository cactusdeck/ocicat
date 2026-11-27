import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	fireIntersection,
	rootMarginOf,
	rootOf,
} from "../../test/intersection";
import {
	makeLabel,
	makeMember,
	makeProject,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { server } from "../../testing/server";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const asGuest = {
	session: "u2",
	guestGrants: ["p1"],
	members: { w1: [makeMember(ana, "admin"), makeMember(beto, "guest")] },
};

const TODO = "p1-s1";
const DOING = "p1-s2";
const DONE = "p1-s4";
const inStatus = (
	n: number,
	statusId: string,
	over: Partial<TaskSummaryDTO> = {},
) => makeTask({ number: n, statusId, ...over });

type Call = { path: string; body: unknown };
const moves = (db: { calls: Call[] }) =>
	db.calls.filter((c) => /\/tasks\/[^/]+\/move$/.test(c.path));
const searches = (db: { calls: Call[] }) =>
	db.calls
		.filter((c) => c.path.endsWith("/tasks/search"))
		.map(
			(c) =>
				c.body as {
					within?: { key: string };
					cursor?: string;
				},
		);

const column = async (name: string) =>
	(
		await screen.findByRole("heading", {
			level: 2,
			name: new RegExp(`^${name}`),
		})
	).closest("section") as HTMLElement;
const headings = async () =>
	(await screen.findAllByRole("heading", { level: 2 })).map(
		(h) => h.textContent,
	);
const open = async (
	user: Awaited<ReturnType<typeof renderApp>>["user"],
	ref: string,
) => user.click(await screen.findByRole("button", { name: `Mover ${ref}` }));
const choose = async (
	user: Awaited<ReturnType<typeof renderApp>>["user"],
	item: string,
) => user.click(await screen.findByRole("menuitem", { name: item }));

beforeEach(() => localStorage.clear());

describe("board columns and cards", () => {
	it("shows one column per status in order, with the counts from the server", async () => {
		await renderApp("/w/acme/p/PUL/board", {
			db: {
				tasks: [
					inStatus(1, TODO),
					inStatus(2, TODO),
					inStatus(3, DOING),
					inStatus(4, DONE),
				],
			},
		});
		expect(await headings()).toEqual([
			"Por hacer 2",
			"En curso 1",
			"En revisión 0",
			"Hecho 1",
			"Cancelado 0",
		]);
		const todo = await column("Por hacer");
		expect(await within(todo).findAllByRole("listitem")).toHaveLength(2);
		await expectNoA11yViolations();
	});

	it("has the tabs Tablero, Lista, Backlog, Cronograma, Calendario and Ajustes, in that order", async () => {
		await renderApp("/w/acme/p/PUL/board");
		const tabs = await screen.findByRole("navigation", {
			name: "Secciones del proyecto",
		});
		const links = within(tabs).getAllByRole("link");
		expect(links.map((l) => l.textContent)).toEqual([
			"Tablero",
			"Lista",
			"Backlog",
			"Cronograma",
			"Calendario",
			"Ajustes",
		]);
		expect(links[0]).toHaveAttribute("aria-current", "page");
	});

	it("shows ref, priority, title link, labels, due date, sub-tasks and assignees on a card", async () => {
		await renderApp("/w/acme/p/PUL/board", {
			db: {
				labels: [makeLabel({ id: "l1", name: "Bug" })],
				tasks: [
					inStatus(7, DOING, {
						title: "Arreglar el login",
						priority: "high",
						labelIds: ["l1"],
						subtasks: { total: 5, done: 2 },
						dueDate: "2020-01-15",
						assigneeIds: ["u1", "u2"],
						primaryAssigneeId: "u2",
					}),
				],
			},
		});
		const card = (await screen.findByText("Arreglar el login")).closest(
			"li",
		) as HTMLElement;
		expect(within(card).getByText("PUL-7")).toBeInTheDocument();
		expect(within(card).getByRole("img", { name: "Prioridad: Alta" }));
		expect(
			within(card).getByRole("link", { name: "Arreglar el login" }),
		).toHaveAttribute("href", "/w/acme/t/PUL-7");
		expect(within(card).getByText("Bug")).toBeInTheDocument();
		expect(within(card).getByText("2/5")).toBeInTheDocument();
		expect(
			within(card).getByText("Vencida", { exact: false }),
		).toBeInTheDocument();
		// The main assignee comes first.
		expect(
			within(card).getAllByRole("img", { name: /Beto|Ana/ })[0],
		).toHaveAccessibleName("Beto Ruiz");
	});

	it("keeps columns with no matches visible and dimmed under a filter", async () => {
		await renderApp("/w/acme/p/PUL/board?f=priority:high", {
			db: {
				tasks: [inStatus(1, TODO, { priority: "high" }), inStatus(2, DOING)],
			},
		});
		await waitFor(async () =>
			expect(await headings()).toEqual([
				"Por hacer 1",
				"En curso 0",
				"En revisión 0",
				"Hecho 0",
				"Cancelado 0",
			]),
		);
		expect((await column("En curso")).dataset.empty).toBe("true");
	});

	it("starts with Cancelado folded and asks for its tasks only when opened", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: {
				tasks: [
					inStatus(1, TODO),
					inStatus(5, "p1-s5", { title: "Descartada" }),
				],
			},
		});
		const canceled = await column("Cancelado");
		await within(await column("Por hacer")).findByText("Tarea 1");
		const toggle = within(canceled).getByRole("button", { name: /Cancelado/ });
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByText("Descartada")).not.toBeInTheDocument();
		expect(searches(db).some((b) => b.within?.key === "p1-s5")).toBe(false);
		await user.click(toggle);
		expect(await screen.findByText("Descartada")).toBeInTheDocument();
	});

	it("does not ask for the tasks of a column whose count is zero", async () => {
		const { db } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: [inStatus(1, TODO)] },
		});
		await within(await column("Por hacer")).findByText("Tarea 1");
		expect(
			await within(await column("En curso")).findByText("Sin tareas aquí"),
		).toBeInTheDocument();
		await new Promise((r) => setTimeout(r, 200));
		const keys = searches(db).map((b) => b.within?.key);
		expect(keys).toContain(TODO);
		expect(keys).not.toContain(DOING);
		expect(keys).not.toContain(DONE);
	});

	it("loads the next 50 when the end of a column comes into view", async () => {
		const tasks = Array.from({ length: 60 }, (_, i) => inStatus(i + 1, TODO));
		const { db } = await renderApp("/w/acme/p/PUL/board", { db: { tasks } });
		const todo = await column("Por hacer");
		await within(todo).findByText("Tarea 50");
		expect(within(todo).queryByText("Tarea 51")).not.toBeInTheDocument();
		fireIntersection(within(todo).getByRole("button", { name: "Cargar más" }));
		expect(await within(todo).findByText("Tarea 60")).toBeInTheDocument();
		expect(
			searches(db).filter((b) => b.within?.key === TODO)[1]?.cursor,
		).toEqual(expect.any(String));
	});
});

describe("asking for the next page", () => {
	it("asks while the end is still well below the screen, so the button is not pushed away in view", async () => {
		const tasks = Array.from({ length: 60 }, (_, i) => inStatus(i + 1, TODO));
		await renderApp("/w/acme/p/PUL/board", { db: { tasks } });
		const todo = await column("Por hacer");
		await within(todo).findByText("Tarea 50");
		const more = within(todo).getByRole("button", { name: "Cargar más" });
		// The margin only counts when the column's own scroll box is the root: against the
		// window, the column clips the button and the margin does nothing.
		const root = rootOf(more);
		expect(root).toBeInstanceOf(HTMLElement);
		expect((root as HTMLElement).contains(more)).toBe(true);
		expect(todo.contains(root as HTMLElement)).toBe(true);
		const margin = rootMarginOf(more);
		// A flick of the wheel covers a few hundred pixels while the page is on its way.
		expect(Number.parseInt(margin ?? "0", 10)).toBeGreaterThanOrEqual(800);
	});
});

describe("moving from the menu", () => {
	const two = () => [inStatus(1, TODO), inStatus(2, TODO), inStatus(3, DOING)];

	it("puts the card in its new column before the server answers, then asks with the position", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: two() },
		});
		const todo = await column("Por hacer");
		await within(todo).findByText("Tarea 2");
		db.latency = 300;
		await open(user, "PUL-2");
		await choose(user, "En curso · Al principio");
		const doing = await column("En curso");
		const cards = await within(doing).findAllByRole("listitem");
		expect(cards.map((c) => within(c).getByRole("link").textContent)).toEqual([
			"Tarea 2",
			"Tarea 3",
		]);
		expect(within(todo).queryByText("Tarea 2")).not.toBeInTheDocument();
		expect(await headings()).toContain("En curso 2");
		expect(db.tasks.find((t) => t.id === "t2")?.statusId).toBe(TODO);
		await waitFor(() =>
			expect(db.tasks.find((t) => t.id === "t2")?.statusId).toBe(DOING),
		);
		expect(moves(db)[0]?.body).toEqual({ statusId: DOING, afterTaskId: null });
		await waitFor(async () =>
			expect(await headings()).toContain("Por hacer 1"),
		);
	});

	it("can be done with the keyboard alone", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: two() },
		});
		const button = await screen.findByRole("button", { name: "Mover PUL-1" });
		button.focus();
		await user.keyboard("{Enter}");
		await screen.findByRole("menu");
		await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({
				statusId: DOING,
				afterTaskId: null,
			}),
		);
		expect(await within(await column("En curso")).findByText("Tarea 1"));
	});

	it("keeps the focus on the card's Mover button after it changes column", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: two() },
		});
		await within(await column("Por hacer")).findByText("Tarea 1");
		await open(user, "PUL-1");
		await choose(user, "En curso · Al principio");
		const doing = await column("En curso");
		await waitFor(() =>
			expect(
				within(doing).getByRole("button", { name: "Mover PUL-1" }),
			).toHaveFocus(),
		);
	});

	it("goes to the end of the column with atEnd, even in the same column", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: two() },
		});
		await within(await column("Por hacer")).findByText("Tarea 1");
		await open(user, "PUL-1");
		await choose(user, "Por hacer · Al final");
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({ statusId: TODO, atEnd: true }),
		);
		const todo = await column("Por hacer");
		await waitFor(() =>
			expect(
				within(todo)
					.getAllByRole("listitem")
					.map((c) => within(c).getByRole("link").textContent),
			).toEqual(["Tarea 2", "Tarea 1"]),
		);
	});

	it("with a filter on, 'Al final' still sends atEnd instead of a visible neighbour", async () => {
		const { db, user } = await renderApp(
			"/w/acme/p/PUL/board?f=priority:high",
			{
				db: {
					tasks: [
						inStatus(1, TODO, { priority: "high" }),
						inStatus(2, DOING, { priority: "high" }),
						inStatus(3, DOING, { priority: "low" }),
					],
				},
			},
		);
		await within(await column("Por hacer")).findByText("Tarea 1");
		await open(user, "PUL-1");
		await choose(user, "En curso · Al final");
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({ statusId: DOING, atEnd: true }),
		);
		expect(
			within(await column("En curso"))
				.getAllByRole("listitem")
				.map((c) => within(c).getByRole("link").textContent),
		).toEqual(["Tarea 2", "Tarea 1"]);
	});

	it("with another order only the status travels and the card lands where the order puts it", async () => {
		const { db, user } = await renderApp(
			"/w/acme/p/PUL/board?sort=priority.asc",
			{
				db: {
					tasks: [
						inStatus(1, TODO, { priority: "urgent" }),
						inStatus(2, DOING, { priority: "low" }),
						inStatus(3, DOING, { priority: "high" }),
					],
				},
			},
		);
		await within(await column("Por hacer")).findByText("Tarea 1");
		await open(user, "PUL-1");
		expect(
			screen.queryByRole("menuitem", { name: /Al final|Al principio/ }),
		).toBeNull();
		await choose(user, "En curso");
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({ statusId: DOING }),
		);
		const doing = await column("En curso");
		await waitFor(() =>
			expect(
				within(doing)
					.getAllByRole("listitem")
					.map((c) => within(c).getByRole("link").textContent),
			).toEqual(["Tarea 1", "Tarea 3", "Tarea 2"]),
		);
	});

	it.each([
		[409, "conflict", "Prueba de nuevo: otra persona movió tareas a la vez"],
		[404, "not_found", "No encontramos esa tarea"],
		[422, "validation", "La tarea de referencia no está en esa columna"],
	] as const)(
		"a %i brings the card back and says so",
		async (status, code, message) => {
			const { db, user } = await renderApp("/w/acme/p/PUL/board", {
				db: { tasks: two() },
			});
			await within(await column("Por hacer")).findByText("Tarea 2");
			db.failures["POST /tasks/t2/move"] = { status, code, message };
			db.latency = 100;
			await open(user, "PUL-2");
			await choose(user, "En curso · Al principio");
			expect(
				await screen.findByText(
					"No se pudo mover PUL-2; la devolvimos a su sitio",
				),
			).toBeInTheDocument();
			const todo = await column("Por hacer");
			expect(await within(todo).findByText("Tarea 2")).toBeInTheDocument();
			expect(
				within(await column("En curso")).queryByText("Tarea 2"),
			).toBeNull();
			await waitFor(async () =>
				expect(await headings()).toContain("Por hacer 2"),
			);
		},
	);

	it("a network failure brings the card back too", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: two() },
		});
		await within(await column("Por hacer")).findByText("Tarea 2");
		server.use(http.post("/api/v1/tasks/t2/move", () => HttpResponse.error()));
		await open(user, "PUL-2");
		await choose(user, "En curso · Al principio");
		expect(
			await screen.findByText(
				"No se pudo mover PUL-2; la devolvimos a su sitio",
			),
		).toBeInTheDocument();
		expect(
			await within(await column("Por hacer")).findByText("Tarea 2"),
		).toBeInTheDocument();
	});

	it("says when the filter hides the destination, and the card leaves the board", async () => {
		const { user } = await renderApp(
			"/w/acme/p/PUL/board?f=statusCategory:unstarted,started",
			{ db: { tasks: two() } },
		);
		await within(await column("Por hacer")).findByText("Tarea 1");
		await open(user, "PUL-1");
		await choose(user, "Hecho · Al principio");
		expect(
			await screen.findByText("PUL-1 se movió a Hecho, que este filtro oculta"),
		).toBeInTheDocument();
		expect(screen.queryByText("Tarea 1")).not.toBeInTheDocument();
		await waitFor(async () =>
			expect(await headings()).toContain("Por hacer 1"),
		);
		expect(await headings()).toContain("Hecho 0");
	});

	it("moves into a column that was never opened by changing only the counts", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: two() },
		});
		await within(await column("Por hacer")).findByText("Tarea 1");
		db.latency = 200;
		await open(user, "PUL-1");
		await choose(user, "Cancelado · Al principio");
		await waitFor(async () =>
			expect(await headings()).toContain("Cancelado 1"),
		);
		expect(screen.queryByText("Tarea 1")).not.toBeInTheDocument();
	});

	it("reloads each open column and the counts once after a move, never twice", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: two() },
		});
		await within(await column("Por hacer")).findByText("Tarea 1");
		// Let the first load finish before counting.
		await new Promise((r) => setTimeout(r, 300));
		// A request cancelled in the browser still reached the server: count at fetch.
		const real = globalThis.fetch;
		const sent: string[] = [];
		const spy = vi
			.spyOn(globalThis, "fetch")
			.mockImplementation(async (input, init) => {
				const url = String(input instanceof Request ? input.url : input);
				if (/\/tasks\/(search|counts)$/.test(url.split("?")[0] ?? ""))
					sent.push(
						`${url.split("/").pop()} ${JSON.stringify(
							(JSON.parse(String(init?.body ?? "{}")) as { within?: unknown })
								.within ?? "",
						)}`,
					);
				return real(input, init);
			});
		try {
			await open(user, "PUL-1");
			await choose(user, "En curso · Al principio");
			await waitFor(() => expect(moves(db)).toHaveLength(1));
			await new Promise((r) => setTimeout(r, 600));
		} finally {
			spy.mockRestore();
		}
		expect(sent.filter((s) => s.startsWith("counts"))).toHaveLength(1);
		expect(new Set(sent).size).toBe(sent.length);
	});

	it("offers no Mover to guests, nor in an archived project", async () => {
		const guest = await renderApp("/w/acme/p/PUL/board", {
			db: { ...asGuest, tasks: two() },
		});
		await screen.findByText("Tarea 1");
		expect(screen.queryByRole("button", { name: /^Mover/ })).toBeNull();
		guest.view.unmount();
		await renderApp("/w/acme/p/PUL/board", {
			db: { projects: [makeProject({ archivedAt: 1 })], tasks: two() },
		});
		await screen.findByText("Tarea 1");
		expect(screen.queryByRole("button", { name: /^Mover/ })).toBeNull();
	});
});

describe("moving from a list row", () => {
	it("moves the row to its new section from the menu", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: [inStatus(1, TODO), inStatus(2, TODO), inStatus(3, DOING)] },
		});
		const todo = await column("Por hacer");
		await within(todo).findByText("Tarea 2");
		db.latency = 300;
		await open(user, "PUL-2");
		await choose(user, "En curso · Al final");
		expect(
			await within(await column("En curso")).findByText("Tarea 2"),
		).toBeInTheDocument();
		expect(db.tasks.find((t) => t.id === "t2")?.statusId).toBe(TODO);
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({ statusId: DOING, atEnd: true }),
		);
	});
});

describe("the default layout", () => {
	it("opens the board for a project, or the layout used last", async () => {
		const first = await renderApp("/w/acme/p/PUL");
		await waitFor(() => expect(first.path()).toBe("/w/acme/p/PUL/board"));
		await waitFor(() =>
			expect(localStorage.getItem("pulso.layout.p1")).toBe("board"),
		);
		first.view.unmount();
		const second = await renderApp("/w/acme/p/PUL/list");
		await screen.findByRole("heading", { level: 1, name: "Pulso" });
		expect(second.path()).toBe("/w/acme/p/PUL/list");
		second.view.unmount();
		const third = await renderApp("/w/acme/p/PUL");
		await waitFor(() => expect(third.path()).toBe("/w/acme/p/PUL/list"));
	});

	it("keeps the filter in the address when it redirects", async () => {
		const { path } = await renderApp("/w/acme/p/PUL?f=priority:high");
		await waitFor(() =>
			expect(path()).toBe("/w/acme/p/PUL/board?f=priority:high"),
		);
	});
});

describe("focus, announcements and notices around a move", () => {
	const filtered = "/w/acme/p/PUL/board?f=statusCategory:unstarted,started";
	const three = () => [inStatus(1, TODO), inStatus(2, TODO), inStatus(3, TODO)];

	it("a status-only move under another order keeps the place in the manual order", async () => {
		const { db, user, go } = await renderApp(
			"/w/acme/p/PUL/board?sort=priority.asc",
			{ db: { tasks: [inStatus(1, DOING), inStatus(2, TODO)] } },
		);
		await within(await column("Por hacer")).findByText("Tarea 2");
		await open(user, "PUL-2");
		await choose(user, "En curso");
		await waitFor(() =>
			expect(db.tasks.find((t) => t.id === "t2")?.statusId).toBe(DOING),
		);
		await go("/w/acme/p/PUL/board");
		const doing = await column("En curso");
		await waitFor(() =>
			expect(
				within(doing)
					.getAllByRole("listitem")
					.map((c) => within(c).getByRole("link").textContent),
			).toEqual(["Tarea 1", "Tarea 2"]),
		);
	});

	it("when the filter hides the destination, focus goes to the next card, else the previous, else the column", async () => {
		const { user } = await renderApp(filtered, { db: { tasks: three() } });
		await within(await column("Por hacer")).findByText("Tarea 1");
		await open(user, "PUL-2");
		await choose(user, "Hecho · Al principio");
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Mover PUL-3" })).toHaveFocus(),
		);
		await open(user, "PUL-3");
		await choose(user, "Hecho · Al principio");
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Mover PUL-1" })).toHaveFocus(),
		);
		await open(user, "PUL-1");
		await choose(user, "Hecho · Al principio");
		await waitFor(() =>
			expect(
				screen.getByRole("heading", { level: 2, name: /^Por hacer/ }),
			).toHaveFocus(),
		);
	});

	it("after a failure the card gets its control back, unless focus went elsewhere", {
		timeout: 15000,
	}, async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		await within(await column("Por hacer")).findByText("Tarea 2");
		db.failures["POST /tasks/t2/move"] = {
			status: 409,
			code: "conflict",
			message: "x",
		};
		db.latency = 150;
		await open(user, "PUL-2");
		await choose(user, "En curso · Al principio");
		await screen.findByText("No se pudo mover PUL-2; la devolvimos a su sitio");
		await waitFor(() =>
			expect(
				within(
					document.getElementById(`column-${TODO}`) as HTMLElement,
				).getByRole("button", { name: "Mover PUL-2" }),
			).toHaveFocus(),
		);
		// Now the person goes to the search box while a move is on its way.
		db.latency = 300;
		await open(user, "PUL-2");
		await choose(user, "En curso · Al principio");
		const search = screen.getByRole("searchbox", {
			name: "Buscar en las tareas",
		});
		await user.click(search);
		await screen.findAllByText(
			"No se pudo mover PUL-2; la devolvimos a su sitio",
		);
		await waitFor(() =>
			expect(
				within(
					document.getElementById(`column-${TODO}`) as HTMLElement,
				).getByText("Tarea 2"),
			),
		);
		expect(search).toHaveFocus();
	});

	it("announces a finished move to screen readers, without a toast", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		await within(await column("Por hacer")).findByText("Tarea 1");
		await open(user, "PUL-1");
		await choose(user, "En curso · Al principio");
		await waitFor(() =>
			expect(document.getElementById("pulso-live")).toHaveTextContent(
				"PUL-1 se movió a En curso",
			),
		);
		expect(document.getElementById("pulso-live")).toHaveAttribute(
			"aria-live",
			"polite",
		);
		expect(
			screen.queryByText("PUL-1 se movió a En curso", { selector: "li *" }),
		).toBeNull();
	});

	it("says so when a second move of a task still on its way is ignored", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		await within(await column("Por hacer")).findByText("Tarea 1");
		db.latency = 400;
		await open(user, "PUL-1");
		await choose(user, "En curso · Al principio");
		await within(await column("En curso")).findByText("Tarea 1");
		await open(user, "PUL-1");
		await choose(user, "Hecho · Al principio");
		expect(
			await screen.findByText("PUL-1 todavía se está moviendo"),
		).toBeInTheDocument();
		await waitFor(() => expect(moves(db)).toHaveLength(1));
	});

	it("when the destination is hidden and the request fails, only the failure is shown", async () => {
		const { db, user } = await renderApp(filtered, { db: { tasks: three() } });
		await within(await column("Por hacer")).findByText("Tarea 1");
		db.failures["POST /tasks/t1/move"] = {
			status: 409,
			code: "conflict",
			message: "x",
		};
		db.latency = 100;
		await open(user, "PUL-1");
		await choose(user, "Hecho · Al principio");
		await screen.findByText("No se pudo mover PUL-1; la devolvimos a su sitio");
		expect(
			screen.queryByText("PUL-1 se movió a Hecho, que este filtro oculta"),
		).toBeNull();
	});

	it("leaves nothing behind when the board goes away while a move is on its way", async () => {
		const { db, user, view } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		await within(await column("Por hacer")).findByText("Tarea 1");
		db.latency = 100;
		await open(user, "PUL-1");
		await choose(user, "En curso · Al principio");
		view.unmount();
		await new Promise((r) => setTimeout(r, 300));
	});
});
