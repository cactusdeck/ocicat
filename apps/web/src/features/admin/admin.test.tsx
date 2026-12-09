import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	makeMember,
	makeProject,
	makeUser,
	makeWorkspace,
} from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const ana = makeUser({ isInstanceAdmin: true });
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const bot = makeUser({
	id: "u3",
	kind: "agent",
	name: "Robot",
	email: null,
});
const other = makeWorkspace({ id: "w2", slug: "other", name: "Another space" });

/** A fresh copy per test (the fake server edits what it is given). Ana runs the installation; "other" has one admin who is switched off. */
const makeAdminDb = () => ({
	users: [ana, beto, bot],
	workspaces: [makeWorkspace(), other],
	members: {
		w1: [makeMember(ana, "admin"), makeMember(beto, "member")],
		w2: [makeMember({ ...beto, disabled: true }, "admin")],
	},
	passwords: { u1: "a", u2: "b" },
	lastSeen: { u1: 1_700_000_000_000 },
});

/** The table row of a person or space (the sidebar may show the same name elsewhere). */
const rowOf = async (name: string) =>
	waitFor(() => {
		const row = screen
			.getAllByText(name)
			.map((el) => el.closest("tr"))
			.find((tr) => tr !== null);
		if (!row) throw new Error(`no row for ${name}`);
		return row;
	});

describe("who sees the administration", () => {
	it("a member gets the not-found page and no link", async () => {
		const { path } = await renderApp("/admin/people", {
			db: {
				...makeAdminDb(),
				users: [{ ...ana, isInstanceAdmin: false }, beto, bot],
			},
		});
		expect(
			await screen.findByRole("heading", { name: "No encontramos esa página" }),
		).toBeInTheDocument();
		expect(screen.queryByRole("link", { name: "Administración" })).toBeNull();
		expect(screen.queryByText("Beto Ruiz")).toBeNull();
		expect(path()).toBe("/admin/people");
	});

	it("an installation admin sees the link and lands on people from /admin", async () => {
		const { path } = await renderApp("/admin", { db: makeAdminDb() });
		expect(
			await screen.findByRole("link", { name: "Administración" }),
		).toBeInTheDocument();
		expect(await screen.findByText("Beto Ruiz")).toBeInTheDocument();
		expect(path()).toBe("/admin/people");
	});
});

