import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	makeMember,
	makeTask,
	makeTemplate,
	makeUser,
} from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { rightsOf } from "./useProjectRights";

/**
 * A module's policy may give a member less than Community does in a project (`rights`): the
 * pages then offer only what the server would accept. Beto (u2) is a member of the workspace.
 */
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const tasks = () => [
	makeTask({ number: 1, title: "Preparar el lanzamiento" }),
	makeTask({ number: 2, title: "Escribir las notas" }),
];
const cannotWrite = {
	session: "u2",
	tasks: tasks(),
	policyDenies: { p1: ["project.write" as const] },
};
const cannotManage = {
	session: "u2",
	tasks: tasks(),
	policyDenies: { p1: ["project.manage" as const] },
};
const projectTabs = () =>
	screen.findByRole("navigation", { name: "Secciones del proyecto" });

describe("a member the project's rights let only read and comment", () => {
	it("gets a board nobody can drag and no Nueva tarea", async () => {
		await renderApp("/w/acme/p/PUL/board", { db: cannotWrite });
		await screen.findByText("Preparar el lanzamiento");
		expect(document.querySelector("[aria-roledescription]")).toBeNull();
		expect(screen.queryByRole("button", { name: /^Mover/ })).toBeNull();
		expect(screen.queryByRole("button", { name: "Nueva tarea" })).toBeNull();
	});

	it("gets a list with no Nueva tarea and no Mover", async () => {
		await renderApp("/w/acme/p/PUL/list", { db: cannotWrite });
		await screen.findByText("Preparar el lanzamiento");
		expect(screen.queryByRole("button", { name: "Nueva tarea" })).toBeNull();
		expect(screen.queryByRole("button", { name: /^Mover/ })).toBeNull();
	});

	it("reads a task whose properties do not change, and may still comment", async () => {
		await renderApp("/w/acme/t/PUL-1", { db: cannotWrite });
		await screen.findByRole("heading", {
			level: 1,
			name: "Preparar el lanzamiento",
		});
		expect(
			await screen.findByRole("combobox", { name: "Estado" }),
		).toBeDisabled();
		expect(screen.getByRole("combobox", { name: "Prioridad" })).toBeDisabled();
		expect(
			screen.getByRole("button", { name: "Editar título" }),
		).toBeDisabled();
		expect(screen.getByRole("button", { name: /Asignados/ })).toBeDisabled();
		// A neutral word: nothing about guests (Beto is not one) nor about editions.
		expect(screen.getByRole("note")).toHaveTextContent(
			"Solo lectura: no tienes permiso para cambiar las tareas de este proyecto.",
		);
		expect(
			await screen.findByRole("textbox", { name: "Comentario" }),
		).toBeEnabled();
		await expectNoA11yViolations();
	});

	it("cannot share a view in the project: no menu item, and the box says why without speaking of guests", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list?view=v1", {
			db: {
				...cannotWrite,
				views: [
					{
						id: "v1",
						workspaceId: "w1",
						projectId: "p1",
						ownerId: "u2",
						name: "Alta prioridad",
						shared: false,
						config: {
							layout: "list",
							filter: { conditions: [] },
							sort: { field: "rank", dir: "asc" },
							groupBy: "status",
						},
						createdAt: 1_700_000_000_000,
						updatedAt: 1_700_000_000_000,
					},
				],
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Alta prioridad" }),
		);
		const menu = await screen.findByRole("menu");
		expect(within(menu).getByText("Renombrar…")).toBeInTheDocument();
		expect(
			within(menu).queryByText("Compartir con quien ve este proyecto"),
		).toBeNull();
		await user.click(within(menu).getByText("Guardar como nueva…"));
		const dialog = await screen.findByRole("dialog", { name: "Guardar vista" });
		expect(
			within(dialog).getByRole("checkbox", {
				name: /Compartir con quien ve este proyecto/,
			}),
		).toBeDisabled();
		expect(
			within(dialog).getByText(
				"Solo puedes guardar vistas personales: compartir aquí requiere permiso para editar el proyecto.",
			),
		).toBeInTheDocument();
	});

	it("sees the templates without the ways to change them", async () => {
		await renderApp("/w/acme/p/PUL/settings/templates", {
			db: { ...cannotWrite, templates: [makeTemplate()] },
		});
		expect(
			await screen.findByRole("listitem", { name: "Informe de error" }),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				"Solo puedes ver las plantillas: cambiarlas requiere permiso para editar el proyecto.",
			),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Nueva plantilla" }),
		).toBeNull();
	});
});

