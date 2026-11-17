import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	makeMember,
	makeProject,
	makeStatuses,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import type { FakeDb } from "../../testing/handlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const carla = makeUser({
	id: "u3",
	name: "Carla Gil",
	email: "carla@example.com",
});

const inOps = (number: number, over: Partial<TaskSummaryDTO> = {}) =>
	makeTask({
		id: `o${number}`,
		ref: `OPS-${number}`,
		number,
		projectId: "p2",
		statusId: "p2-s1",
		...over,
	});

/**
 * PUL (p1): 1 Ana, 2 Ana (hecha), 3 Beto, 4 nadie. OPS (p2): 1 Ana, 2 Beto, 3 Ana (cancelada).
 * Ana tiene 2 abiertas; Beto 2; Carla (invitada solo a PUL) ninguna.
 */
const TASKS: TaskSummaryDTO[] = [
	makeTask({
		number: 1,
		title: "Preparar el lanzamiento",
		assigneeIds: ["u1"],
		dueDate: "2026-12-01",
	}),
	makeTask({
		number: 2,
		title: "Ya hecha",
		assigneeIds: ["u1"],
		statusId: "p1-s4",
		completedAt: 1_700_000_500_000,
	}),
	makeTask({ number: 3, title: "Revisar copy", assigneeIds: ["u2"] }),
	makeTask({ number: 4, title: "Sin dueño" }),
	inOps(1, {
		title: "Contratar proveedor",
		assigneeIds: ["u1"],
		dueDate: "2026-11-20",
	}),
	inOps(2, { title: "Pagar facturas", assigneeIds: ["u2"] }),
	inOps(3, {
		title: "Cancelada",
		assigneeIds: ["u1"],
		statusId: "p2-s5",
	}),
];

const withPeople = {
	users: [ana, beto, carla],
	members: {
		w1: [
			makeMember(ana, "admin"),
			makeMember(beto, "member"),
			makeMember(carla, "guest"),
		],
	},
	statuses: [...makeStatuses("p1"), ...makeStatuses("p2")],
	tasks: TASKS,
};
const asBeto = { ...withPeople, session: "u2" };
const asCarla = { ...withPeople, session: "u3", guestGrants: ["p1"] };

const bodies = (db: FakeDb, tail: "search" | "counts") =>
	db.calls
		.filter((c) => c.path === `/workspaces/w1/tasks/${tail}`)
		.map(
			(c) =>
				c.body as {
					projectId?: string;
					groupBy?: string;
					sort?: { field: string; dir: string };
					filter: {
						conditions: { field: string; op: string; values: string[] }[];
					};
				},
		);

/** The counts the page itself asks for: not the lookup that names former members (by assignee). */
const pageCounts = (db: FakeDb) =>
	bodies(db, "counts").filter((b) => b.groupBy !== "assignee");

const MINE = [
	{ field: "assignee", op: "is", values: ["me"] },
	{ field: "statusCategory", op: "is_not", values: ["done", "canceled"] },
];

const group = async (name: string) =>
	(await screen.findByRole("heading", { level: 2, name })).closest("section");

