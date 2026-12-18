import type { TaskSummaryDTO } from "@ocicat/shared";
import { render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { beforeAll, describe, expect, it } from "vitest";
import {
	makeLabel,
	makeMember,
	makeProject,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import { keepMoreDetailsOpen } from "../../testing/moreDetails";
import {
	expectNoA11yViolations,
	renderApp,
	toastAction,
} from "../../testing/render";
import { ProjectEditorOnly } from "../projects/ProjectEditorOnly";
import { ShellContext, type ShellValue } from "../shell/ShellContext";
import { TaskChip } from "./TaskChip";

/** The title of the task being created (the description's toolbar has a «Título» too). */
const titleBox = (dialog: HTMLElement) =>
	within(dialog).getByRole("textbox", { name: "Título" });

// The description editor's chunk loads on demand; once, before the tests.
beforeAll(() => import("./editor/RichEditor"), 30_000);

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

const inStatus = (
	n: number,
	statusId: string,
	over: Partial<TaskSummaryDTO> = {},
) => makeTask({ number: n, statusId, ...over });

type SearchBody = {
	limit: number;
	cursor?: string;
	within?: { field: string; key: string | null };
};
/** The bodies of the searches asked so far, in order. */
const searches = (db: { calls: { path: string; body: unknown }[] }) =>
	db.calls
		.filter((c) => c.path.endsWith("/tasks/search"))
		.map((c) => c.body as SearchBody);
const inColumn = (db: Parameters<typeof searches>[0], statusId: string) =>
	searches(db).filter((b) => b.within?.key === statusId);

const section = async (name: string) =>
	(
		await screen.findByRole("heading", {
			level: 2,
			name: new RegExp(`^${name}`),
		})
	).closest("section") as HTMLElement;

describe("project task list", () => {
	it("shows one section per status in order, with the status totals", async () => {
		await renderApp("/w/acme/p/PUL/list", {
			db: {
				tasks: [
					inStatus(1, "p1-s1"),
					inStatus(2, "p1-s1"),
					inStatus(3, "p1-s2"),
					inStatus(4, "p1-s4"),
				],
			},
		});
		await screen.findByRole("heading", { level: 1, name: "Ocicat" });
		const headings = await screen.findAllByRole("heading", { level: 2 });
		expect(headings.map((h) => h.textContent)).toEqual([
			"Por hacer 2",
			"En curso 1",
			"En revisión 0",
			"Hecho 1",
			"Cancelado 0",
		]);
		const todo = await section("Por hacer");
		expect(await within(todo).findAllByRole("link")).toHaveLength(2);
		expect(document.title).toBe("Ocicat · Acme · Ocicat");
		await expectNoA11yViolations();
	});

	it("keeps done and canceled folded and asks for their tasks only when opened", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/list", {
			db: {
				tasks: [
					inStatus(1, "p1-s1"),
					inStatus(4, "p1-s4", { title: "Already ready" }),
				],
			},
		});
		const done = await section("Hecho");
		await within(await section("Por hacer")).findByText("Task 1");
		const toggle = within(done).getByRole("button", { name: /Hecho/ });
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByText("Already ready")).not.toBeInTheDocument();
		expect(inColumn(db, "p1-s4")).toEqual([]);
		expect(inColumn(db, "p1-s5")).toEqual([]);

		await user.click(toggle);
		expect(await screen.findByText("Already ready")).toBeInTheDocument();
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		expect(inColumn(db, "p1-s4")).toHaveLength(1);
	});

	it("loads 50 at a time and asks for the next page with the cursor", async () => {
		const tasks = Array.from({ length: 60 }, (_, i) =>
			inStatus(i + 1, "p1-s1"),
		);
		const { db, user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks },
		});
		const todo = await section("Por hacer");
		await within(todo).findByText("Task 50");
		expect(within(todo).queryByText("Task 51")).not.toBeInTheDocument();
		expect(inColumn(db, "p1-s1")[0]?.limit).toBe(50);
		await user.click(within(todo).getByRole("button", { name: "Cargar más" }));
		expect(await within(todo).findByText("Task 60")).toBeInTheDocument();
		expect(inColumn(db, "p1-s1")[1]?.cursor).toEqual(expect.any(String));
		expect(
			within(todo).queryByRole("button", { name: "Cargar más" }),
		).not.toBeInTheDocument();
	});

	it("shows ref, priority, title link, labels, sub-tasks, due date and assignees", async () => {
		await renderApp("/w/acme/p/PUL/list", {
			db: {
				labels: [
					makeLabel({ id: "l1", name: "Bug" }),
					makeLabel({ id: "l2", name: "Web", color: "blue" }),
					makeLabel({ id: "l3", name: "Mobile", color: "teal" }),
					makeLabel({ id: "l4", name: "Urgent one", color: "red" }),
					makeLabel({ id: "l5", name: "Docs", color: "gray" }),
				],
				tasks: [
					inStatus(7, "p1-s2", {
						title: "Fix the login",
						priority: "high",
						labelIds: ["l1", "l2", "l3", "l4", "l5"],
						subtasks: { total: 5, done: 2 },
						dueDate: "2020-01-15",
						assigneeIds: ["u1", "u2"],
					}),
					inStatus(8, "p1-s2", {
						title: "With nothing",
						subtasks: { total: 0, done: 0 },
					}),
				],
			},
		});
		const row = (await screen.findByText("Fix the login")).closest("li");
		if (!row) throw new Error("row missing");
		expect(within(row).getByText("PUL-7")).toBeInTheDocument();
		expect(
			within(row).getByRole("img", { name: "Prioridad: Alta" }),
		).toBeInTheDocument();
		expect(
			within(row).getByRole("link", { name: "Fix the login" }),
		).toHaveAttribute("href", "/w/acme/t/PUL-7");
		expect(within(row).getByText("Bug")).toBeInTheDocument();
		expect(within(row).getByText("Mobile")).toBeInTheDocument();
		expect(within(row).queryByText("Urgent one")).not.toBeInTheDocument();
		expect(within(row).getByText("+2")).toBeInTheDocument();
		expect(within(row).getByText("2/5")).toBeInTheDocument();
		const due = within(row).getByText(/2020/);
		expect(due.closest("[data-overdue]")).not.toBeNull();
		expect(within(row).getByText(/Vencida/)).toBeInTheDocument();
		expect(
			within(row).getByRole("img", { name: "Ana Perez" }),
		).toBeInTheDocument();
		expect(
			within(row).getByRole("img", { name: "Beto Ruiz" }),
		).toBeInTheDocument();

		const plain = (await screen.findByText("With nothing")).closest("li");
		if (!plain) throw new Error("row missing");
		expect(within(plain).queryByText(/\d\/\d/)).not.toBeInTheDocument();
		expect(within(plain).queryByText(/Vencida/)).not.toBeInTheDocument();
	});

	it("does not mark a finished task as overdue", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: {
				tasks: [
					inStatus(4, "p1-s4", {
						title: "Closed one",
						dueDate: "2020-01-15",
						completedAt: 1_700_000_000_000,
					}),
				],
			},
		});
		const done = await section("Hecho");
		await user.click(within(done).getByRole("button", { name: /Hecho/ }));
		const row = (await screen.findByText("Closed one")).closest("li");
		if (!row) throw new Error("row missing");
		expect(within(row).getByText(/2020/).closest("[data-overdue]")).toBeNull();
		expect(within(row).queryByText(/Vencida/)).not.toBeInTheDocument();
	});

	it("replaces a previous project key in the URL by the current one", async () => {
		const { path } = await renderApp("/w/acme/p/OLD", {
			db: {
				projects: [makeProject()],
				oldKeys: { OLD: "p1" },
			},
		});
		await screen.findByRole("heading", { level: 1, name: "Ocicat" });
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL/board"));
	});

	it("says so when the project does not exist or is not visible", async () => {
		await renderApp("/w/acme/p/NOPE");
		expect(
			await screen.findByRole("heading", {
				level: 1,
				name: "No encontramos esa página",
			}),
		).toBeInTheDocument();
	});

	it("archived project: fixed notice and no button to create", async () => {
		await renderApp("/w/acme/p/OLD", { db: { statuses: [] } });
		expect(await screen.findByRole("note")).toHaveTextContent(/archivado/);
		expect(
			screen.queryByRole("button", { name: "Nueva tarea" }),
		).not.toBeInTheDocument();
	});
});

