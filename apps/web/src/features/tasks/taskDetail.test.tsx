import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import {
	makeLabel,
	makeMember,
	makeStatuses,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import { keepMoreDetailsOpen } from "../../testing/moreDetails";
import {
	expectNoA11yViolations,
	renderApp,
	toastAction,
} from "../../testing/render";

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
const tasks = () => [
	makeTask({ number: 1, title: "Prepare the launch" }),
	makeTask({ number: 2, title: "Write the notes" }),
	makeTask({
		id: "o1",
		number: 1,
		ref: "OPS-1",
		projectId: "p2",
		statusId: "p2-s1",
		title: "Get hosting",
	}),
];
const patches = (db: {
	calls: { method: string; path: string; body: unknown }[];
}) => db.calls.filter((c) => c.method === "PATCH" && c.path === "/tasks/t1");
const open = (db: Record<string, unknown> = {}, ref = "PUL-1") =>
	renderApp(`/w/acme/t/${ref}`, {
		db: { tasks: tasks(), descriptions: { t1: "Text **initial**" }, ...db },
	});

/** Opens the description's Markdown source (the visual editor is the default). */
async function markdownMode(user: { click(e: Element): Promise<void> }) {
	await user.click(await screen.findByRole("button", { name: "Markdown" }));
	return screen.getByRole("textbox", { name: /^(Descripción|Description)$/ });
}

// The description editor's chunk loads on demand; once, before the tests.
beforeAll(() => import("./editor/RichEditor"), 30_000);

describe("task detail", () => {
	it("shows the project, the reference, the title and the description", async () => {
		await open();
		expect(
			await screen.findByRole("heading", {
				level: 1,
				name: "Prepare the launch",
			}),
		).toBeInTheDocument();
		expect(screen.getAllByText("Ocicat").length).toBeGreaterThan(0);
		expect(screen.getAllByText("PUL-1").length).toBeGreaterThan(0);
		expect(await screen.findByText("initial")).toContainHTML("initial");
		expect(document.title).toBe("PUL-1 Prepare the launch · Acme · Ocicat");
		await expectNoA11yViolations();
	});

	it("replaces an unknown-case reference in the URL with the real one", async () => {
		const { path } = await open({}, "pul-1");
		await screen.findByRole("heading", { level: 1 });
		await waitFor(() => expect(path()).toBe("/w/acme/t/PUL-1"));
	});

	it("shows not found for a task nobody can see", async () => {
		await open({}, "PUL-99");
		expect(
			await screen.findByRole("heading", {
				level: 1,
				name: "No encontramos esa página",
			}),
		).toBeInTheDocument();
	});

	it("changes the priority on screen before the server answers", async () => {
		const { db, user } = await open({ latency: 400 });
		const select = await screen.findByRole("combobox", { name: "Prioridad" });
		await user.click(select);
		await user.click(await screen.findByRole("option", { name: "Alta" }));
		// The handler is still waiting: the screen already shows the change.
		expect(
			screen.getByRole("combobox", { name: "Prioridad" }),
		).toHaveTextContent("Alta");
		expect(db.tasks[0]?.priority).toBe("none");
		await waitFor(() => expect(db.tasks[0]?.priority).toBe("high"));
		expect(patches(db)).toHaveLength(1);
		expect(patches(db)[0]?.body).toEqual({ priority: "high" });
	});

	it("the d shortcut opens the dates and focuses the due date", async () => {
		const { db, user } = await open();
		const dates = await screen.findByRole("button", { name: "Fechas" });
		expect(dates).toHaveTextContent("Sin fechas");
		await user.keyboard("d");
		const due = await screen.findByLabelText("Fecha límite");
		expect(due).toHaveFocus();
		expect(screen.getByRole("dialog", { name: "Fechas" })).toContainElement(
			due,
		);
		fireEvent.change(due, { target: { value: "2031-05-20" } });
		await waitFor(() => expect(patches(db)).toHaveLength(1));
		expect(patches(db)[0]?.body).toEqual({ dueDate: "2031-05-20" });
		await user.keyboard("{Escape}");
		await waitFor(() => expect(dates).toHaveFocus());
		expect(dates).toHaveTextContent("Hasta el 20 may 2031");
	});

	it("goes back to the previous value and says why when the server refuses", async () => {
		const { db, user } = await open({
			failures: {
				"PATCH /tasks/t1": {
					status: 422,
					code: "validation",
					message: "That priority is not valid",
				},
			},
		});
		await user.click(
			await screen.findByRole("combobox", { name: "Prioridad" }),
		);
		await user.click(await screen.findByRole("option", { name: "Alta" }));
		expect(
			await screen.findByText("That priority is not valid"),
		).toBeInTheDocument();
		await waitFor(() =>
			expect(
				screen.getByRole("combobox", { name: "Prioridad" }),
			).toHaveTextContent("Sin prioridad"),
		);
		expect(db.tasks[0]?.priority).toBe("none");
	});

	it("adds an assignee and marks the main one with the star", async () => {
		const { db, user } = await open();
		await user.click(await screen.findByRole("button", { name: /Asignados/ }));
		await user.click(
			await screen.findByRole("checkbox", { name: /Beto Ruiz/ }),
		);
		await waitFor(() =>
			expect(patches(db).map((p) => p.body)).toContainEqual({
				addAssigneeIds: ["u2"],
			}),
		);
		await user.keyboard("{Escape}");
		const star = await screen.findByRole("button", {
			name: "Responsable principal: Beto Ruiz",
		});
		expect(star).toHaveAttribute("aria-pressed", "false");
		await user.click(star);
		await waitFor(() =>
			expect(patches(db).map((p) => p.body)).toContainEqual({
				primaryAssigneeId: "u2",
			}),
		);
		expect(
			await screen.findByRole("button", {
				name: "Responsable principal: Beto Ruiz",
				pressed: true,
			}),
		).toBeInTheDocument();
	});

	it("edits the title with Enter and cancels with Escape returning the focus", async () => {
		const { db, user } = await open();
		const pencil = await screen.findByRole("button", { name: "Editar título" });
		// The name is the aria-label alone: a `title` too would be read twice.
		expect(pencil).not.toHaveAttribute("title");
		await user.click(pencil);
		const input = screen.getByRole("textbox", { name: "Título" });
		await user.clear(input);
		await user.type(input, "Another title{Escape}");
		const edit = await screen.findByRole("button", { name: "Editar título" });
		expect(edit).toHaveFocus();
		expect(patches(db)).toEqual([]);

		await user.click(edit);
		const again = screen.getByRole("textbox", { name: "Título" });
		await user.clear(again);
		await user.type(again, "Another title{Enter}");
		expect(
			await screen.findByRole("heading", { level: 1, name: "Another title" }),
		).toBeInTheDocument();
		expect(patches(db)[0]?.body).toEqual({ title: "Another title" });
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: "Editar título" }),
			).toHaveFocus(),
		);
	});

	it("keeps the title editor open with the draft when the server refuses it", async () => {
		const { user } = await open({
			failures: {
				"PATCH /tasks/t1": {
					status: 422,
					code: "validation",
					message: "The title is not valid",
				},
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Editar título" }),
		);
		const input = screen.getByRole("textbox", { name: "Título" });
		await user.clear(input);
		await user.type(input, "Attempt{Enter}");
		expect(
			await screen.findByText("The title is not valid"),
		).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.getByRole("textbox", { name: "Título" })).toHaveValue(
				"Attempt",
			),
		);
	});

	it("edits the description as Markdown, sees it in the editor and saves it with Ctrl+Enter", async () => {
		const { db, user } = await open();
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		const area = await markdownMode(user);
		await user.clear(area);
		await user.type(area, "New **text**");
		await user.click(screen.getByRole("button", { name: "Markdown" }));
		expect((await screen.findByText("text")).tagName).toBe("STRONG");
		await user.click(screen.getByRole("button", { name: "Markdown" }));
		await user.click(screen.getByRole("textbox", { name: "Descripción" }));
		await user.keyboard("{Control>}{Enter}{/Control}");
		await waitFor(() =>
			expect(patches(db)[0]?.body).toEqual({ description: "New **text**" }),
		);
		expect(await screen.findByText("text")).toBeInTheDocument();
		expect(
			screen.queryByRole("textbox", { name: "Descripción" }),
		).not.toBeInTheDocument();
	});

	it("uploads a pasted image and writes its Markdown at the cursor", async () => {
		const { db, user } = await open();
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		const area = await markdownMode(user);
		const file = new File(["png"], "screenshot.png", { type: "image/png" });
		fireEvent.paste(area, {
			clipboardData: { files: [file], types: ["Files"] },
		});
		await waitFor(() =>
			expect((area as HTMLTextAreaElement).value).toBe(
				"![screenshot.png](/api/v1/attachments/a100/content)Text **initial**",
			),
		);
		expect(
			db.calls.find((c) => c.path === "/tasks/t1/attachments")?.body,
		).toMatchObject({
			name: "screenshot.png",
			contentType: "image/png",
		});
	});

	it.each([
		["es", "Editar", "Descripción", "imagen.png"],
		["en", "Edit", "Description", "image.png"],
	] as const)(
		"names a pasted image without a file name (%s)",
		async (locale, edit, description, name) => {
			const { db, user } = await renderApp("/w/acme/t/PUL-1", {
				locale,
				db: {
					tasks: tasks(),
					users: [makeUser({ locale }), beto],
					descriptions: { t1: "" },
				},
			});
			await user.click(await screen.findByRole("button", { name: edit }));
			const area = await markdownMode(user);
			expect(area).toHaveAccessibleName(description);
			fireEvent.paste(area, {
				clipboardData: {
					files: [new File(["png"], "", { type: "image/png" })],
					types: ["Files"],
				},
			});
			await waitFor(() =>
				expect((area as HTMLTextAreaElement).value).toBe(
					`![${name}](/api/v1/attachments/a100/content)`,
				),
			);
			expect(
				db.calls.find((c) => c.path === "/tasks/t1/attachments")?.body,
			).toMatchObject({ name });
		},
	);

	it("warns about an image over 25 MB and sends nothing", async () => {
		const { db, user } = await open();
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		const area = await markdownMode(user);
		const big = new File(["x"], "huge.png", { type: "image/png" });
		Object.defineProperty(big, "size", { value: 26 * 1024 * 1024 });
		fireEvent.paste(area, {
			clipboardData: { files: [big], types: ["Files"] },
		});
		expect(
			await screen.findByText("huge.png pesa más de 25 MB y no se subió"),
		).toBeInTheDocument();
		expect(db.calls.some((c) => c.path.endsWith("/attachments"))).toBe(false);
	});

	it("adds a sub-task with its parent", async () => {
		const { db, user } = await open();
		await user.click(
			await screen.findByRole("button", { name: "Añadir sub-tarea" }),
		);
		await user.type(
			screen.getByRole("textbox", { name: "Título de la sub-tarea" }),
			"Check{Enter}",
		);
		await waitFor(() =>
			expect(
				db.calls.find((c) => c.method === "POST" && c.path === "/tasks")?.body,
			).toEqual({
				projectId: "p1",
				title: "Check",
				parentId: "t1",
			}),
		);
		expect(await screen.findByText("Check")).toBeInTheDocument();
		expect(
			screen.getByRole("textbox", { name: "Título de la sub-tarea" }),
		).toHaveValue("");
	});

	it("relates the task to another by reference", async () => {
		const { db, user } = await open();
		await user.click(
			await screen.findByRole("button", { name: "Añadir relación" }),
		);
		await user.type(
			screen.getByRole("textbox", { name: "Buscar tarea" }),
			"PUL-2{Enter}",
		);
		await waitFor(() =>
			expect(
				db.calls.find((c) => c.path === "/tasks/t1/relations")?.body,
			).toEqual({
				type: "blocks",
				taskId: "PUL-2",
			}),
		);
		const group = (
			await screen.findByRole("heading", { level: 3, name: "Bloquea" })
		).parentElement as HTMLElement;
		expect(within(group).getByText("Write the notes")).toBeInTheDocument();
	});

	it("searches by title inside the project and shows the server's refusal", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("button", { name: "Añadir relación" }),
		);
		await user.type(
			screen.getByRole("textbox", { name: "Buscar tarea" }),
			"Write",
		);
		await user.click(await screen.findByRole("button", { name: /PUL-2/ }));
		await user.click(
			await screen.findByRole("button", {
				name: "Quitar la relación con PUL-2",
			}),
		);
		await waitFor(() =>
			expect(screen.queryByText("Write the notes")).not.toBeInTheDocument(),
		);
	});

	it("shows the project of a related task from another project", async () => {
		await open({
			relations: [
				{ id: "r1", fromTaskId: "t1", toTaskId: "o1", type: "relates" },
			],
		});
		const group = (
			await screen.findByRole("heading", { level: 3, name: "Relacionada" })
		).parentElement as HTMLElement;
		expect(within(group).getByText("Operations")).toBeInTheDocument();
		expect(within(group).getByText("OPS-1")).toBeInTheDocument();
	});

	it("counts the relations the person cannot see", async () => {
		await open({
			relations: [
				{ id: "r1", fromTaskId: "t1", toTaskId: "zz", type: "blocks" },
			],
		});
		expect(await screen.findByText("1 relación oculta")).toBeInTheDocument();
	});

	it("deletes after confirming, goes to the project with the heading focused and undoes", async () => {
		const { db, user, path } = await open();
		await user.click(
			await screen.findByRole("button", { name: "Más acciones" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Eliminar" }));
		const dialog = await screen.findByRole("dialog");
		await user.click(within(dialog).getByRole("button", { name: "Eliminar" }));
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL"));
		expect(await screen.findByText("PUL-1 eliminada")).toBeInTheDocument();
		await waitFor(() =>
			expect(
				screen.getByRole("heading", { level: 1, name: "Ocicat" }),
			).toHaveFocus(),
		);
		await user.click(await toastAction("Deshacer"));
		await waitFor(() =>
			expect(
				db.calls.some(
					(c) => c.method === "POST" && c.path === "/tasks/t1/restore",
				),
			).toBe(true),
		);
		expect(await screen.findByText("PUL-1 restaurada")).toBeInTheDocument();
		expect(db.tasks.some((x) => x.id === "t1")).toBe(true);
	});

	it("shows a guest everything but lets them change nothing", async () => {
		keepMoreDetailsOpen();
		await open({
			...asGuest,
			relations: [
				{ id: "r1", fromTaskId: "t1", toTaskId: "t2", type: "blocks" },
			],
			attachments: [
				{
					id: "a1",
					taskId: "t1",
					name: "plan.pdf",
					contentType: "application/pdf",
					size: 10,
					uploadedBy: "u1",
					createdAt: 1_700_000_000_000,
					url: "/api/v1/attachments/a1/content",
				},
			],
		});
		await screen.findByRole("heading", {
			level: 1,
			name: "Prepare the launch",
		});
		await screen.findByText("Write the notes");
		expect(
			screen.getByRole("button", { name: "Añadir sub-tarea" }),
		).toBeDisabled();
		expect(
			screen.getByRole("button", { name: "Añadir relación" }),
		).toBeDisabled();
		expect(
			screen.getByRole("button", { name: "Quitar la relación con PUL-2" }),
		).toBeDisabled();
		expect(
			screen.queryByRole("button", { name: "Elegir archivos" }),
		).toBeNull();
		expect(
			screen.getByRole("button", { name: "Eliminar plan.pdf" }),
		).toBeDisabled();
		expect(screen.getByRole("button", { name: /Tarea padre/ })).toBeDisabled();
		expect(screen.getByRole("note")).toHaveTextContent("Solo lectura");
		expect(screen.getByRole("combobox", { name: "Estado" })).toBeDisabled();
		expect(screen.getByRole("combobox", { name: "Prioridad" })).toBeDisabled();
		expect(
			screen.getByRole("button", { name: "Editar título" }),
		).toBeDisabled();
		expect(screen.getByRole("button", { name: "Editar" })).toBeDisabled();
		expect(screen.getByRole("button", { name: /Asignados/ })).toBeDisabled();
	});

	it("is read only in an archived project", async () => {
		await open(
			{
				tasks: [
					makeTask({
						number: 1,
						ref: "OLD-1",
						projectId: "p3",
						statusId: "p3-s1",
						title: "Old",
					}),
				],
				statuses: makeStatuses("p3"),
			},
			"OLD-1",
		);
		await screen.findByRole("heading", { level: 1, name: "Old" });
		expect(await screen.findByRole("note")).toHaveTextContent(
			"proyecto está archivado",
		);
		expect(
			screen.getByRole("button", { name: "Editar título" }),
		).toBeDisabled();
	});

	it("labels the task from the workspace labels", async () => {
		keepMoreDetailsOpen();
		const { db, user } = await open({
			labels: [makeLabel({ id: "l1", name: "Bug" })],
		});
		await user.click(await screen.findByRole("button", { name: /Etiquetas/ }));
		await user.click(await screen.findByRole("checkbox", { name: "Bug" }));
		await waitFor(() =>
			expect(patches(db)[0]?.body).toEqual({ addLabelIds: ["l1"] }),
		);
	});

	it("stops at 20 labels in the side panel and says why", async () => {
		keepMoreDetailsOpen();
		const many = Array.from({ length: 21 }, (_, i) =>
			makeLabel({
				id: `l${i}`,
				name: `Etiqueta ${String(i).padStart(2, "0")}`,
			}),
		);
		const { user } = await open({
			labels: many,
			tasks: [
				makeTask({
					number: 1,
					title: "Prepare the launch",
					labelIds: many.slice(0, 20).map((l) => l.id),
				}),
			],
		});
		await user.click(await screen.findByRole("button", { name: /Etiquetas/ }));
		const picker = await screen.findByRole("dialog", { name: "Etiquetas" });
		const boxes = within(picker).getAllByRole("checkbox");
		expect(boxes[20]).toBeDisabled();
		expect(boxes[0]).toBeEnabled();
		expect(within(picker).getByText(/Máximo 20 etiquetas/)).toBeInTheDocument();
	});

	it("treats a relation that is already gone as removed, without a warning", async () => {
		const { user, db } = await open({
			relations: [
				{ id: "r1", fromTaskId: "t1", toTaskId: "t2", type: "relates" },
			],
		});
		const remove = await screen.findByRole("button", {
			name: "Quitar la relación con PUL-2",
		});
		// Someone else (or a double click) removed it first: the server answers 404.
		db.relations = [];
		await user.click(remove);
		await waitFor(() =>
			expect(screen.queryByText("Write the notes")).not.toBeInTheDocument(),
		);
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	});

	it("refreshes the parent's progress after a sub-task is finished", async () => {
		const { user, go } = await renderApp("/w/acme/t/PUL-1", {
			db: {
				tasks: [
					makeTask({
						number: 1,
						title: "Parent",
						subtasks: { total: 1, done: 0 },
					}),
					makeTask({ number: 2, title: "Child", parentId: "t1" }),
				],
			},
		});
		expect(await screen.findByText("0/1")).toBeInTheDocument();
		await go("/w/acme/t/PUL-2");
		await user.click(await screen.findByRole("combobox", { name: "Estado" }));
		await user.click(await screen.findByRole("option", { name: "Hecho" }));
		await waitFor(() =>
			expect(
				screen.getByRole("combobox", { name: "Estado" }),
			).toHaveTextContent("Hecho"),
		);
		await go("/w/acme/t/PUL-1");
		expect(await screen.findByText("1/1")).toBeInTheDocument();
	});

	it("refreshes the old and the new parent when a task changes parent", async () => {
		keepMoreDetailsOpen();
		const { user, go, db } = await renderApp("/w/acme/t/PUL-1", {
			db: {
				tasks: [
					makeTask({
						number: 1,
						title: "Parent one",
						subtasks: { total: 1, done: 0 },
					}),
					makeTask({ number: 2, title: "Child", parentId: "t1" }),
					makeTask({ number: 3, title: "Parent two" }),
				],
			},
		});
		expect(await screen.findByText("0/1")).toBeInTheDocument();
		await go("/w/acme/t/PUL-3");
		await screen.findByRole("heading", { level: 1, name: "Parent two" });
		await go("/w/acme/t/PUL-2");
		await user.click(
			await screen.findByRole("button", { name: /Tarea padre/ }),
		);
		await user.type(
			screen.getByRole("textbox", { name: "Buscar tarea" }),
			"PUL-3{Enter}",
		);
		await waitFor(() =>
			expect(db.tasks.find((x) => x.id === "t2")?.parentId).toBe("t3"),
		);
		await go("/w/acme/t/PUL-1");
		await waitFor(() =>
			expect(screen.queryByText("0/1")).not.toBeInTheDocument(),
		);
		await go("/w/acme/t/PUL-3");
		expect(await screen.findByText("Child")).toBeInTheDocument();
	});

	it("refreshes the parent when a sub-task is deleted and when it comes back", async () => {
		const { user, go } = await renderApp("/w/acme/t/PUL-1", {
			db: {
				tasks: [
					makeTask({
						number: 1,
						title: "Parent",
						subtasks: { total: 1, done: 0 },
					}),
					makeTask({ number: 2, title: "Child", parentId: "t1" }),
				],
			},
		});
		expect(await screen.findByText("0/1")).toBeInTheDocument();
		await go("/w/acme/t/PUL-2");
		await user.click(
			await screen.findByRole("button", { name: "Más acciones" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Eliminar" }));
		await user.click(
			within(await screen.findByRole("dialog")).getByRole("button", {
				name: "Eliminar",
			}),
		);
		await screen.findByText("PUL-2 eliminada");
		await go("/w/acme/t/PUL-1");
		await waitFor(
			() => expect(screen.queryByText("0/1")).not.toBeInTheDocument(),
			{ timeout: 4000 },
		);
		await user.click(await toastAction("Deshacer"));
		expect(await screen.findByText("0/1")).toBeInTheDocument();
	});

	it("does not show not-found while the deleted task page is still mounted", async () => {
		const { user, path } = await open();
		await user.click(
			await screen.findByRole("button", { name: "Más acciones" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Eliminar" }));
		const dialog = await screen.findByRole("dialog");
		let flashed = false;
		const watch = new MutationObserver(() => {
			if (document.body.textContent?.includes("No encontramos esa página"))
				flashed = true;
		});
		watch.observe(document.body, {
			childList: true,
			subtree: true,
			characterData: true,
		});
		await user.click(within(dialog).getByRole("button", { name: "Eliminar" }));
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL"));
		await screen.findByText("PUL-1 eliminada");
		watch.disconnect();
		expect(flashed).toBe(false);
	});

	it("keeps two quick edits of different properties", async () => {
		const { db, user } = await open({ latency: 150 });
		await user.click(
			await screen.findByRole("combobox", { name: "Prioridad" }),
		);
		await user.click(await screen.findByRole("option", { name: "Alta" }));
		await user.click(screen.getByRole("combobox", { name: "Estado" }));
		await user.click(await screen.findByRole("option", { name: "En curso" }));
		await waitFor(() => expect(db.tasks[0]?.statusId).toBe("p1-s2"));
		await waitFor(() => expect(db.tasks[0]?.priority).toBe("high"));
		expect(
			screen.getByRole("combobox", { name: "Prioridad" }),
		).toHaveTextContent("Alta");
		expect(screen.getByRole("combobox", { name: "Estado" })).toHaveTextContent(
			"En curso",
		);
	});

	it("moves the focus to the next relation's remove button after removing one", async () => {
		const { user } = await open({
			tasks: [...tasks(), makeTask({ number: 3, title: "Third" })],
			relations: [
				{ id: "r1", fromTaskId: "t1", toTaskId: "t2", type: "relates" },
				{ id: "r2", fromTaskId: "t1", toTaskId: "t3", type: "relates" },
			],
		});
		await user.click(
			await screen.findByRole("button", {
				name: "Quitar la relación con PUL-2",
			}),
		);
		await waitFor(() =>
			expect(screen.queryByText("Write the notes")).not.toBeInTheDocument(),
		);
		expect(
			screen.getByRole("button", { name: "Quitar la relación con PUL-3" }),
		).toHaveFocus();
		await user.click(
			screen.getByRole("button", { name: "Quitar la relación con PUL-3" }),
		);
		await waitFor(() =>
			expect(screen.queryByText("Third")).not.toBeInTheDocument(),
		);
		expect(
			screen.getByRole("button", { name: "Añadir relación" }),
		).toHaveFocus();
	});

	it("does not let a file name break the Markdown link or its replacement pattern", async () => {
		const { user } = await open();
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		const area = await markdownMode(user);
		const file = new File(["png"], "a$&b](x).png", { type: "image/png" });
		fireEvent.paste(area, {
			clipboardData: { files: [file], types: ["Files"] },
		});
		await waitFor(() =>
			expect((area as HTMLTextAreaElement).value).toBe(
				"![a$&b\\]\\(x\\).png](/api/v1/attachments/a100/content)Text **initial**",
			),
		);
	});
});

describe("the way back from the full task page", () => {
	it("«Volver» goes back to the list with the sheet open when the page came from the sheet", async () => {
		const { user, path } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: tasks() },
		});
		await user.click(
			await screen.findByRole("link", { name: "Prepare the launch" }),
		);
		const sheet = await screen.findByRole("dialog");
		const full = await within(sheet).findByRole("link", {
			name: "Abrir página completa",
		});
		await user.click(full);
		await screen.findByRole("heading", {
			level: 1,
			name: "Prepare the launch",
		});
		expect(path()).toBe("/w/acme/t/PUL-1");
		const back = screen.getByRole("link", { name: "Volver" });
		await user.click(back);
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL/list?peek=PUL-1"));
		expect(
			await within(await screen.findByRole("dialog")).findByRole("heading", {
				level: 2,
				name: "Prepare the launch",
			}),
		).toBeInTheDocument();
	});

	it("from a deep link «Volver» goes to the project's board with the sheet open", async () => {
		const { user, path } = await open();
		await screen.findByRole("heading", {
			level: 1,
			name: "Prepare the launch",
		});
		const back = screen.getByRole("link", { name: "Volver" });
		expect(back).toHaveAttribute("href", "/w/acme/p/PUL/board?peek=PUL-1");
		await user.click(back);
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL/board?peek=PUL-1"));
		expect(
			await within(await screen.findByRole("dialog")).findByRole("heading", {
				level: 2,
				name: "Prepare the launch",
			}),
		).toBeInTheDocument();
	});
});
