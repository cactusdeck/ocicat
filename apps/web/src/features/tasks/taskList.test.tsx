import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fireIntersection } from "../../test/intersection";
import { makeLabel, makeTask } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

type Call = { path: string; body: unknown };
type SearchBody = {
	sort: { field: string; dir: string };
	within?: { field: string; key: string | null };
	limit: number;
};
const searches = (db: { calls: Call[] }) =>
	db.calls
		.filter((c) => c.path.endsWith("/tasks/search"))
		.map((c) => c.body as SearchBody);
const countsCalls = (db: { calls: Call[] }) =>
	db.calls
		.filter((c) => c.path.endsWith("/tasks/counts"))
		.map((c) => c.body as { groupBy: string });
const query = (path: string) => new URLSearchParams(path.split("?")[1] ?? "");

const task = (n: number, over: Partial<TaskSummaryDTO> = {}) =>
	makeTask({ number: n, ...over });

const headings = async () =>
	(await screen.findAllByRole("heading", { level: 2 })).map(
		(h) => h.textContent,
	);
const section = async (name: string) =>
	(
		await screen.findByRole("heading", {
			level: 2,
			name: new RegExp(`^${name}`),
		})
	).closest("section") as HTMLElement;

const choose = async (
	user: Awaited<ReturnType<typeof renderApp>>["user"],
	item: string,
) => {
	await user.click(await screen.findByRole("button", { name: "Vista" }));
	await user.click(await screen.findByRole("menuitemcheckbox", { name: item }));
};

