import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	makeLabel,
	makeMember,
	makeProject,
	makeTeam,
	makeUser,
} from "../../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../../testing/render";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const gus = makeUser({ id: "u3", name: "Gus Soto", email: "gus@example.com" });
const members = {
	w1: [
		makeMember(ana, "admin"),
		makeMember(beto, "member"),
		makeMember(gus, "guest"),
	],
};
const base = { users: [ana, beto, gus], members };
const asGuest = {
	...base,
	session: "u3",
	guestGrants: ["p1"],
	passwords: { u3: "x" },
};

const projectTabs = () =>
	screen.findByRole("navigation", { name: "Secciones del proyecto" });

const lastCall = (db: {
	calls: { method: string; path: string; body: unknown }[];
}) => db.calls.at(-1);

describe("project settings: routes", () => {
	it("opens General from the Ajustes tab", async () => {
		const { user, path } = await renderApp("/w/acme/p/PUL");
		await user.click(
			within(await projectTabs()).getByRole("link", { name: "Ajustes" }),
		);
		expect(path()).toBe("/w/acme/p/PUL/settings");
		expect(
			await screen.findByRole("heading", { level: 2, name: "General" }),
		).toBeInTheDocument();
		await user.click(screen.getByRole("link", { name: "Estados" }));
		expect(path()).toBe("/w/acme/p/PUL/settings/statuses");
		await user.click(screen.getByRole("link", { name: "Acceso" }));
		expect(path()).toBe("/w/acme/p/PUL/settings/access");
	});

	it("sends a guest back to the project", async () => {
		const { path } = await renderApp("/w/acme/p/PUL/settings/access", {
			db: asGuest,
		});
		await screen.findByRole("heading", { level: 1, name: "Pulso" });
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL"));
	});

	it("on an archived project sends the URL to the tasks; Ajustes is left only to who may share, and opens Compartir", async () => {
		const { path } = await renderApp("/w/acme/p/OLD/settings", {
			db: { session: "u2" },
		});
		await screen.findByRole("heading", { level: 1, name: "Archivo viejo" });
		await waitFor(() => expect(path()).toBe("/w/acme/p/OLD"));
		expect(
			within(await projectTabs()).queryByRole("link", { name: "Ajustes" }),
		).not.toBeInTheDocument();
	});

	it("on an archived project an admin's Ajustes tab opens Compartir, and the other sections still bounce", async () => {
		const { path } = await renderApp("/w/acme/p/OLD/settings");
		await screen.findByRole("heading", { level: 1, name: "Archivo viejo" });
		await waitFor(() => expect(path()).toBe("/w/acme/p/OLD"));
		expect(
			within(await projectTabs()).getByRole("link", { name: "Ajustes" }),
		).toHaveAttribute("href", "/w/acme/p/OLD/settings/share");
	});
});

describe("general page", () => {
	it("saves only what changed and warns when the key changes", async () => {
		const { user, db, path } = await renderApp("/w/acme/p/PUL/settings");
		const name = await screen.findByRole("textbox", { name: /Nombre/ });
		await user.clear(name);
		await user.type(name, "Pulso web");
		const key = screen.getByRole("textbox", { name: /Clave/ });
		await user.clear(key);
		await user.type(key, "WEB");
		expect(
			screen.getByText(
				"Las referencias anteriores (PUL-12) seguirán funcionando.",
			),
		).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(lastCall(db)).toMatchObject({
				method: "PATCH",
				path: "/projects/p1",
				body: { name: "Pulso web", key: "WEB" },
			}),
		);
		await waitFor(() => expect(path()).toBe("/w/acme/p/WEB/settings"));
	});

	it("archives after confirming, goes to the workspace and focuses the heading", async () => {
		const { user, db, path } = await renderApp("/w/acme/p/PUL/settings");
		await user.click(
			await screen.findByRole("button", { name: "Archivar proyecto" }),
		);
		const dialog = await screen.findByRole("dialog");
		// What archiving does to the public link, said before it happens.
		expect(dialog).toHaveTextContent(
			"Si tiene un enlace público, deja de funcionar mientras esté archivado y vuelve a funcionar al restaurarlo.",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Archivar proyecto" }),
		);
		await waitFor(() => expect(path()).toBe("/w/acme"));
		expect(db.projects.find((p) => p.id === "p1")?.archivedAt).not.toBeNull();
		await waitFor(() =>
			expect(screen.getByRole("heading", { level: 1 })).toHaveFocus(),
		);
	});
});

