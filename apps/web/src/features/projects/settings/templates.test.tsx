import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	makeField,
	makeLabel,
	makeMember,
	makeTemplate,
	makeUser,
} from "../../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../../testing/render";

const ana = makeUser();
const gus = makeUser({ id: "u3", name: "Gus Soto", email: "gus@example.com" });
const asGuest = {
	users: [ana, gus],
	members: { w1: [makeMember(ana, "admin"), makeMember(gus, "guest")] },
	session: "u3",
	guestGrants: ["p1"],
	passwords: { u3: "x" },
};
const URL = "/w/acme/p/PUL/settings/templates";
const calls = (
	db: { calls: { method: string; path: string; body: unknown }[] },
	method: string,
	prefix: string,
) => db.calls.filter((c) => c.method === method && c.path.startsWith(prefix));

describe("project settings: Plantillas", () => {
	it("is a tab of the project settings and says when there are none", async () => {
		const { user, path } = await renderApp("/w/acme/p/PUL/settings");
		await user.click(await screen.findByRole("link", { name: "Plantillas" }));
		expect(path()).toBe(URL);
		expect(
			await screen.findByRole("heading", { level: 2, name: "Plantillas" }),
		).toBeInTheDocument();
		expect(
			await screen.findByText("Este proyecto aún no tiene plantillas."),
		).toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("lists the templates with their sub-task count", async () => {
		await renderApp(URL, { db: { templates: [makeTemplate()] } });
		const row = await screen.findByRole("listitem", {
			name: "Informe de error",
		});
		expect(within(row).getByText("2 sub-tareas")).toBeInTheDocument();
	});

	it("creates a template with the same form as a task plus its sub-tasks", async () => {
		const { user, db } = await renderApp(URL);
		await user.click(
			await screen.findByRole("button", { name: "Nueva plantilla" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "Nueva plantilla",
		});
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre de la plantilla" }),
			"Informe de error",
		);
		await user.type(
			within(dialog).getByRole("textbox", { name: "Título" }),
			"Error: ",
		);
		await user.click(
			within(dialog).getByRole("combobox", { name: "Prioridad" }),
		);
		await user.click(await screen.findByRole("option", { name: "Alta" }));
		await user.type(
			within(dialog).getByRole("textbox", { name: "Sub-tarea nueva" }),
			"Reproducir",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Añadir sub-tarea" }),
		);
		expect(
			within(dialog).getByRole("button", {
				name: "Quitar la sub-tarea Reproducir",
			}),
		).toBeInTheDocument();
		await user.click(
			within(dialog).getByRole("button", { name: "Guardar plantilla" }),
		);
		await waitFor(() => expect(db.templates).toHaveLength(1));
		expect(calls(db, "POST", "/projects/p1/templates")[0]?.body).toEqual({
			name: "Informe de error",
			body: {
				type: "task",
				title: "Error: ",
				description: "",
				priority: "high",
				labelIds: [],
				assigneeIds: [],
				estimate: null,
				fields: {},
				subtasks: ["Reproducir"],
			},
		});
		expect(
			await screen.findByRole("listitem", { name: "Informe de error" }),
		).toBeInTheDocument();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("shows the server's message when the name is taken", async () => {
		const { user } = await renderApp(URL, {
			db: { templates: [makeTemplate()] },
		});
		await user.click(
			await screen.findByRole("button", { name: "Nueva plantilla" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "Nueva plantilla",
		});
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre de la plantilla" }),
			"informe de ERROR",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Guardar plantilla" }),
		);
		expect(await within(dialog).findByRole("alert")).toHaveTextContent(
			"Ya existe una plantilla con ese nombre",
		);
	});

	it("edits a template: renames it, drops a sub-task", async () => {
		const { user, db } = await renderApp(URL, {
			db: { templates: [makeTemplate()] },
		});
		await user.click(
			await screen.findByRole("button", { name: "Editar Informe de error" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "Editar plantilla",
		});
		const name = within(dialog).getByRole("textbox", {
			name: "Nombre de la plantilla",
		});
		expect(name).toHaveValue("Informe de error");
		expect(within(dialog).getByRole("textbox", { name: "Título" })).toHaveValue(
			"Error: ",
		);
		await user.clear(name);
		await user.type(name, "Fallo");
		await user.click(
			within(dialog).getByRole("button", {
				name: "Quitar la sub-tarea Reproducir",
			}),
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Guardar plantilla" }),
		);
		await waitFor(() => expect(db.templates[0]?.name).toBe("Fallo"));
		const sent = calls(db, "PATCH", "/templates/tp1")[0]?.body as {
			name: string;
			body: { subtasks: string[]; title: string };
		};
		expect(sent.name).toBe("Fallo");
		expect(sent.body.subtasks).toEqual(["Corregir"]);
		expect(sent.body.title).toBe("Error: ");
	});

	it("deletes a template after confirming", async () => {
		const { user, db } = await renderApp(URL, {
			db: { templates: [makeTemplate()] },
		});
		await user.click(
			await screen.findByRole("button", { name: "Borrar Informe de error" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Borrar la plantilla Informe de error?",
		});
		await user.click(within(dialog).getByRole("button", { name: "Borrar" }));
		await waitFor(() => expect(db.templates).toHaveLength(0));
		expect(calls(db, "DELETE", "/templates/tp1")).toHaveLength(1);
		expect(
			await screen.findByText("Se borró la plantilla Informe de error"),
		).toBeInTheDocument();
	});

	it("says what was removed from a template whose label no longer exists", async () => {
		await renderApp(URL, {
			db: {
				labels: [makeLabel()],
				templates: [
					makeTemplate({ body: { labelIds: ["l1", "l9"] } as never }),
				],
			},
		});
		expect(
			await screen.findByText(
				"Se quitaron de la plantilla: una etiqueta que ya no existe.",
			),
		).toBeInTheDocument();
	});

	it("is read-only for a guest", async () => {
		const { user, db } = await renderApp(URL, {
			db: { ...asGuest, templates: [makeTemplate()] },
		});
		expect(
			await screen.findByRole("listitem", { name: "Informe de error" }),
		).toBeInTheDocument();
		expect(
			screen.getByText("Como invitado solo puedes ver las plantillas."),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Nueva plantilla" }),
		).toBeNull();
		expect(screen.queryByRole("button", { name: /^Editar / })).toBeNull();
		expect(screen.queryByRole("button", { name: /^Borrar / })).toBeNull();
		expect(calls(db, "POST", "")).toHaveLength(0);
		void user;
	});
});

describe("template form while the field list is not known", () => {
	const open = async (db: Record<string, unknown>) => {
		const result = await renderApp(URL, { db });
		await result.user.click(
			await screen.findByRole("button", { name: "Editar Informe de error" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "Editar plantilla",
		});
		return { ...result, dialog };
	};
	const save = async (
		user: Awaited<ReturnType<typeof renderApp>>["user"],
		dialog: HTMLElement,
		db: { calls: { method: string; path: string; body: unknown }[] },
	) => {
		await user.click(
			within(dialog).getByRole("button", { name: "Guardar plantilla" }),
		);
		await waitFor(() =>
			expect(calls(db, "PATCH", "/templates/tp1")).toHaveLength(1),
		);
		const sent = calls(db, "PATCH", "/templates/tp1")[0]?.body as
			| { body: { fields: unknown } }
			| undefined;
		return sent?.body.fields;
	};
	const withValue = makeTemplate({ body: { fields: { f1: "o1" } } as never });

	it("keeps the template's field values when the field list failed to load", async () => {
		const { user, db, dialog } = await open({
			customFields: [makeField()],
			templates: [withValue],
			failures: {
				"GET /projects/p1/fields": {
					status: 500,
					code: "internal",
					message: "Falló",
				},
			},
		});
		expect(await save(user, dialog, db)).toEqual({ f1: "o1" });
	});
});