describe("Mis tareas", () => {
	it("asks the whole workspace for my open tasks, grouped by project, by due date", async () => {
		const { db } = await renderApp("/w/acme/my", { db: withPeople });
		expect(
			await screen.findByRole("heading", { level: 1, name: "Mis tareas" }),
		).toBeInTheDocument();
		await screen.findByText("Mostrando 2 de 7");
		const search = bodies(db, "search");
		expect(search.length).toBeGreaterThan(0);
		for (const body of search) {
			expect(body.projectId).toBeUndefined();
			expect(body.filter.conditions).toEqual(MINE);
			expect(body.sort).toEqual({ field: "dueDate", dir: "asc" });
		}
		const counts = pageCounts(db);
		expect(counts.length).toBeGreaterThan(0);
		for (const body of counts) {
			expect(body.projectId).toBeUndefined();
			expect(body.groupBy).toBe("project");
			expect(body.filter.conditions).toEqual(MINE);
		}
		// Two project groups, each with the project's name and its count.
		expect(await group("Operaciones 1")).toBeInTheDocument();
		expect(await group("Pulso 1")).toBeInTheDocument();
	});

	it("shows the project badge on every row and lists the person's own tasks", async () => {
		await renderApp("/w/acme/my", { db: withPeople });
		const pulso = await group("Pulso 1");
		const row = (
			await within(pulso as HTMLElement).findByRole("link", {
				name: "Preparar el lanzamiento",
			})
		).closest("li") as HTMLElement;
		expect(within(row).getByText("Pulso")).toBeInTheDocument();
		const ops = await group("Operaciones 1");
		const opsRow = (
			await within(ops as HTMLElement).findByRole("link", {
				name: "Contratar proveedor",
			})
		).closest("li") as HTMLElement;
		expect(within(opsRow).getByText("Operaciones")).toBeInTheDocument();
		// Not Ana's open tasks: somebody else's, hers but done, hers but canceled.
		for (const title of ["Revisar copy", "Ya hecha", "Cancelada"]) {
			expect(screen.queryByText(title)).not.toBeInTheDocument();
		}
	});

	it("the group header names the project and leads to it", async () => {
		await renderApp("/w/acme/my", { db: withPeople });
		await group("Pulso 1");
		expect(
			screen.getByRole("link", { name: "Abrir el proyecto Pulso" }),
		).toHaveAttribute("href", "/w/acme/p/PUL");
	});

	it("shows only my own tasks: Beto sees his, not Ana's", async () => {
		await renderApp("/w/acme/my", { db: asBeto });
		await screen.findByText("Mostrando 2 de 7");
		expect(await screen.findByText("Revisar copy")).toBeInTheDocument();
		expect(screen.getByText("Pagar facturas")).toBeInTheDocument();
		expect(screen.queryByText("Preparar el lanzamiento")).toBeNull();
	});

	it("a guest sees only the groups of the projects they can read, and the names resolve", async () => {
		const { db } = await renderApp("/w/acme/tasks?group=assignee", {
			db: asCarla,
		});
		await screen.findByText("Mostrando 4 de 4");
		expect(await group("Ana Pérez 2")).toBeInTheDocument();
		expect(await group("Beto Ruiz 1")).toBeInTheDocument();
		expect(screen.queryByText("Alguien del equipo")).toBeNull();
		// The guest cannot read the member list: no such request is made.
		expect(db.reads).not.toContain("/workspaces/w1/members");
		expect(screen.queryByText("Contratar proveedor")).toBeNull();
	});

	it("'Todas las tareas' for a guest does not show groups of projects they cannot read", async () => {
		await renderApp("/w/acme/tasks?group=project", { db: asCarla });
		await screen.findByText("Mostrando 4 de 4");
		expect(await group("Pulso 4")).toBeInTheDocument();
		expect(screen.queryByRole("heading", { name: /Operaciones/ })).toBeNull();
	});

	it("says there is nothing assigned, with no way to create from here", async () => {
		await renderApp("/w/acme/my", {
			db: { ...asCarla, tasks: TASKS.filter((t) => t.assigneeIds[0] !== "u3") },
		});
		expect(
			await screen.findByText("No tienes tareas asignadas"),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: /Nueva tarea/ }),
		).not.toBeInTheDocument();
	});

	it("removing 'asignada a' keeps the count coherent: 5 of 7, and the address keeps the other condition", async () => {
		const { user, path } = await renderApp("/w/acme/my", { db: withPeople });
		await screen.findByText("Mostrando 2 de 7");
		await user.click(await screen.findByRole("button", { name: /asignada a/ }));
		const picker = await screen.findByRole("dialog", {
			name: "Filtro: asignada a",
		});
		await user.click(within(picker).getByRole("button", { name: /Quitar/ }));
		await screen.findByText("Mostrando 5 de 7");
		const f = new URLSearchParams(path().split("?")[1]).get("f");
		expect(f).toBe("statusCategory!:done,canceled");
	});

	it("clearing every filter writes an explicit empty f= and shows everything", async () => {
		const { user, path } = await renderApp("/w/acme/my", { db: withPeople });
		await screen.findByText("Mostrando 2 de 7");
		await user.click(
			await screen.findByRole("button", { name: "Limpiar filtros" }),
		);
		await screen.findByText("Mostrando 7 de 7");
		expect(path()).toContain("f=");
		expect(new URLSearchParams(path().split("?")[1]).get("f")).toBe("");
	});

	it("the filter menu offers project and status category, never status", async () => {
		const { user } = await renderApp("/w/acme/my", { db: withPeople });
		await user.click(
			await screen.findByRole("button", { name: "Añadir filtro" }),
		);
		const menu = await screen.findByRole("menu");
		const names = within(menu)
			.getAllByRole("menuitem")
			.map((i) => i.textContent);
		expect(names).toContain("Proyecto");
		expect(names).not.toContain("Estado");
		// Assignee and status category are already in use here.
		expect(names).toContain("Prioridad");
	});

	it("filters by project from the menu: the request carries the project id", async () => {
		const { db, user } = await renderApp("/w/acme/tasks", { db: withPeople });
		await screen.findByText("Mostrando 7 de 7");
		await user.click(
			await screen.findByRole("button", { name: "Añadir filtro" }),
		);
		const menu = await screen.findByRole("menu");
		const items = within(menu).getAllByRole("menuitem");
		expect(items.map((i) => i.textContent)).toContain("Categoría del estado");
		await user.click(within(menu).getByRole("menuitem", { name: "Proyecto" }));
		const picker = await screen.findByRole("dialog", {
			name: "Filtro: proyecto",
		});
		await user.click(
			within(picker).getByRole("checkbox", { name: "Operaciones" }),
		);
		await screen.findByText("Mostrando 3 de 7");
		expect(
			bodies(db, "search").some((b) =>
				b.filter.conditions.some(
					(c) => c.field === "project" && c.values[0] === "p2",
				),
			),
		).toBe(true);
	});

	it("filters by status category", async () => {
		await renderApp("/w/acme/tasks?f=statusCategory:done", {
			db: withPeople,
		});
		await screen.findByText("Mostrando 1 de 7");
		expect(await screen.findByText("Ya hecha")).toBeInTheDocument();
	});

	it("the 'Vista' menu groups by project, category, person, priority and label, not by status", async () => {
		const { user } = await renderApp("/w/acme/my", { db: withPeople });
		await user.click(await screen.findByRole("button", { name: "Vista" }));
		const menu = await screen.findByRole("menu");
		const groups = within(menu)
			.getAllByRole("menuitemcheckbox")
			.map((i) => i.textContent);
		expect(groups).toEqual(
			expect.arrayContaining([
				"Proyecto",
				"Categoría",
				"Persona asignada",
				"Prioridad",
				"Etiqueta",
				"Ninguno",
			]),
		);
		expect(groups).not.toContain("Estado");
	});

	it("saves a workspace view: the body has projectId null and a list config", async () => {
		const { db, user } = await renderApp("/w/acme/my?f=priority:high", {
			db: withPeople,
		});
		await user.click(
			await screen.findByRole("button", { name: "Sin guardar" }),
		);
		const menu = await screen.findByRole("menu");
		await user.click(
			within(menu).getByRole("menuitem", { name: "Guardar como nueva…" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Guardar vista" });
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre" }),
			"Urgentes de todos",
		);
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(
				db.calls.filter(
					(c) => c.method === "POST" && c.path === "/workspaces/w1/views",
				),
			).toHaveLength(1),
		);
		expect(
			db.calls.find(
				(c) => c.method === "POST" && c.path === "/workspaces/w1/views",
			)?.body,
		).toEqual({
			projectId: null,
			name: "Urgentes de todos",
			shared: false,
			config: {
				layout: "list",
				filter: {
					conditions: [{ field: "priority", op: "is", values: ["high"] }],
				},
				sort: { field: "dueDate", dir: "asc" },
				groupBy: "project",
			},
		});
		await screen.findByRole("button", { name: "Urgentes de todos" });
	});

	it("a click on a row opens the side panel (and the address says which)", async () => {
		const { user, path } = await renderApp("/w/acme/my", { db: withPeople });
		await user.click(
			await screen.findByRole("link", { name: "Preparar el lanzamiento" }),
		);
		const dialog = await screen.findByRole("dialog");
		expect(dialog).toHaveAttribute("data-shortcut-scope", "task");
		expect(path()).toContain("peek=PUL-1");
		expect(path().startsWith("/w/acme/my")).toBe(true);
	});

	it("has no accessibility violations", async () => {
		await renderApp("/w/acme/my", { db: withPeople });
		await screen.findByText("Mostrando 2 de 7");
		await group("Pulso 1");
		await expectNoA11yViolations();
	});
});