describe("project list with a view in the address", () => {
	const tasks = [
		inStatus(1, "p1-s1", { priority: "high", title: "High one" }),
		inStatus(2, "p1-s1", { priority: "low", title: "Low two" }),
		inStatus(3, "p1-s2", { priority: "high", title: "High three" }),
		inStatus(4, "p1-s2", { priority: "none", title: "None four" }),
	];

	it("shows the matching tasks and the server's count in each section", async () => {
		const { db } = await renderApp("/w/acme/p/PUL/list?f=priority:high", {
			db: { tasks },
		});
		const todo = await section("Por hacer");
		expect(await within(todo).findByText("High one")).toBeInTheDocument();
		expect(within(todo).queryByText("Low two")).not.toBeInTheDocument();
		const headings = await screen.findAllByRole("heading", { level: 2 });
		await waitFor(() =>
			expect(headings.map((h) => h.textContent)).toEqual([
				"Por hacer 1",
				"En curso 1",
			]),
		);
		const first = inColumn(db, "p1-s1")[0] as unknown as {
			filter: unknown;
			sort: unknown;
		};
		expect(first.filter).toEqual({
			conditions: [{ field: "priority", op: "is", values: ["high"] }],
		});
		expect(first.sort).toEqual({ field: "rank", dir: "asc" });
	});

	it("takes the order from the address and ignores what it does not understand", async () => {
		const { db } = await renderApp(
			"/w/acme/p/PUL/list?sort=title.desc&f=nonsense",
			{
				db: { tasks },
			},
		);
		const todo = await section("Por hacer");
		await within(todo).findByText("High one");
		const rows = within(todo).getAllByRole("link");
		expect(rows.map((r) => r.textContent)).toEqual(["Low two", "High one"]);
		expect(inColumn(db, "p1-s1")[0]).toMatchObject({
			sort: { field: "title", dir: "desc" },
			filter: { conditions: [] },
		});
	});

	it("a task created while a filter is on shows up when it matches", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list?f=priority:high", {
			db: { tasks },
		});
		const todo = await section("Por hacer");
		await within(todo).findByText("High one");
		await user.click(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		await user.type(titleBox(dialog), "Another high");
		await user.click(
			within(dialog).getByRole("combobox", { name: "Prioridad" }),
		);
		await user.click(await screen.findByRole("option", { name: "Alta" }));
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		expect(await within(todo).findByText("Another high")).toBeInTheDocument();
		await screen.findByText("Mostrando 3 de 5");
	});

	it("the project's own empty state wins over the bar when it has no tasks at all", async () => {
		await renderApp("/w/acme/p/PUL/list");
		expect(await screen.findByText("Aún no hay tareas")).toBeInTheDocument();
		expect(
			screen.queryByRole("group", { name: "Filtros" }),
		).not.toBeInTheDocument();
	});
});