describe("pages of the whole workspace", () => {
	it("leave a project's cards on the workspace board where the person may not write there", async () => {
		await renderApp("/w/acme/tasks/board", {
			db: {
				...cannotWrite,
				tasks: [
					...tasks(),
					makeTask({
						id: "o1",
						ref: "OPS-1",
						number: 1,
						projectId: "p2",
						statusId: "p2-s1",
						title: "Contratar proveedor",
					}),
				],
			},
		});
		expect(
			await screen.findByRole("button", { name: "Mover OPS-1" }),
		).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.queryByRole("button", { name: "Mover PUL-1" })).toBeNull(),
		);
	});

	it("make c in such a project say why, and ask for another one", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: cannotWrite,
		});
		await screen.findByText("Preparar el lanzamiento");
		await user.keyboard("c");
		const dialog = await screen.findByRole("dialog", {
			name: "¿En qué proyecto?",
		});
		expect(within(dialog).getByRole("note")).toHaveTextContent(
			"No puedes crear tareas en Pulso: no tienes permiso para cambiar sus tareas. Elige otro proyecto.",
		);
		await expectNoA11yViolations();
		// Picking it again says so again, rather than asking in silence.
		await user.click(within(dialog).getByRole("button", { name: /Pulso/ }));
		expect(
			within(
				await screen.findByRole("dialog", { name: "¿En qué proyecto?" }),
			).getByRole("note"),
		).toHaveTextContent("No puedes crear tareas en Pulso");
		await user.click(
			within(
				screen.getByRole("dialog", { name: "¿En qué proyecto?" }),
			).getByRole("button", { name: /Operaciones/ }),
		);
		expect(
			await screen.findByRole("dialog", { name: "Nueva tarea" }),
		).toBeInTheDocument();
	});

	it("make c outside any closed project ask with no notice, as before", async () => {
		const { user } = await renderApp("/w/acme", { db: { tasks: tasks() } });
		await screen.findByRole("heading", { level: 1 });
		await user.keyboard("c");
		const dialog = await screen.findByRole("dialog", {
			name: "¿En qué proyecto?",
		});
		expect(within(dialog).queryByRole("note")).toBeNull();
	});
});

describe("a member the project's rights do not let manage", () => {
	it("is sent from Ajustes back to the project, as a guest is, and has no Ajustes tab", async () => {
		const { path } = await renderApp("/w/acme/p/PUL/settings", {
			db: cannotManage,
		});
		await screen.findByRole("heading", { level: 1, name: "Pulso" });
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL"));
		expect(
			within(await projectTabs()).queryByRole("link", { name: "Ajustes" }),
		).not.toBeInTheDocument();
	});

	it("still writes tasks: the board drags and offers Nueva tarea", async () => {
		await renderApp("/w/acme/p/PUL/board", { db: cannotManage });
		await screen.findByText("Preparar el lanzamiento");
		expect(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		).toBeInTheDocument();
		expect(document.querySelector("[aria-roledescription]")).not.toBeNull();
	});
});

describe("a detail that does not say the rights (an older answer)", () => {
	it("falls back to the workspace role, as before", () => {
		expect(rightsOf(undefined, false)).toEqual({
			comment: true,
			write: true,
			manage: true,
			known: false,
		});
		expect(rightsOf({}, true)).toEqual({
			comment: true,
			write: false,
			manage: false,
			known: false,
		});
		expect(
			rightsOf(
				{ rights: { comment: false, write: false, manage: false } },
				false,
			),
		).toEqual({ comment: false, write: false, manage: false, known: true });
	});

	it("lets a member write and a guest only read when a detail leaves rights out", async () => {
		const member = await renderApp("/w/acme/p/PUL/board", {
			db: { session: "u2", tasks: tasks(), detailsWithoutRights: true },
		});
		await screen.findByText("Preparar el lanzamiento");
		expect(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		).toBeInTheDocument();
		member.view.unmount();
		await renderApp("/w/acme/p/PUL/board", {
			db: {
				session: "u2",
				tasks: tasks(),
				detailsWithoutRights: true,
				guestGrants: ["p1"],
				members: {
					w1: [makeMember(makeUser(), "admin"), makeMember(beto, "guest")],
				},
			},
		});
		await screen.findByText("Preparar el lanzamiento");
		expect(screen.queryByRole("button", { name: "Nueva tarea" })).toBeNull();
		expect(document.querySelector("[aria-roledescription]")).toBeNull();
	});
});