describe("the version line", () => {
	it("shows the version and a what's new link that opens the product page, with no request", async () => {
		await renderApp("/admin/people", { db: makeAdminDb() });
		const link = await screen.findByRole("link", { name: /Novedades/ });
		expect(link).toHaveAttribute("href", "https://cactusdeck.com/ocicat/");
		expect(link).toHaveAttribute("target", "_blank");
		expect(link).toHaveAttribute("rel", "noopener noreferrer");
		expect(screen.getByText("Ocicat 0.0.0")).toBeInTheDocument();
	});

	it("offers the source code (AGPL-3.0): a link to the public repository", async () => {
		await renderApp("/admin/people", { db: makeAdminDb() });
		const link = await screen.findByRole("link", { name: "Código fuente" });
		expect(link).toHaveAttribute(
			"href",
			"https://github.com/cactusdeck/ocicat",
		);
		expect(link).toHaveAttribute("target", "_blank");
		expect(link).toHaveAttribute("rel", "noopener noreferrer");
	});

	it("says it in English too", async () => {
		// Ana's own language: the app follows the signed-in person's (alone, this test saw Spanish).
		await renderApp("/admin/people", {
			db: { ...makeAdminDb(), users: [{ ...ana, locale: "en" }, beto, bot] },
			locale: "en",
		});
		expect(
			await screen.findByRole("link", { name: /What's new/ }),
		).toHaveAttribute("href", "https://cactusdeck.com/ocicat/");
		expect(screen.getByRole("link", { name: "Source code" })).toHaveAttribute(
			"href",
			"https://github.com/cactusdeck/ocicat",
		);
	});
});

describe("people", () => {
	it("lists everyone with type, spaces, last seen and status, and filters by name or email", async () => {
		const { user } = await renderApp("/admin/people", { db: makeAdminDb() });
		const robot = await rowOf("Robot");
		expect(within(robot).getByText("Agente")).toBeInTheDocument();
		expect(within(robot).getByText("Nunca")).toBeInTheDocument();
		const ana2 = await rowOf("Ana Perez");
		expect(within(ana2).getByText("Sí")).toBeInTheDocument();
		expect(within(ana2).getByText("Activa")).toBeInTheDocument();
		await user.type(
			screen.getByRole("searchbox", { name: "Buscar por nombre o correo" }),
			"BETO@",
		);
		expect(screen.queryByText("Robot")).toBeNull();
		expect(screen.getByText("Beto Ruiz")).toBeInTheDocument();
		await user.clear(screen.getByRole("searchbox"));
		await user.type(screen.getByRole("searchbox"), "zzz");
		expect(
			await screen.findByText("Nadie coincide con esa búsqueda"),
		).toBeInTheDocument();
	});

	it("disabling asks first, and cancelling sends nothing", async () => {
		const { user, db } = await renderApp("/admin/people", {
			db: makeAdminDb(),
		});
		const row = await rowOf("Beto Ruiz");
		const menu = within(row).getByRole("button", {
			name: "Acciones de Beto Ruiz",
		});
		await user.click(menu);
		await user.click(
			await screen.findByRole("menuitem", { name: "Desactivar" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Desactivar a Beto Ruiz?",
		});
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(menu).toHaveFocus();
		expect(db.calls.filter((c) => c.path.includes("disable"))).toEqual([]);

		await user.click(menu);
		await user.click(
			await screen.findByRole("menuitem", { name: "Desactivar" }),
		);
		await user.click(
			within(await screen.findByRole("dialog")).getByRole("button", {
				name: "Desactivar",
			}),
		);
		await waitFor(() =>
			expect(db.calls).toContainEqual({
				method: "POST",
				path: "/admin/users/u2/disable",
				body: undefined,
			}),
		);
		expect(
			await within(await rowOf("Beto Ruiz")).findByText("Desactivada"),
		).toBeInTheDocument();
		expect(menu).toHaveFocus();
		// Now the same menu offers to enable.
		await user.click(menu);
		expect(
			await screen.findByRole("menuitem", { name: "Activar" }),
		).toBeInTheDocument();
	});

	it("shows the server's 409 as it arrives when disabling yourself", async () => {
		const { user } = await renderApp("/admin/people", { db: makeAdminDb() });
		const row = await rowOf("Ana Perez");
		await user.click(
			within(row).getByRole("button", { name: "Acciones de Ana Perez" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Desactivar" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", { name: "Desactivar" }),
		);
		expect(await within(dialog).findByRole("alert")).toHaveTextContent(
			"No puedes desactivar tu propia cuenta",
		);
	});

	it("creates a one-time reset link, shows it, and forgets it on close", async () => {
		const { user, db } = await renderApp("/admin/people", {
			db: { ...makeAdminDb(), passwords: { u1: "a" } },
		});
		const row = await rowOf("Beto Ruiz");
		await user.click(
			within(row).getByRole("button", { name: "Acciones de Beto Ruiz" }),
		);
		await user.click(
			await screen.findByRole("menuitem", {
				name: "Crear enlace para cambiar contraseña",
			}),
		);
		const dialog = await screen.findByRole("dialog");
		// Beto has no stored password here: the dialog says the link will let him set one.
		expect(within(dialog).getByText(/Google o GitHub/)).toBeInTheDocument();
		await user.click(
			within(dialog).getByRole("button", { name: "Crear enlace" }),
		);
		expect(
			await within(dialog).findByDisplayValue("http://localhost/reset/tok-u2"),
		).toBeInTheDocument();
		expect(db.calls.at(-1)?.path).toBe("/admin/users/u2/password-reset");
		await user.click(within(dialog).getByRole("button", { name: "Listo" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await user.click(
			within(await rowOf("Beto Ruiz")).getByRole("button", {
				name: "Acciones de Beto Ruiz",
			}),
		);
		await user.click(
			await screen.findByRole("menuitem", {
				name: "Crear enlace para cambiar contraseña",
			}),
		);
		expect(
			screen.queryByDisplayValue("http://localhost/reset/tok-u2"),
		).toBeNull();
	});

	it("offers no reset link for an agent, for yourself, or for a disabled account", async () => {
		const { user } = await renderApp("/admin/people", {
			db: {
				...makeAdminDb(),
				users: [ana, { ...beto, disabled: true }, bot],
			},
		});
		for (const name of ["Robot", "Beto Ruiz", "Ana Perez"]) {
			const row = await rowOf(name);
			await user.click(
				within(row).getByRole("button", { name: `Acciones de ${name}` }),
			);
			await screen.findByRole("menuitem", { name: /Activar|Desactivar/ });
			expect(
				screen.queryByRole("menuitem", {
					name: "Crear enlace para cambiar contraseña",
				}),
			).toBeNull();
			await user.keyboard("{Escape}");
		}
	});

	it("makes and removes installation admins with a confirmation, and shows the last-admin 409", async () => {
		const { user, db } = await renderApp("/admin/people", {
			db: makeAdminDb(),
		});
		const beto2 = await rowOf("Beto Ruiz");
		await user.click(
			within(beto2).getByRole("button", { name: "Acciones de Beto Ruiz" }),
		);
		await user.click(
			await screen.findByRole("menuitem", {
				name: "Hacer administrador de la instalación",
			}),
		);
		await user.click(
			within(await screen.findByRole("dialog")).getByRole("button", {
				name: "Hacer administrador de la instalación",
			}),
		);
		await waitFor(() =>
			expect(db.calls).toContainEqual({
				method: "PUT",
				path: "/admin/users/u2/instance-admin",
				body: { isInstanceAdmin: true },
			}),
		);
		await waitFor(() =>
			expect(within(beto2).getAllByText("Sí").length).toBe(1),
		);
		// Take it away from Beto again, then try to leave the installation with nobody.
		await user.click(
			within(beto2).getByRole("button", { name: "Acciones de Beto Ruiz" }),
		);
		await user.click(
			await screen.findByRole("menuitem", {
				name: "Quitar administrador de la instalación",
			}),
		);
		await user.click(
			within(await screen.findByRole("dialog")).getByRole("button", {
				name: "Quitar administrador de la instalación",
			}),
		);
		await waitFor(() => expect(within(beto2).queryByText("Sí")).toBeNull());
		await user.click(
			within(await rowOf("Ana Perez")).getByRole("button", {
				name: "Acciones de Ana Perez",
			}),
		);
		await user.click(
			await screen.findByRole("menuitem", {
				name: "Quitar administrador de la instalación",
			}),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", {
				name: "Quitar administrador de la instalación",
			}),
		);
		expect(await within(dialog).findByRole("alert")).toHaveTextContent(
			"La instalación necesita al menos un administrador",
		);
	});

	it("has no accessibility violations", async () => {
		await renderApp("/admin/people", { db: makeAdminDb() });
		await screen.findByText("Beto Ruiz");
		await expectNoA11yViolations();
	});
});

describe("spaces", () => {
	it("marks a space without an active administrator and offers both ways out", async () => {
		const { user, db, path } = await renderApp("/admin/workspaces", {
			db: makeAdminDb(),
		});
		const orphan = await rowOf("Another space");
		expect(within(orphan).getByText("Sin administrador")).toBeInTheDocument();
		expect(
			within(await rowOf("Acme")).queryByText("Sin administrador"),
		).toBeNull();

		await user.click(
			within(orphan).getByRole("button", { name: "Acciones de Another space" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Hacerme administrador" }),
		);
		await waitFor(() =>
			expect(db.calls).toContainEqual({
				method: "POST",
				path: "/admin/workspaces/other/claim",
				body: undefined,
			}),
		);
		await waitFor(() =>
			expect(
				within(orphan).queryByText("Sin administrador"),
			).not.toBeInTheDocument(),
		);

		await user.click(
			within(orphan).getByRole("button", { name: "Acciones de Another space" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Abrir miembros" }),
		);
		await waitFor(() => expect(path()).toBe("/w/other/settings/members"));
	});

	it("does not offer to claim a space you already administer", async () => {
		const { user } = await renderApp("/admin/workspaces", {
			db: makeAdminDb(),
		});
		await user.click(
			within(await rowOf("Acme")).getByRole("button", {
				name: "Acciones de Acme",
			}),
		);
		await screen.findByRole("menuitem", { name: "Abrir miembros" });
		expect(
			screen.queryByRole("menuitem", { name: "Hacerme administrador" }),
		).toBeNull();
	});

	it("creates a space from a name and an address, and shows a taken address as the server says it", async () => {
		const { user, db } = await renderApp("/admin/workspaces", {
			db: makeAdminDb(),
		});
		const open = await screen.findByRole("button", { name: "Crear espacio" });
		await user.click(open);
		let dialog = await screen.findByRole("dialog", { name: "Nuevo espacio" });
		await user.type(within(dialog).getByLabelText(/Nombre/), "Sales");
		await user.type(within(dialog).getByLabelText(/Dirección/), "other");
		await user.click(
			within(dialog).getByRole("button", { name: "Crear espacio" }),
		);
		expect(
			await within(dialog).findByText("Ya existe un espacio con esa dirección"),
		).toBeInTheDocument();
		await user.clear(within(dialog).getByLabelText(/Dirección/));
		await user.type(within(dialog).getByLabelText(/Dirección/), "sales");
		await user.click(
			within(dialog).getByRole("button", { name: "Crear espacio" }),
		);
		await waitFor(() =>
			expect(db.calls.at(-1)).toMatchObject({
				method: "POST",
				path: "/workspaces",
				body: { name: "Sales", slug: "sales" },
			}),
		);
		expect(await rowOf("Sales")).toBeInTheDocument();
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(open).toHaveFocus();
		dialog = null as never;
	});

	it("has no accessibility violations", async () => {
		await renderApp("/admin/workspaces", { db: makeAdminDb() });
		await screen.findByText("Another space");
		await expectNoA11yViolations();
	});
});

describe("looking at a space as installation admin", () => {
	const withProject = {
		...makeAdminDb(),
		projects: [makeProject({ workspaceId: "w2" })],
	};

	it("shows the strip, and joining claims the space and asks for `me` again", async () => {
		const { user, db } = await renderApp("/w/other", { db: withProject });
		expect(
			await screen.findByText(
				"Estás viendo este espacio como administrador de la instalación",
			),
		).toBeInTheDocument();
		await user.click(
			screen.getByRole("button", { name: "Unirme como administrador" }),
		);
		await waitFor(() =>
			expect(db.calls).toContainEqual({
				method: "POST",
				path: "/admin/workspaces/other/claim",
				body: undefined,
			}),
		);
		await waitFor(() =>
			expect(
				screen.queryByText(
					"Estás viendo este espacio como administrador de la instalación",
				),
			).toBeNull(),
		);
		// Now it is one of their spaces.
		await user.click(
			await screen.findByRole("button", { name: /Espacio: Another space/ }),
		);
		expect(
			await screen.findByRole("menuitemcheckbox", { name: "Another space" }),
		).toBeInTheDocument();
	});

	it("does not show the strip in a space you belong to", async () => {
		await renderApp("/w/acme", { db: makeAdminDb() });
		await screen.findByRole("link", { name: "Administración" });
		expect(
			screen.queryByText(/como administrador de la instalación/),
		).toBeNull();
	});

	it("a plain member who guesses the address gets not-found, with no strip", async () => {
		await renderApp("/w/other", {
			db: {
				...makeAdminDb(),
				users: [{ ...ana, isInstanceAdmin: false }, beto, bot],
			},
		});
		expect(
			await screen.findByRole("heading", { name: "No encontramos esa página" }),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Unirme como administrador" }),
		).toBeNull();
	});

	it("an address that does not exist is not-found for an installation admin too", async () => {
		await renderApp("/w/nothing", { db: makeAdminDb() });
		expect(
			await screen.findByRole("heading", { name: "No encontramos esa página" }),
		).toBeInTheDocument();
	});
});