describe("grouped and sortable task list", () => {
	it("groups by assignee: counts asked with the field, people by name, 'Sin asignar' last", async () => {
		const { db } = await renderApp("/w/acme/p/PUL/list?group=assignee", {
			db: {
				tasks: [
					task(1, { assigneeIds: ["u2"] }),
					task(2),
					task(3, { assigneeIds: ["u1"] }),
					task(4, { assigneeIds: ["u1"] }),
				],
			},
		});
		expect(await headings()).toEqual([
			"Ana Perez 2",
			"Beto Ruiz 1",
			"Sin asignar 1",
		]);
		expect(countsCalls(db).some((c) => c.groupBy === "assignee")).toBe(true);
		const ana = await section("Ana Perez");
		expect(await within(ana).findAllByRole("link")).toHaveLength(2);
		expect(
			searches(db).some(
				(b) => b.within?.field === "assignee" && b.within.key === null,
			),
		).toBe(true);
	});

	it("orders priorities as the product does and labels by name with 'Sin etiqueta' last", async () => {
		await renderApp("/w/acme/p/PUL/list?group=priority", {
			db: {
				tasks: [
					task(1, { priority: "low" }),
					task(2, { priority: "urgent" }),
					task(3, { priority: "none" }),
				],
			},
		});
		expect(await headings()).toEqual([
			"Urgente 1",
			"Baja 1",
			"Sin prioridad 1",
		]);
	});

	it("orders labels by name with 'Sin etiqueta' last", async () => {
		await renderApp("/w/acme/p/PUL/list?group=label", {
			db: {
				labels: [
					makeLabel({ id: "l1", name: "Zeta" }),
					makeLabel({ id: "l2", name: "Alfa" }),
				],
				tasks: [
					task(1, { labelIds: ["l1"] }),
					task(2),
					task(3, { labelIds: ["l2"] }),
				],
			},
		});
		expect(await headings()).toEqual(["Alfa 1", "Zeta 1", "Sin etiqueta 1"]);
	});

	it("keeps 'Hecho' folded, and asks for its tasks only once opened", async () => {
		const { db, user } = await renderApp(
			"/w/acme/p/PUL/list?group=statusCategory",
			{
				db: {
					tasks: [
						task(1),
						task(4, {
							statusId: "p1-s4",
							title: "Already ready",
							completedAt: 1,
						}),
					],
				},
			},
		);
		const done = await section("Hecho");
		await within(await section("Sin empezar")).findByText("Task 1");
		const toggle = within(done).getByRole("button", { name: /Hecho/ });
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(searches(db).some((b) => b.within?.key === "done")).toBe(false);
		await user.click(toggle);
		expect(await screen.findByText("Already ready")).toBeInTheDocument();
		expect(searches(db).some((b) => b.within?.key === "done")).toBe(true);
	});

	it("sorts by due date descending from the 'Vista' menu: request and address follow", async () => {
		const { db, user, path } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: [task(1, { dueDate: "2030-01-01" }), task(2)] },
		});
		await screen.findByText("Task 1");
		await choose(user, "Fecha límite");
		await waitFor(() => expect(query(path()).get("sort")).toBe("dueDate.asc"));
		await choose(user, "Descendente");
		await waitFor(() => expect(query(path()).get("sort")).toBe("dueDate.desc"));
		await waitFor(() =>
			expect(
				searches(db).some(
					(b) => b.sort.field === "dueDate" && b.sort.dir === "desc",
				),
			).toBe(true),
		);
	});

	it("regroups from the menu and with 'Ninguno' shows a single list", async () => {
		const { user, path } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: [task(1), task(2, { statusId: "p1-s2" })] },
		});
		await screen.findByText("Task 2");
		await choose(user, "Persona asignada");
		await waitFor(() => expect(query(path()).get("group")).toBe("assignee"));
		expect(await headings()).toEqual(["Sin asignar 2"]);
		await choose(user, "Ninguno");
		await waitFor(() => expect(query(path()).get("group")).toBe("none"));
		await screen.findByText("Task 2");
		expect(screen.queryAllByRole("heading", { level: 2 })).toHaveLength(0);
		expect(screen.getAllByRole("list", { name: "Tareas" })).toHaveLength(1);
		expect(screen.getByText("Mostrando 2 de 2")).toBeInTheDocument();
	});

	it("regrouping asks nothing about the new field until its own counts arrive", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: [task(1), task(2, { statusId: "p1-s2" })] },
		});
		await screen.findByText("Task 2");
		const before = db.calls.length;
		db.latency = 250;
		await choose(user, "Persona asignada");
		// While the new counts are in flight no section is drawn from the old ones.
		await new Promise((r) => setTimeout(r, 100));
		expect(screen.queryAllByRole("heading", { level: 2 })).toHaveLength(0);
		expect(await headings()).toEqual(["Sin asignar 2"]);
		await new Promise((r) => setTimeout(r, 300));
		const after = db.calls
			.slice(before)
			.filter((c) => c.path.endsWith("/tasks/search"))
			.map((c) => (c.body as SearchBody).within);
		expect(after.filter((w) => w && w.field !== "assignee")).toEqual([]);
		expect(after.filter((w) => w?.field === "assignee")).toHaveLength(1);
	});

	it("does not ask for the tasks of a group whose count is zero", async () => {
		const { db } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: [task(1)] },
		});
		await screen.findByText("Task 1");
		const empty = await section("En curso");
		expect(within(empty).getByText("Sin tareas aquí")).toBeInTheDocument();
		await new Promise((r) => setTimeout(r, 200));
		const keys = searches(db).map((b) => b.within?.key);
		expect(keys).toContain("p1-s1");
		expect(keys).not.toContain("p1-s2");
	});

	it("shows a task with two assignees in each section but counts it once", async () => {
		await renderApp("/w/acme/p/PUL/list?group=assignee", {
			db: {
				tasks: [
					task(1, { assigneeIds: ["u1", "u2"], title: "As a pair" }),
					task(2, { assigneeIds: ["u1"] }),
					task(3, { assigneeIds: ["u2"] }),
					task(4),
					task(5),
				],
			},
		});
		expect(await headings()).toEqual([
			"Ana Perez 2",
			"Beto Ruiz 2",
			"Sin asignar 2",
		]);
		await waitFor(() =>
			expect(screen.getAllByText("As a pair")).toHaveLength(2),
		);
		expect(await screen.findByText("Mostrando 5 de 5")).toBeInTheDocument();
	});

	it("does not draw a group that the filter leaves empty", async () => {
		await renderApp("/w/acme/p/PUL/list?f=priority:high", {
			db: {
				tasks: [
					task(1, { priority: "high", statusId: "p1-s2" }),
					task(2, { priority: "low" }),
				],
			},
		});
		expect(await headings()).toEqual(["En curso 1"]);
	});

	it("tells a filter that matches nothing apart from an empty project", async () => {
		const { user, path } = await renderApp(
			"/w/acme/p/PUL/list?f=priority:high",
			{
				db: { tasks: [task(1, { priority: "low" })] },
			},
		);
		expect(
			await screen.findByText("Ninguna tarea coincide con los filtros"),
		).toBeInTheDocument();
		expect(screen.queryAllByRole("heading", { level: 2 })).toHaveLength(0);
		const empty = screen
			.getByText("Ninguna tarea coincide con los filtros")
			.closest("div") as HTMLElement;
		await user.click(
			within(empty.parentElement as HTMLElement).getByRole("button", {
				name: "Limpiar filtros",
			}),
		);
		await screen.findByText("Task 1");
		expect(path()).toBe("/w/acme/p/PUL/list");
	});

	it("shows its own message when the project has no tasks", async () => {
		await renderApp("/w/acme/p/PUL/list");
		expect(await screen.findByText("Aún no hay tareas")).toBeInTheDocument();
		expect(
			screen.queryByText("Ninguna tarea coincide con los filtros"),
		).not.toBeInTheDocument();
	});

	it("loads the groups below the first screens only when they come into view", async () => {
		const { db } = await renderApp("/w/acme/p/PUL/list?group=priority", {
			db: {
				tasks: [
					task(1, { priority: "urgent" }),
					task(2, { priority: "high" }),
					task(3, { priority: "medium" }),
					task(4, { priority: "low", title: "Distant" }),
				],
			},
		});
		await within(await section("Urgente")).findByText("Task 1");
		const low = await section("Baja");
		expect(screen.queryByText("Distant")).not.toBeInTheDocument();
		expect(searches(db).some((b) => b.within?.key === "low")).toBe(false);
		fireIntersection(low);
		expect(await within(low).findByText("Distant")).toBeInTheDocument();
	});

	it("ArrowDown from a group header goes to the first row of that group", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: [task(1), task(2, { statusId: "p1-s2" })] },
		});
		await screen.findByRole("link", { name: "Task 2" });
		const header = within(await section("En curso")).getByRole("button", {
			name: /En curso/,
		});
		header.focus();
		await user.keyboard("{ArrowDown}");
		expect(screen.getByRole("link", { name: "Task 2" })).toHaveFocus();
		// A header with nothing under it (nothing to go to) keeps the focus.
		const empty = within(await section("Hecho")).getByRole("button", {
			name: /Hecho/,
		});
		empty.focus();
		await user.keyboard("{ArrowDown}");
		expect(empty).toHaveFocus();
	});

	it("moves the focus between rows with the arrows across groups, Home and End", async () => {
		const { user, path } = await renderApp("/w/acme/p/PUL/list", {
			db: {
				tasks: [task(1), task(2), task(3, { statusId: "p1-s2" })],
			},
		});
		const first = await screen.findByRole("link", { name: "Task 1" });
		await screen.findByRole("link", { name: "Task 3" });
		first.focus();
		await user.keyboard("{ArrowDown}");
		expect(screen.getByRole("link", { name: "Task 2" })).toHaveFocus();
		await user.keyboard("{ArrowDown}");
		expect(screen.getByRole("link", { name: "Task 3" })).toHaveFocus();
		await user.keyboard("{ArrowDown}");
		expect(screen.getByRole("link", { name: "Task 3" })).toHaveFocus();
		await user.keyboard("{ArrowUp}");
		expect(screen.getByRole("link", { name: "Task 2" })).toHaveFocus();
		await user.keyboard("{Home}");
		expect(screen.getByRole("link", { name: "Task 1" })).toHaveFocus();
		await user.keyboard("{End}");
		expect(screen.getByRole("link", { name: "Task 3" })).toHaveFocus();
		await user.keyboard("{Enter}");
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL/list?peek=PUL-3"));
	});

	it("marks a task overdue by its date and the lack of completion, not by its status", async () => {
		await renderApp("/w/acme/p/PUL/list", {
			db: {
				tasks: [
					task(1, { title: "Late", dueDate: "2020-01-15" }),
					task(2, {
						title: "Finished one",
						dueDate: "2020-01-15",
						completedAt: 5,
					}),
				],
			},
		});
		const late = (await screen.findByText("Late")).closest("li") as HTMLElement;
		expect(
			within(late).getByText(/2020/).closest("[data-overdue]"),
		).not.toBeNull();
		// Not only red: an overdue date has its own icon.
		expect(late.querySelector("[data-overdue-icon]")).not.toBeNull();
		const done = (await screen.findByText("Finished one")).closest(
			"li",
		) as HTMLElement;
		expect(within(done).getByText(/2020/).closest("[data-overdue]")).toBeNull();
		expect(done.querySelector("[data-overdue-icon]")).toBeNull();
	});

	it("renames the tab 'Lista', redirects the project address to /list and remembers the layout", async () => {
		const { path } = await renderApp("/w/acme/p/PUL/list?group=assignee", {
			db: { tasks: [task(1)] },
		});
		await screen.findByText("Task 1");
		await waitFor(() =>
			expect(path()).toBe("/w/acme/p/PUL/list?group=assignee"),
		);
		const tab = screen.getByRole("link", { name: "Lista" });
		expect(tab).toHaveAttribute("aria-current", "page");
		expect(localStorage.getItem("ocicat.layout.p1")).toBe("list");
	});

	it("the Tablero and Lista tabs keep the view and the filters in the address", async () => {
		const { user, path } = await renderApp(
			"/w/acme/p/PUL/list?view=v9&f=priority:high&sort=title.asc",
			{
				db: {
					tasks: [task(1)],
					views: [
						{
							id: "v9",
							workspaceId: "w1",
							projectId: "p1",
							ownerId: "u1",
							name: "Alta",
							shared: false,
							config: {
								layout: "list",
								filter: {
									conditions: [
										{ field: "priority", op: "is", values: ["high"] },
									],
								},
								sort: { field: "title", dir: "asc" },
								groupBy: "status",
							},
							createdAt: 1,
							updatedAt: 1,
						},
					],
				},
			},
		);
		await screen.findByRole("heading", { level: 1, name: "Pulso" });
		await user.click(screen.getByRole("link", { name: "Tablero" }));
		await waitFor(() => expect(path()).toContain("/board"));
		expect(query(path()).get("view")).toBe("v9");
		expect(query(path()).get("f")).toBe("priority:high");
		expect(query(path()).get("sort")).toBe("title.asc");
		await user.click(await screen.findByRole("link", { name: "Lista" }));
		await waitFor(() => expect(path()).toContain("/list"));
		expect(query(path()).get("f")).toBe("priority:high");
	});

	it("falls back to the list while the remembered layout has no route", async () => {
		localStorage.setItem("ocicat.layout.p1", "board");
		const { path } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: [task(1)] },
		});
		await screen.findByText("Task 1");
		expect(path()).toBe("/w/acme/p/PUL/list");
	});

	it("has no accessibility violations grouped", async () => {
		await renderApp("/w/acme/p/PUL/list?group=assignee", {
			db: { tasks: [task(1, { assigneeIds: ["u1"] }), task(2)] },
		});
		await screen.findByText("Task 2");
		await expectNoA11yViolations();
	});
});
