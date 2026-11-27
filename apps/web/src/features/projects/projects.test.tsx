import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeMember, makeTeam, makeUser } from "../../testing/fixtures";
import { makePublicToken } from "../../testing/publicHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});

/** Beto is signed in as a plain member. */
const asMember = { session: "u2" };
/** Beto is signed in as a guest who was given the listed projects. */
const asGuest = (grants: string[] = []) => ({
	session: "u2",
	guestGrants: grants,
	members: { w1: [makeMember(ana, "admin"), makeMember(beto, "guest")] },
});

const sidebar = async () =>
	screen.findByRole("navigation", { name: "Proyectos" });

describe("projects in the sidebar", () => {
	it("lists the two active projects and not the archived one", async () => {
		await renderApp("/w/acme");
		const nav = await sidebar();
		const links = await within(nav).findAllByRole("link");
		expect(links.map((l) => l.textContent)).toEqual(["Operaciones", "Pulso"]);
		expect(links[1]).toHaveAttribute("href", "/w/acme/p/PUL");
		expect(within(nav).queryByText("Archivo viejo")).not.toBeInTheDocument();
	});

	it("marks the project being looked at", async () => {
		await renderApp("/w/acme/p/PUL/list");
		expect(
			await within(await sidebar()).findByRole("link", { name: "Pulso" }),
		).toHaveAttribute("aria-current", "page");
	});

	it("offers + to members and not to guests", async () => {
		const first = await renderApp("/w/acme", { db: asMember });
		expect(
			await screen.findByRole("button", { name: "Añadir proyecto" }),
		).toBeInTheDocument();
		first.view.unmount();

		await renderApp("/w/acme", { db: asGuest(["p1"]) });
		await within(await sidebar()).findByRole("link", { name: "Pulso" });
		expect(
			screen.queryByRole("button", { name: "Añadir proyecto" }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Nuevo proyecto" }),
		).not.toBeInTheDocument();
	});

	it("shows a guest only what they were given", async () => {
		await renderApp("/w/acme", { db: asGuest(["p2"]) });
		const links = await within(await sidebar()).findAllByRole("link");
		expect(links.map((l) => l.textContent)).toEqual(["Operaciones"]);
	});
});

describe("projects page", () => {
	it("is the workspace home: h1 with its name and one row per active project", async () => {
		await renderApp("/w/acme");
		await screen.findByRole("heading", { level: 1, name: "Acme" });
		const list = await screen.findByRole("list", { name: "Proyectos activos" });
		const rows = within(list).getAllByRole("listitem");
		expect(rows).toHaveLength(2);
		const pulso = within(list).getByRole("link", { name: /Pulso/ });
		expect(pulso).toHaveAttribute("href", "/w/acme/p/PUL");
		expect(pulso).toHaveTextContent("PUL");
		expect(pulso).toHaveTextContent("El tablero del equipo");
		expect(document.title).toBe("Inicio · Acme · Pulso");
		await expectNoA11yViolations();
	});

	it("tells someone who can create to create the first project", async () => {
		const { user, path } = await renderApp("/w/acme", {
			db: { projects: [] },
		});
		expect(await screen.findByText("Aún no hay proyectos")).toBeInTheDocument();
		expect(
			screen.getByText(/Crea el primero para empezar/),
		).toBeInTheDocument();
		// One call to action, not two.
		const buttons = screen.getAllByRole("button", { name: "Nuevo proyecto" });
		expect(buttons).toHaveLength(1);
		await user.click(buttons[0] as HTMLElement);
		expect(
			await screen.findByRole("dialog", { name: "Nuevo proyecto" }),
		).toBeInTheDocument();
		expect(path()).toBe("/w/acme");
	});

	it("tells a guest to ask for access", async () => {
		await renderApp("/w/acme", { db: { ...asGuest(), projects: [] } });
		expect(await screen.findByText("Aún no hay proyectos")).toBeInTheDocument();
		expect(
			screen.getByText(/Pide acceso a quien administra el espacio/),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Nuevo proyecto" }),
		).not.toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("fails to load with a retry", async () => {
		const { user, db } = await renderApp("/w/acme", {
			db: {
				failures: {
					"GET /workspaces/w1/projects": {
						status: 400,
						code: "validation",
						message: "Error",
					},
				},
			},
		});
		await screen.findByText("No pudimos cargar los proyectos");
		db.failures = {};
		await user.click(screen.getByRole("button", { name: "Reintentar" }));
		await screen.findByRole("list", { name: "Proyectos activos" });
	});

	it("keeps archived projects folded and restores one", async () => {
		const { user, db } = await renderApp("/w/acme");
		const toggle = await screen.findByRole("button", {
			name: "Archivados (1)",
		});
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByText("Archivo viejo")).not.toBeInTheDocument();
		await user.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByText("Archivo viejo")).toBeInTheDocument();
		await user.click(
			screen.getByRole("button", { name: "Restaurar Archivo viejo" }),
		);
		await waitFor(() =>
			expect(db.calls.at(-1)).toMatchObject({
				method: "POST",
				path: "/projects/p3/unarchive",
			}),
		);
		// It is active again: in the sidebar, and the folded section is gone.
		await within(await sidebar()).findByRole("link", { name: "Archivo viejo" });
		expect(
			screen.queryByRole("button", { name: /^Archivados/ }),
		).not.toBeInTheDocument();
		expect(await screen.findByText("Se restauró Archivo viejo")).toBeVisible();
		expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
	});

	it("restoring a project whose public link is still live says so, with the way to turn it off", async () => {
		const { user, db, path } = await renderApp("/w/acme", {
			db: {
				publicLinks: [
					{
						id: "pl3",
						projectId: "p3",
						token: makePublicToken(),
						createdAt: 1_700_000_000_000,
						createdBy: "u1",
						revokedAt: null,
					},
				],
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Archivados (1)" }),
		);
		await user.click(
			screen.getByRole("button", { name: "Restaurar Archivo viejo" }),
		);
		expect(
			await screen.findByText(
				"El enlace público de Archivo viejo vuelve a funcionar",
			),
		).toBeVisible();
		expect(db.reads).toContain("/projects/p3/public-link");
		await user.click(screen.getByRole("button", { name: "Compartir" }));
		await waitFor(() => expect(path()).toBe("/w/acme/p/OLD/settings/share"));
	});

	it("restoring without a live link, or as who cannot share, says nothing more", async () => {
		const first = await renderApp("/w/acme");
		await first.user.click(
			await screen.findByRole("button", { name: "Archivados (1)" }),
		);
		await first.user.click(
			screen.getByRole("button", { name: "Restaurar Archivo viejo" }),
		);
		expect(await screen.findByText("Se restauró Archivo viejo")).toBeVisible();
		await waitFor(() =>
			expect(first.db.reads).toContain("/projects/p3/public-link"),
		);
		expect(screen.queryByText(/vuelve a funcionar/)).not.toBeInTheDocument();
		first.view.unmount();

		// A member restores it: nobody asks for a link they could not manage.
		const second = await renderApp("/w/acme", { db: asMember });
		await second.user.click(
			await screen.findByRole("button", { name: "Archivados (1)" }),
		);
		await second.user.click(
			screen.getByRole("button", { name: "Restaurar Archivo viejo" }),
		);
		expect(await screen.findByText("Se restauró Archivo viejo")).toBeVisible();
		expect(second.db.reads.some((r) => r.endsWith("/public-link"))).toBe(false);
	});

	it("archives from the row menu and hands focus to the heading", async () => {
		const { user, db } = await renderApp("/w/acme");
		await user.click(
			await screen.findByRole("button", { name: "Acciones de Operaciones" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Archivar" }));
		await waitFor(() =>
			expect(db.calls.at(-1)).toMatchObject({
				method: "POST",
				path: "/projects/p2/archive",
			}),
		);
		await waitFor(() =>
			expect(
				within(
					screen.getByRole("navigation", { name: "Proyectos" }),
				).queryByText("Operaciones"),
			).not.toBeInTheDocument(),
		);
		expect(
			await screen.findByRole("button", { name: "Archivados (2)" }),
		).toBeVisible();
		expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
	});

	it("gives a guest no row menu and no Restaurar", async () => {
		const { user } = await renderApp("/w/acme", {
			db: { ...asGuest(["p1", "p3"]) },
		});
		await screen.findByRole("list", { name: "Proyectos activos" });
		expect(
			screen.queryByRole("button", { name: /^Acciones de/ }),
		).not.toBeInTheDocument();
		await user.click(
			await screen.findByRole("button", { name: "Archivados (1)" }),
		);
		expect(screen.getByText("Archivo viejo")).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: /^Restaurar/ }),
		).not.toBeInTheDocument();
	});
});

describe("project dialog", () => {
	async function openCreate(options: Parameters<typeof renderApp>[1] = {}) {
		const app = await renderApp("/w/acme", options);
		await app.user.click(
			await screen.findByRole("button", { name: "Añadir proyecto" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "Nuevo proyecto",
		});
		return { ...app, dialog };
	}

	it("suggests the key from the name until the person edits it", async () => {
		const { user, dialog } = await openCreate();
		const name = within(dialog).getByRole("textbox", { name: /Nombre/ });
		const key = within(dialog).getByRole("textbox", { name: /Clave/ });
		expect(name).toHaveFocus();
		await user.type(name, "Pulso Web");
		expect(key).toHaveValue("PW");
		await user.clear(key);
		await user.type(key, "web");
		expect(key).toHaveValue("WEB");
		await user.type(name, " 2");
		expect(key).toHaveValue("WEB");
	});

	it("never suggests a key a listed project already has", async () => {
		const { user, dialog } = await openCreate();
		await user.type(
			within(dialog).getByRole("textbox", { name: /Nombre/ }),
			"Pulso",
		);
		expect(within(dialog).getByRole("textbox", { name: /Clave/ })).toHaveValue(
			"PUL2",
		);
	});

	it("creates with only the keyboard, sends the exact body and opens the project", async () => {
		const { user, db, path, dialog } = await openCreate();
		await user.keyboard("Pulso Web");
		await user.tab(); // key
		await user.tab(); // first color
		await user.keyboard("{ArrowRight}"); // green -> teal
		await user.tab(); // chosen icon
		await user.keyboard("{ArrowRight}{ArrowRight}"); // box -> rocket -> code
		await user.tab(); // description
		await user.keyboard("El sitio");
		await user.click(
			within(dialog).getByRole("button", { name: "Crear proyecto" }),
		);
		await waitFor(() => expect(path()).toBe("/w/acme/p/PW"));
		const call = db.calls.find((c) => c.path === "/workspaces/w1/projects");
		expect(call).toMatchObject({
			method: "POST",
			body: {
				name: "Pulso Web",
				key: "PW",
				color: "teal",
				icon: "code",
				description: "El sitio",
				visibility: "workspace",
				teamIds: [],
			},
		});
		expect(Object.keys(call?.body as object).sort()).toEqual([
			"color",
			"description",
			"icon",
			"key",
			"name",
			"teamIds",
			"visibility",
		]);
	});

	it("asks for a name before sending anything", async () => {
		const { user, db, dialog } = await openCreate();
		await user.click(
			within(dialog).getByRole("button", { name: "Crear proyecto" }),
		);
		expect(
			(await within(dialog).findAllByText("Este campo es obligatorio")).length,
		).toBeGreaterThan(0);
		expect(
			within(dialog).getByRole("textbox", { name: /Nombre/ }),
		).toHaveFocus();
		expect(db.calls).toEqual([]);
	});

	it("rejects a malformed key in the form", async () => {
		const { user, db, dialog } = await openCreate();
		await user.type(
			within(dialog).getByRole("textbox", { name: /Nombre/ }),
			"Pulso Web",
		);
		const key = within(dialog).getByRole("textbox", { name: /Clave/ });
		await user.clear(key);
		await user.type(key, "1");
		await user.click(
			within(dialog).getByRole("button", { name: "Crear proyecto" }),
		);
		expect(
			await within(dialog).findByText(/Usa de 2 a 10 letras o números/),
		).toBeVisible();
		expect(db.calls).toEqual([]);
	});

	it("offers the server's key suggestion on a 409 and uses it", async () => {
		const { user, db, path, dialog } = await openCreate({
			db: {
				failures: {
					"POST /workspaces/w1/projects": {
						status: 409,
						code: "conflict",
						message: "Esa clave ya está en uso",
						details: { field: "key", suggestion: "PW2" },
					},
				},
			},
		});
		await user.type(
			within(dialog).getByRole("textbox", { name: /Nombre/ }),
			"Pulso Web",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear proyecto" }),
		);
		expect(
			await within(dialog).findByText("Esa clave ya está en uso"),
		).toBeVisible();
		db.failures = {};
		await user.click(within(dialog).getByRole("button", { name: "Usar PW2" }));
		const key = within(dialog).getByRole("textbox", { name: /Clave/ });
		expect(key).toHaveValue("PW2");
		expect(key).toHaveFocus();
		expect(
			within(dialog).queryByRole("button", { name: "Usar PW2" }),
		).not.toBeInTheDocument();
		await user.click(
			within(dialog).getByRole("button", { name: "Crear proyecto" }),
		);
		await waitFor(() => expect(path()).toBe("/w/acme/p/PW2"));
	});

	it("restricts to chosen teams", async () => {
		const { user, db, dialog } = await openCreate({
			db: { teams: { w1: [makeTeam({ id: "t1", name: "Diseño" })] } },
		});
		await user.type(
			within(dialog).getByRole("textbox", { name: /Nombre/ }),
			"Interno",
		);
		expect(within(dialog).queryByRole("checkbox")).not.toBeInTheDocument();
		await user.click(
			within(dialog).getByRole("radio", {
				name: "Solo equipos y personas elegidos",
			}),
		);
		await user.click(
			await within(dialog).findByRole("checkbox", { name: "Diseño" }),
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear proyecto" }),
		);
		await waitFor(() =>
			expect(
				db.calls.find((c) => c.path === "/workspaces/w1/projects"),
			).toMatchObject({
				body: { visibility: "restricted", teamIds: ["t1"] },
			}),
		);
	});

	it("returns focus to the opener when cancelled, and has no a11y violations", async () => {
		const { user, dialog } = await openCreate();
		await expectNoA11yViolations();
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
		expect(
			screen.getByRole("button", { name: "Añadir proyecto" }),
		).toHaveFocus();
	});

	it("edits from the row menu and sends only what changed", async () => {
		const { user, db } = await renderApp("/w/acme");
		await user.click(
			await screen.findByRole("button", { name: "Acciones de Operaciones" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Editar" }));
		const dialog = await screen.findByRole("dialog", {
			name: "Editar proyecto",
		});
		expect(within(dialog).getByRole("textbox", { name: /Nombre/ })).toHaveValue(
			"Operaciones",
		);
		expect(within(dialog).getByRole("textbox", { name: /Clave/ })).toHaveValue(
			"OPS",
		);
		expect(
			within(dialog).queryByRole("radio", { name: "Todo el espacio" }),
		).not.toBeInTheDocument();
		const name = within(dialog).getByRole("textbox", { name: /Nombre/ });
		await user.clear(name);
		await user.type(name, "Operaciones 2");
		// Editing an existing project never re-suggests its key.
		expect(within(dialog).getByRole("textbox", { name: /Clave/ })).toHaveValue(
			"OPS",
		);
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(db.calls.at(-1)).toMatchObject({
				method: "PATCH",
				path: "/projects/p2",
				body: { name: "Operaciones 2" },
			}),
		);
		expect(db.calls.at(-1)?.body).toEqual({ name: "Operaciones 2" });
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
		await within(await sidebar()).findByRole("link", { name: "Operaciones 2" });
	});

	it("shows the server's message when the project cannot be edited", async () => {
		const { user, db } = await renderApp("/w/acme", {
			db: {
				failures: {
					"PATCH /projects/p2": {
						status: 409,
						code: "conflict",
						message: "El proyecto está archivado",
					},
				},
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Acciones de Operaciones" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Editar" }));
		const dialog = await screen.findByRole("dialog", {
			name: "Editar proyecto",
		});
		await user.type(
			within(dialog).getByRole("textbox", { name: /Nombre/ }),
			"!",
		);
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		expect(
			await within(dialog).findByText("El proyecto está archivado"),
		).toBeVisible();
		expect(db.calls.at(-1)).toMatchObject({ method: "PATCH" });
	});
});

describe("project fixes of the final wave", () => {
	it("a refused archive says why in the toast even when the server sent no message", async () => {
		const { user } = await renderApp("/w/acme", {
			db: {
				failures: {
					"POST /projects/p2/archive": {
						status: 500,
						code: "internal",
						message: "",
					},
				},
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Acciones de Operaciones" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Archivar" }));
		expect(
			await screen.findByText("Algo salió mal. Inténtalo de nuevo."),
		).toBeVisible();
	});

	it("says so when the archived list cannot be loaded, and retries", async () => {
		const { user, db } = await renderApp("/w/acme", {
			db: {
				failures: {
					"GET /workspaces/w1/projects?archived=1": {
						status: 500,
						code: "internal",
						message: "boom",
					},
				},
			},
		});
		// The active list is fine and still shown.
		await screen.findByRole("list", { name: "Proyectos activos" });
		expect(
			await screen.findByText("No pudimos cargar los proyectos archivados"),
		).toBeVisible();
		db.failures = {};
		await user.click(screen.getByRole("button", { name: "Reintentar" }));
		expect(
			await screen.findByRole("button", { name: "Archivados (1)" }),
		).toBeVisible();
	});

	it("shows the key conflict of an edit as sent, with the suggestion", async () => {
		const { user } = await renderApp("/w/acme");
		await user.click(
			await screen.findByRole("button", { name: "Acciones de Operaciones" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Editar" }));
		const dialog = await screen.findByRole("dialog", {
			name: "Editar proyecto",
		});
		const key = within(dialog).getByRole("textbox", { name: /Clave/ });
		await user.clear(key);
		await user.type(key, "PUL");
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		expect(
			await within(dialog).findByText(/Esa clave ya está en uso/),
		).toBeVisible();
		expect(
			screen.getByRole("dialog", { name: "Editar proyecto" }),
		).toBeVisible();
	});

	it("the fake server reserves retired keys and starts a project with its five statuses", async () => {
		const { db } = await renderApp("/w/acme", {
			db: { oldKeys: { OLD: "p2" } },
		});
		const created = await fetch("/api/v1/workspaces/w1/projects", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "Nuevo", key: "OLD" }),
		});
		expect(created.status).toBe(409);
		const ok = await fetch("/api/v1/workspaces/w1/projects", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "Nuevo", key: "NEW" }),
		});
		expect(ok.status).toBe(201);
		const body = (await ok.json()) as { statuses: unknown[] };
		expect(body.statuses).toHaveLength(5);
		expect(
			db.statuses.filter((x) => x.projectId !== "p1" && x.projectId !== "p2"),
		).toHaveLength(5);
	});
});

describe("ui gallery", () => {
	it("shows the three new components", async () => {
		await renderApp("/dev/ui");
		for (const name of ["Textarea", "ColorPicker", "IconPicker"]) {
			expect(
				await screen.findByRole("heading", { level: 2, name }),
			).toBeInTheDocument();
		}
		expect(screen.getAllByRole("radiogroup").length).toBeGreaterThanOrEqual(2);
	});
});