describe("guests", () => {
	it("see the list without the create button or the settings tab", async () => {
		await renderApp("/w/acme/p/PUL/list", {
			db: { ...asGuest, tasks: [inStatus(1, "p1-s1")] },
		});
		await screen.findByText("Task 1");
		const tabs = screen.getByRole("navigation", {
			name: "Secciones del proyecto",
		});
		expect(
			within(tabs).getByRole("link", { name: "Lista" }),
		).toBeInTheDocument();
		expect(
			within(tabs).queryByRole("link", { name: "Ajustes" }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Nueva tarea" }),
		).not.toBeInTheDocument();
	});

	it("members get both the button and the settings tab", async () => {
		await renderApp("/w/acme/p/PUL/list");
		const tabs = await screen.findByRole("navigation", {
			name: "Secciones del proyecto",
		});
		expect(within(tabs).getByRole("link", { name: "Ajustes" })).toHaveAttribute(
			"href",
			"/w/acme/p/PUL/settings",
		);
		expect(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		).toBeInTheDocument();
	});
});

describe("create task", () => {
	it("sends the chosen values and announces the new task, «Abrir» opening it in the sheet", async () => {
		const { db, user, path } = await renderApp("/w/acme/p/PUL/list", {
			db: { labels: [makeLabel()] },
		});
		await user.click(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		expect(titleBox(dialog)).toHaveFocus();
		await user.type(titleBox(dialog), "Try the flow");
		await user.click(within(dialog).getByRole("button", { name: "Markdown" }));
		await user.type(
			within(dialog).getByRole("textbox", { name: "Descripción" }),
			"With **detail**",
		);
		// The first "unstarted" status is the default.
		expect(
			within(dialog).getByRole("combobox", { name: "Estado" }),
		).toHaveTextContent("Por hacer");
		await user.click(
			within(dialog).getByRole("combobox", { name: "Prioridad" }),
		);
		await user.click(await screen.findByRole("option", { name: "Alta" }));
		await user.click(within(dialog).getByRole("button", { name: /Asignados/ }));
		const people = await screen.findByRole("dialog", { name: "Asignados" });
		await user.click(
			within(people).getByRole("checkbox", { name: "Ana Perez" }),
		);
		await user.keyboard("{Escape}");
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);

		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
		expect(db.calls.find((c) => c.path === "/tasks")?.body).toEqual({
			projectId: "p1",
			title: "Try the flow",
			description: "With **detail**",
			statusId: "p1-s1",
			priority: "high",
			type: "task",
			assigneeIds: ["u1"],
			labelIds: [],
		});
		// The list refreshes: the task and the new total show up.
		const todo = await section("Por hacer");
		expect(await within(todo).findByText("Try the flow")).toBeInTheDocument();
		expect(within(todo).getByRole("heading", { level: 2 })).toHaveTextContent(
			"Por hacer 1",
		);
		expect(screen.getByRole("button", { name: "Nueva tarea" })).toHaveFocus();
		const toast = await screen.findByText("PUL-1 creada");
		expect(toast).toBeInTheDocument();
		await user.click(await toastAction("Abrir"));
		expect(path()).toBe("/w/acme/p/PUL/list?peek=PUL-1");
		expect(
			await screen.findByRole("heading", { level: 2, name: "Try the flow" }),
		).toBeInTheDocument();
	});

	it("«Crear otra» keeps the sheet open with an empty title that has the focus", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/list");
		await user.click(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		const title = titleBox(dialog);
		await user.type(title, "First");
		const another = within(dialog).getByRole("checkbox", {
			name: "Crear otra",
		});
		await user.click(another);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		await waitFor(() =>
			expect(db.calls.filter((c) => c.path === "/tasks")).toHaveLength(1),
		);
		await waitFor(() => expect(title).toHaveValue(""));
		expect(title).toHaveFocus();
		expect(
			screen.getByRole("dialog", { name: "Nueva tarea" }),
		).toBeInTheDocument();
		// Unchecked, the next one closes the sheet.
		await user.click(another);
		await user.type(title, "Second{Enter}");
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
		expect(db.tasks.map((x) => x.title)).toEqual(["First", "Second"]);
	});

	it("asks for a title and shows the server's complaint without closing", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/list");
		await user.click(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		expect(
			await within(dialog).findByText("Este campo es obligatorio"),
		).toBeInTheDocument();
		expect(titleBox(dialog)).toHaveFocus();
		expect(db.calls.filter((c) => c.path === "/tasks")).toHaveLength(0);

		db.failures["POST /tasks"] = {
			status: 409,
			code: "conflict",
			message: "El proyecto está archivado",
		};
		await user.type(titleBox(dialog), "Algo");
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		expect(
			await within(dialog).findByText("El proyecto está archivado"),
		).toBeInTheDocument();
		expect(
			screen.getByRole("dialog", { name: "Nueva tarea" }),
		).toBeInTheDocument();
	});

	it("the create form's priority and status show their icons in the closed control", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list");
		await user.click(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		// The status's dot, painted with the status's color.
		const status = within(dialog).getByRole("combobox", { name: "Estado" });
		expect(status).toHaveTextContent("Por hacer");
		const dot = [...status.querySelectorAll<HTMLElement>("span")].find(
			(span) => span.style.getPropertyValue("--c") !== "",
		);
		expect(dot?.style.getPropertyValue("--c")).toMatch(/^var\(--color-/);
		// The priority's icon, besides the select's own chevron.
		const priority = within(dialog).getByRole("combobox", {
			name: "Prioridad",
		});
		expect(priority.querySelectorAll("svg")).toHaveLength(2);
		await user.click(priority);
		await user.click(await screen.findByRole("option", { name: "Alta" }));
		expect(priority).toHaveTextContent("Alta");
		expect(priority.querySelectorAll("svg")).toHaveLength(2);
	});

	it("offers only people who can work on the project as assignees", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: {
				users: [
					ana,
					beto,
					makeUser({
						id: "u3",
						name: "Gus Guest",
						email: "gus@example.com",
					}),
				],
				members: {
					w1: [
						makeMember(ana, "admin"),
						makeMember(beto, "member"),
						makeMember(
							makeUser({
								id: "u3",
								name: "Gus Guest",
								email: "gus@example.com",
							}),
							"guest",
						),
					],
				},
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		await user.click(within(dialog).getByRole("button", { name: /Asignados/ }));
		const people = await screen.findByRole("dialog", { name: "Asignados" });
		expect(
			within(people)
				.getAllByRole("checkbox")
				.map(
					(b) =>
						b.getAttribute("aria-label") ?? b.closest("label")?.textContent,
				),
		).toEqual(["Ana Perez", "Beto Ruiz"]);
	});
});

describe("create: fixes of the final wave", () => {
	it("locks the title while «Crear otra» is on its way, so typing is never erased", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/list", {
			db: { latency: 300 },
		});
		await user.click(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		const title = titleBox(dialog);
		await user.type(title, "First");
		await user.click(
			within(dialog).getByRole("checkbox", { name: "Crear otra" }),
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		expect(title).toHaveAttribute("readonly");
		await user.type(title, "extra");
		expect(title).toHaveValue("First");
		await waitFor(() => expect(title).toHaveValue(""));
		expect(title).not.toHaveAttribute("readonly");
		expect(db.tasks.map((x) => x.title)).toEqual(["First"]);
	});

	it("stops at 20 labels and says why", async () => {
		const many = Array.from({ length: 21 }, (_, i) =>
			makeLabel({
				id: `l${i}`,
				name: `Etiqueta ${String(i).padStart(2, "0")}`,
			}),
		);
		keepMoreDetailsOpen();
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: { labels: many },
		});
		await user.click(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		await user.click(within(dialog).getByRole("button", { name: /Etiquetas/ }));
		const picker = await screen.findByRole("dialog", { name: "Etiquetas" });
		const boxes = within(picker).getAllByRole("checkbox");
		expect(boxes).toHaveLength(21);
		for (const box of boxes.slice(0, 20)) await user.click(box);
		expect(boxes[20]).toBeDisabled();
		expect(within(picker).getByText(/Máximo 20 etiquetas/)).toBeInTheDocument();
		await user.click(boxes[0] as HTMLElement);
		expect(boxes[20]).toBeEnabled();
	});
});