describe("Todas las tareas", () => {
	it("has no filter, groups by project and sorts by update, newest first", async () => {
		const { db } = await renderApp("/w/acme/tasks", { db: withPeople });
		expect(
			await screen.findByRole("heading", {
				level: 1,
				name: "Todas las tareas",
			}),
		).toBeInTheDocument();
		await screen.findByText("Mostrando 7 de 7");
		for (const body of bodies(db, "search")) {
			expect(body.projectId).toBeUndefined();
			expect(body.filter.conditions).toEqual([]);
			expect(body.sort).toEqual({ field: "updatedAt", dir: "desc" });
		}
		expect(pageCounts(db)[0]?.groupBy).toBe("project");
		expect(await group("Pulso 4")).toBeInTheDocument();
		expect(await group("Operaciones 3")).toBeInTheDocument();
	});

	it("every row carries its project's badge", async () => {
		await renderApp("/w/acme/tasks", { db: withPeople });
		const ops = await group("Operaciones 3");
		await within(ops as HTMLElement).findByRole("link", { name: "Cancelada" });
		const rows = within(ops as HTMLElement).getAllByRole("listitem");
		expect(rows).toHaveLength(3);
		for (const row of rows) {
			expect(within(row).getByText("Operaciones")).toBeInTheDocument();
		}
	});

	it("the list has no 'Mover' menu; its Tablero tab leads to the board of the page", async () => {
		await renderApp("/w/acme/tasks", { db: withPeople });
		await group("Pulso 4");
		expect(screen.getByRole("link", { name: "Tablero" })).toHaveAttribute(
			"href",
			"/w/acme/tasks/board",
		);
		expect(screen.queryByRole("button", { name: /Mover/ })).toBeNull();
	});

	it("opens the side panel from a row too", async () => {
		const { user, path } = await renderApp("/w/acme/tasks", { db: withPeople });
		await user.click(await screen.findByRole("link", { name: "Revisar copy" }));
		await screen.findByRole("dialog");
		expect(path()).toContain("peek=PUL-3");
	});

	it("has no accessibility violations", async () => {
		await renderApp("/w/acme/tasks", { db: withPeople });
		await screen.findByText("Mostrando 7 de 7");
		await group("Pulso 4");
		await expectNoA11yViolations();
	});
});