describe("statuses page", () => {
	const open = () => renderApp("/w/acme/p/PUL/settings/statuses");
	const nameOf = (n: string) =>
		screen.findByRole("textbox", { name: `Nombre de ${n}` });

	it("groups by category and passes axe", async () => {
		await open();
		await screen.findByRole("heading", { level: 3, name: "Sin empezar" });
		expect(
			screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
		).toEqual(["Sin empezar", "En curso", "Hecho", "Cancelado"]);
		expect(await nameOf("En revisión")).toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("renames with Enter and restores with Escape", async () => {
		const { user, db } = await open();
		const input = await nameOf("En curso");
		await user.clear(input);
		await user.type(input, "Avanzando{Escape}");
		expect(input).toHaveValue("En curso");
		expect(db.calls.filter((c) => c.method === "PATCH")).toEqual([]);
		await user.clear(input);
		await user.type(input, "Avanzando{Enter}");
		await waitFor(() =>
			expect(lastCall(db)).toMatchObject({
				method: "PATCH",
				path: "/statuses/p1-s2",
				body: { name: "Avanzando" },
			}),
		);
		expect(await nameOf("Avanzando")).toBeInTheDocument();
		expect(db.calls.filter((c) => c.method === "PATCH")).toHaveLength(1);
	});

	it("shows a name clash as sent", async () => {
		const { user } = await open();
		const input = await nameOf("En curso");
		await user.clear(input);
		await user.type(input, "Hecho{Enter}");
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Ya existe un estado con ese nombre",
		);
		expect(input).toHaveValue("En curso");
	});

	it("moves a status down and up inside its category", async () => {
		const { user, db } = await open();
		await user.click(
			await screen.findByRole("button", { name: "Bajar En curso" }),
		);
		await waitFor(() =>
			expect(lastCall(db)).toMatchObject({
				path: "/statuses/p1-s2/move",
				body: { afterStatusId: "p1-s3" },
			}),
		);
		// Now "En revisión" is first and "En curso" second: raising it again puts it back.
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: "Subir En curso" }),
			).toBeEnabled(),
		);
		await user.click(screen.getByRole("button", { name: "Subir En curso" }));
		await waitFor(() =>
			expect(lastCall(db)).toMatchObject({
				path: "/statuses/p1-s2/move",
				body: { afterStatusId: "p1-s1" },
			}),
		);
		expect(
			screen.getByRole("button", { name: "Subir En curso" }),
		).toBeDisabled();
	});

	it("keeps focus on a usable move button of the moved row", async () => {
		const { user } = await open();
		await user.click(
			await screen.findByRole("button", { name: "Bajar En curso" }),
		);
		const up = await screen.findByRole("button", { name: "Subir En curso" });
		await waitFor(() => expect(up).toBeEnabled());
		await waitFor(() => expect(up).toHaveFocus());
		expect(
			await screen.findByText("En curso: posición 2 de 2"),
		).toBeInTheDocument();
	});

	it("deletes with a replacement, by default another status of the category", async () => {
		const { user, db } = await open();
		await user.click(
			await screen.findByRole("button", { name: "Eliminar En curso" }),
		);
		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByRole("combobox")).toHaveTextContent(
			"En revisión",
		);
		await user.click(within(dialog).getByRole("button", { name: "Eliminar" }));
		await waitFor(() =>
			expect(lastCall(db)).toMatchObject({
				method: "DELETE",
				path: "/statuses/p1-s2?replacement=p1-s3",
			}),
		);
		await waitFor(() =>
			expect(
				screen.queryByRole("textbox", { name: "Nombre de En curso" }),
			).not.toBeInTheDocument(),
		);
		expect(db.statuses.some((s) => s.id === "p1-s2")).toBe(false);
		expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
	});

	it("shows the 409 of the last done status in an alert inside the dialog", async () => {
		const { user, db } = await open();
		await user.click(
			await screen.findByRole("button", { name: "Eliminar Hecho" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(within(dialog).getByRole("button", { name: "Eliminar" }));
		expect(await within(dialog).findByRole("alert")).toHaveTextContent(
			"Cada categoría necesita al menos un estado",
		);
		expect(db.statuses.some((s) => s.id === "p1-s4")).toBe(true);
	});

	it("adds a status to a category", async () => {
		const { user, db } = await open();
		const input = await screen.findByRole("textbox", {
			name: "Añadir estado a «Hecho»",
		});
		await user.type(input, "Publicado");
		const form = input.closest("form") as HTMLElement;
		await user.click(
			within(form).getByRole("button", { name: "Añadir estado" }),
		);
		await waitFor(() =>
			expect(lastCall(db)).toMatchObject({
				method: "POST",
				path: "/projects/p1/statuses",
				body: { name: "Publicado", category: "done", color: "green" },
			}),
		);
		expect(await nameOf("Publicado")).toBeInTheDocument();
	});

	it("changes category and shows a refusal as sent", async () => {
		const { user, db } = await open();
		await user.click(
			await screen.findByRole("combobox", { name: "Categoría de Hecho" }),
		);
		await user.click(await screen.findByRole("option", { name: "Cancelado" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Cada categoría necesita al menos un estado",
		);
		expect(db.statuses.find((s) => s.id === "p1-s4")?.category).toBe("done");
	});
});

describe("access page", () => {
	const restricted = {
		...base,
		teams: {
			w1: [
				makeTeam({ memberIds: ["u2"] }),
				makeTeam({ id: "t2", name: "Ventas" }),
			],
		},
		projects: [
			makeProject({ visibility: "restricted" }),
			makeProject({
				id: "p2",
				key: "OPS",
				name: "Operaciones",
				visibility: "restricted",
			}),
		],
		projectTeams: { p1: ["t1"] },
		projectMembers: {},
	};

	it("saves restricted visibility with a team and a guest", async () => {
		const { user, db } = await renderApp("/w/acme/p/PUL/settings/access", {
			db: { ...base, teams: { w1: [makeTeam()] } },
		});
		await user.click(
			await screen.findByRole("radio", { name: /Solo equipos y personas/ }),
		);
		await user.click(await screen.findByRole("checkbox", { name: "Diseño" }));
		await user.click(screen.getByRole("button", { name: /Añadir persona/ }));
		await user.click(await screen.findByRole("checkbox", { name: /Gus Soto/ }));
		await user.keyboard("{Escape}");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(lastCall(db)).toMatchObject({
				method: "PUT",
				path: "/projects/p1/access",
				body: { visibility: "restricted", teamIds: ["t1"], memberIds: ["u3"] },
			}),
		);
		expect(db.projectMembers.p1).toEqual(["u3"]);
		const people = await screen.findByRole("group", {
			name: "Personas con acceso directo",
		});
		const grants = await within(people).findByRole("list");
		expect(within(grants).getByText("Gus Soto")).toBeInTheDocument();
		expect(within(grants).getByText("Invitado")).toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("labels guests in the picker", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/settings/access", {
			db: { ...restricted, projectTeams: {} },
		});
		await user.click(
			await screen.findByRole("button", { name: /Añadir persona/ }),
		);
		const panel = await screen.findByRole("checkbox", { name: /Gus Soto/ });
		expect(panel.closest("label")).toHaveTextContent("Invitado");
		expect(
			screen.queryByRole("checkbox", { name: /Ana/ }),
		).not.toBeInTheDocument();
	});

	it("offers only guests in whole-space mode and saves the grant with the teams kept", async () => {
		const { user, db } = await renderApp("/w/acme/p/PUL/settings/access", {
			db: {
				...base,
				teams: { w1: [makeTeam()] },
				projectTeams: { p1: ["t1"] },
			},
		});
		await user.click(
			await screen.findByRole("button", { name: /Añadir persona/ }),
		);
		expect(
			await screen.findByRole("checkbox", { name: /Gus Soto/ }),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("checkbox", { name: /Beto Ruiz/ }),
		).not.toBeInTheDocument();
		await user.click(screen.getByRole("checkbox", { name: /Gus Soto/ }));
		await user.keyboard("{Escape}");
		expect(
			screen.queryByRole("checkbox", { name: "Diseño" }),
		).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(lastCall(db)).toMatchObject({
				method: "PUT",
				body: { visibility: "workspace", teamIds: ["t1"], memberIds: ["u3"] },
			}),
		);
	});

	it("keeps teams and people when switching from restricted to the whole space", async () => {
		const { user, db } = await renderApp("/w/acme/p/PUL/settings/access", {
			db: {
				...base,
				teams: { w1: [makeTeam()] },
				projects: [makeProject({ visibility: "restricted" })],
				projectTeams: { p1: ["t1"] },
				projectMembers: { p1: ["u3"] },
			},
		});
		await user.click(
			await screen.findByRole("radio", { name: /Todo el espacio/ }),
		);
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(lastCall(db)).toMatchObject({
				body: { visibility: "workspace", teamIds: ["t1"], memberIds: ["u3"] },
			}),
		);
	});

	it("hides the team picker for the whole space but keeps the grants and removes one", async () => {
		const { user, db } = await renderApp("/w/acme/p/PUL/settings/access", {
			db: { ...base, projectMembers: { p1: ["u3"] } },
		});
		expect(
			await screen.findByText(/Todo el espacio ve este proyecto/),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("checkbox", { name: "Diseño" }),
		).not.toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: /Añadir persona/ }),
		).toBeInTheDocument();
		await user.click(
			await screen.findByRole("button", { name: "Quitar a Gus Soto" }),
		);
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(lastCall(db)).toMatchObject({
				body: { visibility: "workspace", teamIds: [], memberIds: [] },
			}),
		);
	});

	it("keeps the person saving inside a restricted project", async () => {
		const { user, db } = await renderApp("/w/acme/p/PUL/settings/access", {
			db: { ...base, session: "u2", passwords: { u2: "x" } },
		});
		await user.click(
			await screen.findByRole("radio", { name: /Solo equipos y personas/ }),
		);
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() => expect(db.projectMembers.p1).toEqual(["u2"]));
		expect(
			await within(
				await within(
					await screen.findByRole("group", {
						name: "Personas con acceso directo",
					}),
				).findByRole("list"),
			).findByText("Beto Ruiz"),
		).toBeInTheDocument();
	});

	it("answers 404 for a restricted project the member cannot see", async () => {
		const { path } = await renderApp("/w/acme/p/PUL/settings", {
			db: { ...restricted, session: "u2", projectTeams: {} },
		});
		expect(
			await screen.findByRole("heading", { name: /No encontramos/ }),
		).toBeInTheDocument();
		expect(path()).toBe("/w/acme/p/PUL/settings");
	});

	it("lets a team member into the restricted project", async () => {
		await renderApp("/w/acme/p/PUL/settings", {
			db: { ...restricted, session: "u2" },
		});
		expect(
			await screen.findByRole("heading", { level: 1, name: "Pulso" }),
		).toBeInTheDocument();
	});

	it("hides restricted projects from the sidebar of a member without access", async () => {
		await renderApp("/w/acme", {
			db: { ...restricted, session: "u2", projectTeams: { p1: ["t2"] } },
		});
		const nav = await screen.findByRole("navigation", { name: "Proyectos" });
		expect(within(nav).queryAllByRole("link")).toHaveLength(0);
	});

	it("shows a refusal of the save as sent", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/settings/access", {
			db: {
				...base,
				failures: {
					"PUT /projects/p1/access": {
						status: 422,
						code: "validation",
						message: "Alguno de los equipos no pertenece a este espacio",
					},
				},
			},
		});
		await user.click(await screen.findByRole("button", { name: "Guardar" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Alguno de los equipos no pertenece a este espacio",
		);
	});
});

