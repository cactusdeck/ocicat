import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
	makeField,
	makeLabel,
	makeMember,
	makeTask,
	makeTemplate,
	makeUser,
} from "../../testing/fixtures";
import { renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const gus = makeUser({ id: "u3", name: "Gus Soto", email: "gus@example.com" });
const people = {
	users: [ana, beto, gus],
	members: {
		w1: [
			makeMember(ana, "admin"),
			makeMember(beto, "member"),
			makeMember(gus, "guest"),
		],
	},
};
const bug = makeLabel();
const client = makeField();
const crash = makeTemplate({
	body: {
		labelIds: ["l1"],
		assigneeIds: ["u2"],
		estimate: 3,
		fields: { f1: "o2" },
	} as never,
});
const small = makeTemplate({
	id: "tp2",
	name: "Mejora pequeña",
	body: {
		type: "task",
		title: "",
		description: "",
		priority: "low",
		labelIds: [],
		assigneeIds: [],
		estimate: null,
		fields: {},
		subtasks: [],
	},
});
const calls = (db: {
	calls: { method: string; path: string; body: unknown }[];
}) => db.calls.filter((c) => c.method === "POST" && c.path === "/tasks");

afterEach(() => {
	document.getElementById("pulso-live")?.remove();
});

describe("save a task as a template", () => {
	const open = (db: Record<string, unknown> = {}) =>
		renderApp("/w/acme/t/PUL-1", {
			db: {
				...people,
				labels: [bug],
				customFields: [client],
				tasks: [
					makeTask({
						number: 1,
						title: "Cae al abrir",
						priority: "urgent",
						type: "bug",
						labelIds: ["l1"],
						assigneeIds: ["u2"],
						estimate: 5,
					}),
					makeTask({ number: 2, title: "Paso uno", parentId: "t1" }),
					makeTask({ number: 3, title: "Paso dos", parentId: "t1" }),
				],
				descriptions: { t1: "Se cierra solo" },
				fieldValues: { t1: { f1: "o1" } },
				...db,
			},
		});

	it("copies type, title, description, priority, labels, people, estimate, fields and sub-task titles", async () => {
		const { user, db } = await open();
		await user.click(
			await screen.findByRole("button", { name: "Más acciones" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Guardar como plantilla" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "Guardar como plantilla",
		});
		const name = within(dialog).getByRole("textbox", {
			name: "Nombre de la plantilla",
		});
		expect(name).toHaveValue("Cae al abrir");
		await user.clear(name);
		await user.type(name, "Fallo al abrir");
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		await waitFor(() => expect(db.templates).toHaveLength(1));
		expect(
			db.calls.find(
				(c) => c.method === "POST" && c.path === "/projects/p1/templates",
			)?.body,
		).toEqual({
			name: "Fallo al abrir",
			body: {
				type: "bug",
				title: "Cae al abrir",
				description: "Se cierra solo",
				priority: "urgent",
				labelIds: ["l1"],
				assigneeIds: ["u2"],
				estimate: 5,
				fields: { f1: "o1" },
				subtasks: ["Paso uno", "Paso dos"],
			},
		});
		expect(
			await screen.findByText("Plantilla «Fallo al abrir» guardada"),
		).toBeInTheDocument();
	});

	it("shows the server's message when the name is taken", async () => {
		const { user } = await open({
			templates: [makeTemplate({ name: "Cae al abrir" })],
		});
		await user.click(
			await screen.findByRole("button", { name: "Más acciones" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Guardar como plantilla" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "Guardar como plantilla",
		});
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		expect(await within(dialog).findByRole("alert")).toHaveTextContent(
			"Ya existe una plantilla con ese nombre",
		);
	});

	it("is disabled for a guest", async () => {
		const { user } = await open({
			session: "u3",
			guestGrants: ["p1"],
			passwords: { u3: "x" },
		});
		await user.click(
			await screen.findByRole("button", { name: "Más acciones" }),
		);
		expect(
			await screen.findByRole("menuitem", { name: "Guardar como plantilla" }),
		).toHaveAttribute("aria-disabled", "true");
	});
});

describe("templates in the create dialog", () => {
	const openDialog = async (db: Record<string, unknown> = {}) => {
		const result = await renderApp("/w/acme/p/PUL/list", {
			db: {
				...people,
				labels: [bug],
				customFields: [client],
				templates: [crash, small],
				tasks: [makeTask({ number: 1, title: "Otra" })],
				...db,
			},
		});
		await result.user.click(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		return { ...result, dialog };
	};

	it("has no picker when the project has no templates", async () => {
		const { dialog } = await openDialog({ templates: [] });
		await within(dialog).findByRole("textbox", { name: "Título" });
		expect(
			within(dialog).queryByRole("combobox", { name: "Plantilla" }),
		).toBeNull();
	});

	it("fills the form from the template and creates the task with its sub-tasks", async () => {
		const { user, db, dialog } = await openDialog();
		await user.click(
			await within(dialog).findByRole("combobox", { name: "Plantilla" }),
		);
		await user.click(
			await screen.findByRole("option", { name: "Informe de error" }),
		);
		expect(within(dialog).getByRole("textbox", { name: "Título" })).toHaveValue(
			"Error: ",
		);
		expect(
			within(dialog).getByRole("textbox", { name: "Descripción" }),
		).toHaveValue("Pasos para reproducirlo");
		expect(
			within(dialog).getByRole("combobox", { name: "Prioridad" }),
		).toHaveTextContent("Alta");
		expect(
			within(dialog).getByRole("combobox", { name: "Cliente" }),
		).toHaveTextContent("Globex");
		expect(
			within(dialog).getByText("Se crearán 2 sub-tareas: Reproducir, Corregir"),
		).toBeInTheDocument();
		// The person changes whatever they like.
		const title = within(dialog).getByRole("textbox", { name: "Título" });
		await user.type(title, "se cae al abrir");
		await user.click(within(dialog).getByRole("button", { name: "Crear" }));
		await waitFor(() => expect(calls(db)).toHaveLength(1));
		expect(calls(db)[0]?.body).toMatchObject({
			projectId: "p1",
			title: "Error: se cae al abrir",
			description: "Pasos para reproducirlo",
			priority: "high",
			type: "task",
			labelIds: ["l1"],
			assigneeIds: ["u2"],
			estimate: 3,
			fields: { f1: "o2" },
			templateId: "tp1",
		});
		await waitFor(() =>
			expect(
				db.tasks.filter((t) => t.parentId !== null).map((t) => t.title),
			).toEqual(["Reproducir", "Corregir"]),
		);
	});

	it("'Crear y seguir' lets the template go, so the next task gets no second set of sub-tasks", async () => {
		const { user, db, dialog } = await openDialog();
		await user.click(
			await within(dialog).findByRole("combobox", { name: "Plantilla" }),
		);
		await user.click(
			await screen.findByRole("option", { name: "Informe de error" }),
		);
		const title = within(dialog).getByRole("textbox", { name: "Título" });
		await user.type(title, "uno");
		await user.click(
			within(dialog).getByRole("button", { name: "Crear y seguir" }),
		);
		await waitFor(() => expect(calls(db)).toHaveLength(1));
		await waitFor(() => expect(title).toHaveValue(""));
		// The picker says no template is applied any more, and no sub-tasks are announced.
		expect(
			within(dialog).getByRole("combobox", { name: "Plantilla" }),
		).toHaveTextContent("Sin plantilla");
		expect(within(dialog).queryByText(/Se crearán/)).toBeNull();
		// What the form shows stays, the template's field value included.
		expect(
			within(dialog).getByRole("combobox", { name: "Cliente" }),
		).toHaveTextContent("Globex");
		await user.type(title, "Error: dos");
		await user.click(within(dialog).getByRole("button", { name: "Crear" }));
		await waitFor(() => expect(calls(db)).toHaveLength(2));
		const second = calls(db)[1]?.body as Record<string, unknown>;
		expect(second).toMatchObject({
			title: "Error: dos",
			description: "Pasos para reproducirlo",
			fields: { f1: "o2" },
		});
		expect(second).not.toHaveProperty("templateId");
		await waitFor(() =>
			expect(
				db.tasks.filter((t) => t.parentId !== null).map((t) => t.title),
			).toEqual(["Reproducir", "Corregir"]),
		);
	});

	it("says what was removed from the template", async () => {
		const { user, dialog } = await openDialog({
			templates: [makeTemplate({ body: { labelIds: ["l1", "l9"] } as never })],
		});
		await user.click(
			await within(dialog).findByRole("combobox", { name: "Plantilla" }),
		);
		await user.click(
			await screen.findByRole("option", { name: "Informe de error" }),
		);
		expect(
			await within(dialog).findByText(
				"Se quitaron de la plantilla: una etiqueta que ya no existe.",
			),
		).toBeInTheDocument();
	});

	it("applies another template at once while nothing was changed", async () => {
		const { user, dialog } = await openDialog();
		const picker = await within(dialog).findByRole("combobox", {
			name: "Plantilla",
		});
		await user.click(picker);
		await user.click(
			await screen.findByRole("option", { name: "Informe de error" }),
		);
		await user.click(picker);
		await user.click(
			await screen.findByRole("option", { name: "Mejora pequeña" }),
		);
		expect(screen.queryByText("¿Cambiar de plantilla?")).toBeNull();
		expect(
			within(dialog).getByRole("combobox", { name: "Prioridad" }),
		).toHaveTextContent("Baja");
	});

	it("asks before replacing changes with another template", async () => {
		const { user, dialog } = await openDialog();
		const picker = await within(dialog).findByRole("combobox", {
			name: "Plantilla",
		});
		await user.click(picker);
		await user.click(
			await screen.findByRole("option", { name: "Informe de error" }),
		);
		await user.type(
			within(dialog).getByRole("textbox", { name: "Título" }),
			"más",
		);
		await user.click(picker);
		await user.click(
			await screen.findByRole("option", { name: "Mejora pequeña" }),
		);
		const confirm = await screen.findByRole("dialog", {
			name: "¿Cambiar de plantilla?",
		});
		// Keeping what was typed.
		await user.click(within(confirm).getByRole("button", { name: "Cancelar" }));
		await waitFor(() =>
			expect(screen.queryByText("¿Cambiar de plantilla?")).toBeNull(),
		);
		expect(within(dialog).getByRole("textbox", { name: "Título" })).toHaveValue(
			"Error: más",
		);
		expect(picker).toHaveTextContent("Informe de error");
		// Replacing it.
		await user.click(picker);
		await user.click(
			await screen.findByRole("option", { name: "Mejora pequeña" }),
		);
		await user.click(
			within(
				await screen.findByRole("dialog", { name: "¿Cambiar de plantilla?" }),
			).getByRole("button", { name: "Cambiar" }),
		);
		await waitFor(() =>
			expect(
				within(dialog).getByRole("textbox", { name: "Título" }),
			).toHaveValue(""),
		);
		expect(
			within(dialog).getByRole("combobox", { name: "Prioridad" }),
		).toHaveTextContent("Baja");
	});

	it("shows a template saved by someone else without reloading", async () => {
		const live = installRealtime();
		const { user, db, dialog } = await openDialog({ templates: [] });
		await within(dialog).findByRole("textbox", { name: "Título" });
		db.templates.push(makeTemplate());
		await act(async () => {
			while (live.open === 0) await new Promise((r) => setTimeout(r, 10));
			live.event({
				type: "project",
				op: "templates",
				workspaceId: "w1",
				projectId: "p1",
				actorId: "u2",
				at: Date.now(),
			} satisfies LiveEvent);
		});
		await user.click(
			await within(dialog).findByRole("combobox", { name: "Plantilla" }),
		);
		expect(
			await screen.findByRole("option", { name: "Informe de error" }),
		).toBeInTheDocument();
	});
});