describe("round 1", () => {
	it("a project group shows the project's icon next to its colour", async () => {
		await renderApp("/w/acme/tasks", { db: withPeople });
		const section = (await group("Pulso 4")) as HTMLElement;
		const toggle = within(section).getByRole("button", { name: "Pulso 4" });
		// The chevron and the project's icon.
		expect(toggle.querySelectorAll("svg")).toHaveLength(2);
	});

	it("an unfiltered 'Mis tareas' (f= cleared) in an empty workspace uses the generic empty state", async () => {
		await renderApp("/w/acme/my?f=", { db: { ...withPeople, tasks: [] } });
		expect(await screen.findByText("Aún no hay tareas")).toBeInTheDocument();
		expect(screen.queryByText("No tienes tareas asignadas")).toBeNull();
	});

	it("names a former member who is still assigned, for members and admins", async () => {
		const dora = makeUser({
			id: "u9",
			name: "Dora Gil",
			email: "d@example.com",
		});
		await renderApp("/w/acme/tasks?group=assignee", {
			db: {
				...withPeople,
				users: [ana, beto, carla, dora],
				tasks: [...TASKS, makeTask({ number: 9, assigneeIds: ["u9"] })],
			},
		});
		expect(await group("Dora Gil 1")).toBeInTheDocument();
		expect(screen.queryByText("Alguien del equipo")).toBeNull();
	});

	it("a member with thirty projects loads no project people at all when nobody left", async () => {
		const many = Array.from({ length: 30 }, (_, i) =>
			makeProject({
				id: `x${i}`,
				key: `X${i}`,
				name: `Extra ${i}`,
				workspaceId: "w1",
			}),
		);
		const { db } = await renderApp("/w/acme/tasks", {
			db: {
				...asBeto,
				projects: [
					...many,
					makeProject(),
					makeProject({ id: "p2", key: "OPS" }),
				],
			},
		});
		await group("Pulso 4");
		await new Promise((r) => setTimeout(r, 300));
		expect(db.reads.filter((r) => r.endsWith("/people"))).toEqual([]);
	});

	it("asks only for the projects where a former member is assigned, after painting the list", async () => {
		const dora = makeUser({
			id: "u9",
			name: "Dora Gil",
			email: "d@example.com",
		});
		const { db } = await renderApp("/w/acme/tasks?group=assignee", {
			db: {
				...withPeople,
				users: [ana, beto, carla, dora],
				tasks: [...TASKS, makeTask({ number: 9, assigneeIds: ["u9"] })],
			},
		});
		expect(await group("Dora Gil 1")).toBeInTheDocument();
		expect(db.reads.filter((r) => r.endsWith("/people"))).toEqual([
			"/projects/p1/people",
		]);
	});

	it("a saved workspace view stored with layout board opens on the board", async () => {
		const { db, path } = await renderApp("/w/acme/tasks?view=v1", {
			db: {
				...withPeople,
				views: [
					{
						id: "v1",
						workspaceId: "w1",
						projectId: null,
						ownerId: "u1",
						name: "Mi tablero",
						shared: false,
						config: {
							layout: "board",
							filter: { conditions: [] },
							sort: { field: "rank", dir: "asc" },
							groupBy: "project",
						},
						createdAt: 1,
						updatedAt: 1,
					},
				],
			},
		});
		// Applied once the views arrive: the board's route, with the view's manual order.
		await waitFor(() => expect(path()).toMatch(/^\/w\/acme\/tasks\/board\?/));
		expect(path()).toContain("view=v1");
		await screen.findByRole("button", { name: "Mi tablero" });
		expect(
			await screen.findByRole("heading", { level: 2, name: /^Sin empezar/ }),
		).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.queryByText("Cambios sin guardar")).toBeNull(),
		);
		expect(db.views).toHaveLength(1);
	});

	it("the share action of a workspace view reads 'Compartir con todo el espacio'", async () => {
		const { user } = await renderApp("/w/acme/tasks?view=v1", {
			db: {
				...withPeople,
				views: [
					{
						id: "v1",
						workspaceId: "w1",
						projectId: null,
						ownerId: "u1",
						name: "Mía",
						shared: false,
						config: {
							layout: "list",
							filter: { conditions: [] },
							sort: { field: "updatedAt", dir: "desc" },
							groupBy: "project",
						},
						createdAt: 1,
						updatedAt: 1,
					},
				],
			},
		});
		await user.click(await screen.findByRole("button", { name: "Mía" }));
		const menu = await screen.findByRole("menu");
		expect(
			within(menu).getByRole("menuitem", {
				name: "Compartir con todo el espacio",
			}),
		).toBeInTheDocument();
	});

	it("a guest's project filter offers only the projects they can read", async () => {
		const { user } = await renderApp("/w/acme/tasks", { db: asCarla });
		await screen.findByText("Mostrando 4 de 4");
		await user.click(
			await screen.findByRole("button", { name: "Añadir filtro" }),
		);
		await user.click(
			within(await screen.findByRole("menu")).getByRole("menuitem", {
				name: "Proyecto",
			}),
		);
		const picker = await screen.findByRole("dialog", {
			name: "Filtro: proyecto",
		});
		expect(
			within(picker).getByRole("checkbox", { name: "Pulso" }),
		).toBeInTheDocument();
		expect(
			within(picker).queryByRole("checkbox", { name: "Operaciones" }),
		).toBeNull();
	});

	it("closing the side panel with Escape gives the focus back to the row's link", async () => {
		const { user } = await renderApp("/w/acme/my", { db: withPeople });
		const link = await screen.findByRole("link", {
			name: "Preparar el lanzamiento",
		});
		await user.click(link);
		await screen.findByRole("dialog");
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() =>
			expect(
				screen.getByRole("link", { name: "Preparar el lanzamiento" }),
			).toHaveFocus(),
		);
	});
});

