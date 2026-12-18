import type { LiveEvent } from "@ocicat/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
	makeField,
	makeLabel,
	makeMember,
	makeTask,
	makeTemplate,
	makeUser,
} from "../../testing/fixtures";
import { keepMoreDetailsOpen } from "../../testing/moreDetails";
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
	name: "Small improvement",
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
	document.getElementById("ocicat-live")?.remove();
});

// The description editor's chunk loads on demand; once, before the tests.
beforeAll(() => import("./editor/RichEditor"), 30_000);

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
						title: "Crashes on open",
						priority: "urgent",
						type: "bug",
						labelIds: ["l1"],
						assigneeIds: ["u2"],
						estimate: 5,
					}),
					makeTask({ number: 2, title: "Step one", parentId: "t1" }),
					makeTask({ number: 3, title: "Step two", parentId: "t1" }),
				],
				descriptions: { t1: "Closes by itself" },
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
		expect(name).toHaveValue("Crashes on open");
		await user.clear(name);
		await user.type(name, "Failure on open");
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		await waitFor(() => expect(db.templates).toHaveLength(1));
		expect(
			db.calls.find(
				(c) => c.method === "POST" && c.path === "/projects/p1/templates",
			)?.body,
		).toEqual({
			name: "Failure on open",
			body: {
				type: "bug",
				title: "Crashes on open",
				description: "Closes by itself",
				priority: "urgent",
				labelIds: ["l1"],
				assigneeIds: ["u2"],
				estimate: 5,
				fields: { f1: "o1" },
				subtasks: ["Step one", "Step two"],
			},
		});
		expect(
			await screen.findByText("Plantilla «Failure on open» guardada"),
		).toBeInTheDocument();
	});

	it("shows the server's message when the name is taken", async () => {
		const { user } = await open({
			templates: [makeTemplate({ name: "Crashes on open" })],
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

describe("templates in the create sheet", () => {
	const openDialog = async (db: Record<string, unknown> = {}) => {
		// The custom fields wait under «Más detalles».
		keepMoreDetailsOpen();
		const result = await renderApp("/w/acme/p/PUL/list", {
			db: {
				...people,
				labels: [bug],
				customFields: [client],
				templates: [crash, small],
				tasks: [makeTask({ number: 1, title: "Another" })],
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
		await user.click(await screen.findByRole("option", { name: "Bug report" }));
		expect(within(dialog).getByRole("textbox", { name: "Título" })).toHaveValue(
			"Error: ",
		);
		expect(
			within(dialog).getByRole("textbox", { name: "Descripción" }),
		).toHaveTextContent("Steps to reproduce");
		expect(
			within(dialog).getByRole("combobox", { name: "Prioridad" }),
		).toHaveTextContent("Alta");
		expect(
			within(dialog).getByRole("combobox", { name: "Client" }),
		).toHaveTextContent("Globex");
		expect(
			within(dialog).getByText("Se crearán 2 sub-tareas: Reproduce, Fix"),
		).toBeInTheDocument();
		// The person changes whatever they like.
		const title = within(dialog).getByRole("textbox", { name: "Título" });
		await user.type(title, "it crashes on open");
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		await waitFor(() => expect(calls(db)).toHaveLength(1));
		expect(calls(db)[0]?.body).toMatchObject({
			projectId: "p1",
			title: "Error: it crashes on open",
			description: "Steps to reproduce",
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
			).toEqual(["Reproduce", "Fix"]),
		);
	});

	it("«Crear otra» lets the template go, so the next task gets no second set of sub-tasks", async () => {
		const { user, db, dialog } = await openDialog();
		await user.click(
			await within(dialog).findByRole("combobox", { name: "Plantilla" }),
		);
		await user.click(await screen.findByRole("option", { name: "Bug report" }));
		const title = within(dialog).getByRole("textbox", { name: "Título" });
		await user.type(title, "one");
		await user.click(
			within(dialog).getByRole("checkbox", { name: "Crear otra" }),
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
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
			within(dialog).getByRole("combobox", { name: "Client" }),
		).toHaveTextContent("Globex");
		await user.type(title, "Error: two");
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		await waitFor(() => expect(calls(db)).toHaveLength(2));
		const second = calls(db)[1]?.body as Record<string, unknown>;
		expect(second).toMatchObject({
			title: "Error: two",
			description: "Steps to reproduce",
			fields: { f1: "o2" },
		});
		expect(second).not.toHaveProperty("templateId");
		await waitFor(() =>
			expect(
				db.tasks.filter((t) => t.parentId !== null).map((t) => t.title),
			).toEqual(["Reproduce", "Fix"]),
		);
	});

	it("says what was removed from the template", async () => {
		const { user, dialog } = await openDialog({
			templates: [makeTemplate({ body: { labelIds: ["l1", "l9"] } as never })],
		});
		await user.click(
			await within(dialog).findByRole("combobox", { name: "Plantilla" }),
		);
		await user.click(await screen.findByRole("option", { name: "Bug report" }));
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
		await user.click(await screen.findByRole("option", { name: "Bug report" }));
		await user.click(picker);
		await user.click(
			await screen.findByRole("option", { name: "Small improvement" }),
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
		await user.click(await screen.findByRole("option", { name: "Bug report" }));
		await user.type(
			within(dialog).getByRole("textbox", { name: "Título" }),
			"more",
		);
		await user.click(picker);
		await user.click(
			await screen.findByRole("option", { name: "Small improvement" }),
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
			"Error: more",
		);
		expect(picker).toHaveTextContent("Bug report");
		// Replacing it.
		await user.click(picker);
		await user.click(
			await screen.findByRole("option", { name: "Small improvement" }),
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
			await screen.findByRole("option", { name: "Bug report" }),
		).toBeInTheDocument();
	});
});
