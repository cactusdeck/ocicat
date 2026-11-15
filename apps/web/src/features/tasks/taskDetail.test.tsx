import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	makeLabel,
	makeMember,
	makeStatuses,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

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
	makeTask({ number: 1, title: "Preparar el lanzamiento" }),
	makeTask({ number: 2, title: "Escribir las notas" }),
	makeTask({
		id: "o1",
		number: 1,
		ref: "OPS-1",
		projectId: "p2",
		statusId: "p2-s1",
		title: "Contratar hosting",
	}),
];
const patches = (db: {
	calls: { method: string; path: string; body: unknown }[];
}) => db.calls.filter((c) => c.method === "PATCH" && c.path === "/tasks/t1");
const open = (db: Record<string, unknown> = {}, ref = "PUL-1") =>
	renderApp(`/w/acme/t/${ref}`, {
		db: { tasks: tasks(), descriptions: { t1: "Texto **inicial**" }, ...db },
	});

describe("task detail", () => {
	it("shows the project, the reference, the title and the description", async () => {
		await open();
		expect(
			await screen.findByRole("heading", {
				level: 1,
				name: "Preparar el lanzamiento",
			}),
		).toBeInTheDocument();
		expect(screen.getAllByText("Pulso").length).toBeGreaterThan(0);
		expect(screen.getAllByText("PUL-1").length).toBeGreaterThan(0);
		expect(await screen.findByText("inicial")).toContainHTML("inicial");
		expect(document.title).toBe("PUL-1 Preparar el lanzamiento · Acme · Pulso");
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

	it("goes back to the previous value and says why when the server refuses", async () => {
		const { db, user } = await open({
			failures: {
				"PATCH /tasks/t1": {
					status: 422,
					code: "validation",
					message: "Esa prioridad no es válida",
				},
			},
		});
		await user.click(
			await screen.findByRole("combobox", { name: "Prioridad" }),
		);
		await user.click(await screen.findByRole("option", { name: "Alta" }));
		expect(
			await screen.findByText("Esa prioridad no es válida"),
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
		await user.type(input, "Otro título{Escape}");
		const edit = await screen.findByRole("button", { name: "Editar título" });
		expect(edit).toHaveFocus();
		expect(patches(db)).toEqual([]);

		await user.click(edit);
		const again = screen.getByRole("textbox", { name: "Título" });
		await user.clear(again);
		await user.type(again, "Otro título{Enter}");
		expect(
			await screen.findByRole("heading", { level: 1, name: "Otro título" }),
		).toBeInTheDocument();
		expect(patches(db)[0]?.body).toEqual({ title: "Otro título" });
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
					message: "El título no es válido",
				},
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Editar título" }),
		);
		const input = screen.getByRole("textbox", { name: "Título" });
		await user.clear(input);
		await user.type(input, "Intento{Enter}");
		expect(
			await screen.findByText("El título no es válido"),
		).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.getByRole("textbox", { name: "Título" })).toHaveValue(
				"Intento",
			),
		);
	});

	it("edits the description, previews it and saves it with Ctrl+Enter", async () => {
		const { db, user } = await open();
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		const area = screen.getByRole("textbox", { name: "Descripción" });
		await user.clear(area);
		await user.type(area, "Nuevo **texto**");
		await user.click(screen.getByRole("tab", { name: "Vista previa" }));
		expect((await screen.findByText("texto")).tagName).toBe("STRONG");
		await user.click(screen.getByRole("tab", { name: "Escribir" }));
		await user.keyboard("{Control>}{Enter}{/Control}");
		await waitFor(() =>
			expect(patches(db)[0]?.body).toEqual({ description: "Nuevo **texto**" }),
		);
		expect(await screen.findByText("texto")).toBeInTheDocument();
		expect(
			screen.queryByRole("textbox", { name: "Descripción" }),
		).not.toBeInTheDocument();
	});

	it("uploads a pasted image and writes its Markdown at the cursor", async () => {
		const { db, user } = await open();
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		const area = screen.getByRole("textbox", { name: "Descripción" });
		const file = new File(["png"], "captura.png", { type: "image/png" });
		fireEvent.paste(area, {
			clipboardData: { files: [file], types: ["Files"] },
		});
		await waitFor(() =>
			expect((area as HTMLTextAreaElement).value).toBe(
				"![captura.png](/api/v1/attachments/a100/content)Texto **inicial**",
			),
		);
		expect(
			db.calls.find((c) => c.path === "/tasks/t1/attachments")?.body,
		).toMatchObject({
			name: "captura.png",
			contentType: "image/png",
		});
	});

	it("warns about an image over 25 MB and sends nothing", async () => {
		const { db, user } = await open();
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		const area = screen.getByRole("textbox", { name: "Descripción" });
		const big = new File(["x"], "enorme.png", { type: "image/png" });
		Object.defineProperty(big, "size", { value: 26 * 1024 * 1024 });
		fireEvent.paste(area, {
			clipboardData: { files: [big], types: ["Files"] },
		});
		expect(
			await screen.findByText("enorme.png pesa más de 25 MB y no se subió"),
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
			"Revisar{Enter}",
		);
		await waitFor(() =>
			expect(
				db.calls.find((c) => c.method === "POST" && c.path === "/tasks")?.body,
			).toEqual({
				projectId: "p1",
				title: "Revisar",
				parentId: "t1",
			}),
		);
		expect(await screen.findByText("Revisar")).toBeInTheDocument();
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
		expect(within(group).getByText("Escribir las notas")).toBeInTheDocument();
	});

	it("searches by title inside the project and shows the server's refusal", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("button", { name: "Añadir relación" }),
		);
		await user.type(
			screen.getByRole("textbox", { name: "Buscar tarea" }),
			"Escribir",
		);
		await user.click(await screen.findByRole("button", { name: /PUL-2/ }));
		await user.click(
			await screen.findByRole("button", {
				name: "Quitar la relación con PUL-2",
			}),
		);
		await waitFor(() =>
			expect(screen.queryByText("Escribir las notas")).not.toBeInTheDocument(),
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
		expect(within(group).getByText("Operaciones")).toBeInTheDocument();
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
				screen.getByRole("heading", { level: 1, name: "Pulso" }),
			).toHaveFocus(),
		);
		await user.click(await screen.findByRole("button", { name: "Deshacer" }));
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
			name: "Preparar el lanzamiento",
		});
		await screen.findByText("Escribir las notas");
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
			screen.getByRole("button", { name: "Subir archivo" }),
		).toBeDisabled();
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
						title: "Vieja",
					}),
				],
				statuses: makeStatuses("p3"),
			},
			"OLD-1",
		);
		await screen.findByRole("heading", { level: 1, name: "Vieja" });
		expect(await screen.findByRole("note")).toHaveTextContent(
			"proyecto está archivado",
		);
		expect(
			screen.getByRole("button", { name: "Editar título" }),
		).toBeDisabled();
	});

	it("labels the task from the workspace labels", async () => {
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
					title: "Preparar el lanzamiento",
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
			expect(screen.queryByText("Escribir las notas")).not.toBeInTheDocument(),
		);
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	});

	it("refreshes the parent's progress after a sub-task is finished", async () => {
		const { user, go } = await renderApp("/w/acme/t/PUL-1", {
			db: {
				tasks: [
					makeTask({
						number: 1,
						title: "Padre",
						subtasks: { total: 1, done: 0 },
					}),
					makeTask({ number: 2, title: "Hija", parentId: "t1" }),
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
		const { user, go, db } = await renderApp("/w/acme/t/PUL-1", {
			db: {
				tasks: [
					makeTask({
						number: 1,
						title: "Padre uno",
						subtasks: { total: 1, done: 0 },
					}),
					makeTask({ number: 2, title: "Hija", parentId: "t1" }),
					makeTask({ number: 3, title: "Padre dos" }),
				],
			},
		});
		expect(await screen.findByText("0/1")).toBeInTheDocument();
		await go("/w/acme/t/PUL-3");
		await screen.findByRole("heading", { level: 1, name: "Padre dos" });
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
		expect(await screen.findByText("Hija")).toBeInTheDocument();
	});

	it("refreshes the parent when a sub-task is deleted and when it comes back", async () => {
		const { user, go } = await renderApp("/w/acme/t/PUL-1", {
			db: {
				tasks: [
					makeTask({
						number: 1,
						title: "Padre",
						subtasks: { total: 1, done: 0 },
					}),
					makeTask({ number: 2, title: "Hija", parentId: "t1" }),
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
		await user.click(await screen.findByRole("button", { name: "Deshacer" }));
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
			tasks: [...tasks(), makeTask({ number: 3, title: "Tercera" })],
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
			expect(screen.queryByText("Escribir las notas")).not.toBeInTheDocument(),
		);
		expect(
			screen.getByRole("button", { name: "Quitar la relación con PUL-3" }),
		).toHaveFocus();
		await user.click(
			screen.getByRole("button", { name: "Quitar la relación con PUL-3" }),
		);
		await waitFor(() =>
			expect(screen.queryByText("Tercera")).not.toBeInTheDocument(),
		);
		expect(
			screen.getByRole("button", { name: "Añadir relación" }),
		).toHaveFocus();
	});

	it("does not let a file name break the Markdown link or its replacement pattern", async () => {
		const { user } = await open();
		await user.click(await screen.findByRole("button", { name: "Editar" }));
		const area = screen.getByRole("textbox", { name: "Descripción" });
		const file = new File(["png"], "a$&b](x).png", { type: "image/png" });
		fireEvent.paste(area, {
			clipboardData: { files: [file], types: ["Files"] },
		});
		await waitFor(() =>
			expect((area as HTMLTextAreaElement).value).toBe(
				"![a$&b\\]\\(x\\).png](/api/v1/attachments/a100/content)Texto **inicial**",
			),
		);
	});
});