describe("labels page", () => {
	it("creates a red label", async () => {
		const { user, db } = await renderApp("/w/acme/settings/labels");
		await user.type(
			await screen.findByRole("textbox", { name: "Nombre de la etiqueta" }),
			"bug",
		);
		await user.click(screen.getByRole("radio", { name: "Rojo" }));
		await user.click(screen.getByRole("button", { name: "Crear etiqueta" }));
		await waitFor(() =>
			expect(lastCall(db)).toMatchObject({
				method: "POST",
				path: "/workspaces/w1/labels",
				body: { name: "bug", color: "red" },
			}),
		);
		expect(
			await screen.findByRole("textbox", { name: "Nombre de bug" }),
		).toBeInTheDocument();
	});

	it("renames, recolours and deletes after confirming, with focus on the heading", async () => {
		const { user, db } = await renderApp("/w/acme/settings/labels", {
			db: { labels: [makeLabel()] },
		});
		const input = await screen.findByRole("textbox", { name: "Nombre de Bug" });
		await user.clear(input);
		await user.type(input, "Defecto{Enter}");
		await waitFor(() =>
			expect(lastCall(db)).toMatchObject({
				method: "PATCH",
				path: "/labels/l1",
				body: { name: "Defecto" },
			}),
		);
		await user.click(
			await screen.findByRole("button", { name: "Color de Defecto" }),
		);
		const palette = await screen.findByRole("dialog", {
			name: "Color de Defecto",
		});
		await user.click(within(palette).getByRole("radio", { name: "Azul" }));
		await waitFor(() =>
			expect(lastCall(db)).toMatchObject({ body: { color: "blue" } }),
		);
		await user.click(screen.getByRole("button", { name: "Eliminar Defecto" }));
		const dialog = await screen.findByRole("dialog");
		expect(dialog).toHaveTextContent("Se quitará de todas las tareas");
		await user.click(within(dialog).getByRole("button", { name: "Eliminar" }));
		await waitFor(() => expect(db.labels).toEqual([]));
		await waitFor(() =>
			expect(screen.getByRole("heading", { level: 1 })).toHaveFocus(),
		);
		await expectNoA11yViolations();
	});

	it("shows a duplicate name as sent", async () => {
		const { user } = await renderApp("/w/acme/settings/labels", {
			db: { labels: [makeLabel()] },
		});
		await user.type(
			await screen.findByRole("textbox", { name: "Nombre de la etiqueta" }),
			"bug",
		);
		await user.click(screen.getByRole("button", { name: "Crear etiqueta" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Ya existe una etiqueta con ese nombre",
		);
	});

	it("is not offered to guests", async () => {
		const { path } = await renderApp("/w/acme/settings/labels", {
			db: asGuest,
		});
		await waitFor(() => expect(path()).toBe("/settings/profile"));
		expect(
			screen.queryByRole("link", { name: "Etiquetas" }),
		).not.toBeInTheDocument();
	});

	it("is a tab for members", async () => {
		await renderApp("/w/acme/settings/labels", {
			db: { ...base, session: "u2", passwords: { u2: "x" } },
		});
		expect(
			await screen.findByRole("link", { name: "Etiquetas" }),
		).toHaveAttribute("href", "/w/acme/settings/labels");
	});
});