describe("TaskChip and ProjectEditorOnly", () => {
	it("TaskChip shows the project badge, the ref and the title", () => {
		render(
			<MemoryRouter>
				<TaskChip
					task={{
						id: "t1",
						ref: "PUL-3",
						title: "Some task",
						statusCategory: "started",
						project: {
							id: "p1",
							key: "PUL",
							name: "Ocicat",
							color: "green",
							icon: "rocket",
						},
					}}
				/>
			</MemoryRouter>,
		);
		expect(screen.getByText("PUL-3")).toBeInTheDocument();
		expect(screen.getByText("Some task")).toBeInTheDocument();
		expect(screen.getByText("Ocicat")).toBeInTheDocument();
	});

	function renderGuarded(opts: {
		isGuest: boolean;
		archivedAt: number | null;
	}) {
		const project = {
			...makeProject({ archivedAt: opts.archivedAt }),
			statuses: [],
		};
		const shell = {
			workspace: { id: "w1", slug: "acme", name: "Acme", createdAt: 0 },
			isGuest: opts.isGuest,
		} as unknown as ShellValue;
		render(
			<ShellContext.Provider value={shell}>
				<MemoryRouter initialEntries={["/w/acme/p/PUL/settings"]}>
					<Routes>
						<Route path="/w/:ws/p/:key" element={<Outlet context={project} />}>
							<Route index element={<p>lista</p>} />
							<Route
								path="settings"
								element={
									<ProjectEditorOnly>
										<p>ajustes</p>
									</ProjectEditorOnly>
								}
							/>
						</Route>
					</Routes>
				</MemoryRouter>
			</ShellContext.Provider>,
		);
	}

	it("lets an editor through", () => {
		renderGuarded({ isGuest: false, archivedAt: null });
		expect(screen.getByText("ajustes")).toBeInTheDocument();
	});

	it("sends guests back to the task list", () => {
		renderGuarded({ isGuest: true, archivedAt: null });
		expect(screen.getByText("lista")).toBeInTheDocument();
	});

	it("sends people away from the settings of an archived project", () => {
		renderGuarded({ isGuest: false, archivedAt: 1 });
		expect(screen.getByText("lista")).toBeInTheDocument();
	});
});