describe("grouped by epic", () => {
	it("names the epics of every project (not '(no disponible)'), by project and in their order, 'Sin épica' last", async () => {
		const { db } = await renderApp("/w/acme/tasks?group=epic", {
			db: {
				...withPeople,
				tasks: [
					makeTask({ number: 10, title: "Pagos", type: "epic" }),
					inOps(10, { title: "Compras", type: "epic" }),
					makeTask({ number: 1, title: "Cobrar", epicId: "t10" }),
					inOps(1, { title: "Pedir", epicId: "o10" }),
				],
			},
		});
		expect(await group("OPS-10 Compras 1")).toBeInTheDocument();
		expect(await group("PUL-10 Pagos 1")).toBeInTheDocument();
		expect(await group("Sin épica 2")).toBeInTheDocument();
		expect(screen.queryByText("(no disponible)")).toBeNull();
		const names = screen
			.getAllByRole("heading", { level: 2 })
			.map((h) => h.textContent);
		expect(names.map((n) => n?.replace(/\s*\d+$/, ""))).toEqual([
			"OPS-10 Compras",
			"PUL-10 Pagos",
			"Sin épica",
		]);
		// The epics of each project the person reads (at most 200 each), asked once per project.
		const epicSearches = db.calls.filter(
			(c) =>
				c.path === "/workspaces/w1/tasks/search" &&
				JSON.stringify((c.body as { filter: unknown }).filter).includes(
					'"epic"]',
				),
		);
		expect(
			epicSearches.map((c) => (c.body as { projectId?: string }).projectId),
		).toEqual(expect.arrayContaining(["p1", "p2"]));
		for (const c of epicSearches)
			expect((c.body as { limit: number }).limit).toBe(200);
	});
});

describe("navigation", () => {
	it("lists 'Mis tareas' and 'Todas las tareas' above 'Proyectos', and they lead to the pages", async () => {
		const { user, path } = await renderApp("/w/acme", { db: withPeople });
		const nav = await screen.findByRole("navigation", { name: "Principal" });
		const links = within(nav)
			.getAllByRole("link")
			.map((l) => l.textContent);
		expect(links).toEqual(
			expect.arrayContaining(["Mis tareas", "Todas las tareas"]),
		);
		const projects = await screen.findByText("Proyectos");
		const mine = within(nav).getByRole("link", { name: "Mis tareas" });
		expect(
			mine.compareDocumentPosition(projects) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		await user.click(mine);
		await screen.findByRole("heading", { level: 1, name: "Mis tareas" });
		expect(path()).toBe("/w/acme/my");
		expect(mine).toHaveAttribute("aria-current", "page");
	});

	it("the workspace home is still the projects page", async () => {
		await renderApp("/w/acme", { db: withPeople });
		expect(
			await screen.findByRole("heading", { level: 1, name: "Acme" }),
		).toBeInTheDocument();
	});
});
