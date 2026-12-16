import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	makeInvitation,
	makeMember,
	makeTeam,
	makeUser,
} from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});

/** Beto is a plain member; Ana is the admin. */
const asBeto = { session: "u2" };

describe("members", () => {
	it("lists people with role and teams", async () => {
		await renderApp("/w/acme/settings/members", {
			db: {
				teams: {
					w1: [makeTeam({ id: "t1", name: "Design", memberIds: ["u2"] })],
				},
				members: {
					w1: [makeMember(ana, "admin"), makeMember(beto, "member", ["t1"])],
				},
			},
		});
		const row = (await screen.findByText("Beto Ruiz")).closest(
			"tr",
		) as HTMLElement;
		expect(within(row).getByText("beto@example.com")).toBeInTheDocument();
		expect(await within(row).findByText("Design")).toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("changes a role in place", async () => {
		const { user, db } = await renderApp("/w/acme/settings/members");
		await user.click(
			await screen.findByRole("combobox", { name: "Rol de Beto Ruiz" }),
		);
		await user.click(await screen.findByRole("option", { name: "Invitado" }));
		await waitFor(() => expect(db.members.w1?.[1]?.role).toBe("guest"));
	});

	it("shows the 409 about the last admin as it arrives and leaves the row alone", async () => {
		const { user } = await renderApp("/w/acme/settings/members");
		await user.click(
			await screen.findByRole("combobox", { name: "Rol de Ana Perez" }),
		);
		await user.click(await screen.findByRole("option", { name: "Miembro" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"El espacio necesita al menos un administrador",
		);
		expect(
			screen.getByRole("combobox", { name: "Rol de Ana Perez" }),
		).toHaveTextContent("Admin");
	});

	it("removes a person after a confirmation that names them", async () => {
		const { user, db } = await renderApp("/w/acme/settings/members");
		await user.click(
			await screen.findByRole("button", { name: "Acciones de Beto Ruiz" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Quitar del espacio" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Quitar a Beto Ruiz?",
		});
		await user.click(
			within(dialog).getByRole("button", { name: "Quitar del espacio" }),
		);
		await waitFor(() =>
			expect(screen.queryByText("Beto Ruiz")).not.toBeInTheDocument(),
		);
		expect(db.members.w1).toHaveLength(1);
		expect(
			screen.getByRole("button", { name: "Acciones de Ana Perez" }),
		).toBeInTheDocument();
	});

	it("creates a password-change link to copy", async () => {
		const { user } = await renderApp("/w/acme/settings/members");
		await user.click(
			await screen.findByRole("button", { name: "Acciones de Beto Ruiz" }),
		);
		await user.click(
			await screen.findByRole("menuitem", {
				name: "Crear enlace para cambiar contraseña",
			}),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", { name: "Crear enlace" }),
		);
		expect(
			await within(dialog).findByDisplayValue("http://localhost/reset/tok-u2"),
		).toHaveAttribute("readonly");
		expect(
			within(dialog).getByRole("button", { name: "Copiar" }),
		).toBeInTheDocument();
	});

	it("shows the server's refusal inside the dialog", async () => {
		const { user } = await renderApp("/w/acme/settings/members", {
			db: {
				failures: {
					"POST /workspaces/w1/members/u2/password-reset": {
						status: 403,
						code: "forbidden",
						message: "Only an installation administrator can do that",
					},
				},
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Acciones de Beto Ruiz" }),
		);
		await user.click(
			await screen.findByRole("menuitem", {
				name: "Crear enlace para cambiar contraseña",
			}),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", { name: "Crear enlace" }),
		);
		expect(await within(dialog).findByRole("alert")).toHaveTextContent(
			"Only an installation administrator can do that",
		);
	});

	it("is read-only for a plain member", async () => {
		await renderApp("/w/acme/settings/members", { db: asBeto });
		await screen.findByText("Ana Perez");
		expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Acciones de Ana Perez" }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("link", { name: "Invitaciones" }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("link", { name: "Espacio" }),
		).not.toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("shows an inline retry when the list fails", async () => {
		const { user, db } = await renderApp("/w/acme/settings/members", {
			db: {
				failures: {
					"GET /workspaces/w1/members": {
						status: 500,
						code: "internal",
						message: "x",
					},
				},
			},
		});
		expect(
			await screen.findByText(
				"No se pudo cargar la lista de miembros",
				undefined,
				{ timeout: 4000 },
			),
		).toBeInTheDocument();
		delete db.failures["GET /workspaces/w1/members"];
		await user.click(screen.getByRole("button", { name: "Reintentar" }));
		expect(await screen.findByText("Beto Ruiz")).toBeInTheDocument();
	});
});

describe("guards inside the workspace", () => {
	it("sends a member away from admin-only pages", async () => {
		const { path } = await renderApp("/w/acme/settings/invitations", {
			db: asBeto,
		});
		await screen.findByRole("heading", { level: 2, name: "Miembros" });
		expect(path()).toBe("/w/acme/settings/members");
	});

	it("does not offer the invite button to a member", async () => {
		await renderApp("/w/acme", { db: asBeto });
		await screen.findByRole("heading", { level: 1, name: "Acme" });
		expect(
			screen.queryByRole("button", { name: "Invitar" }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("link", { name: "Invitar personas" }),
		).not.toBeInTheDocument();
	});

	it("tells a stranger the workspace is not there", async () => {
		await renderApp("/w/other");
		expect(
			await screen.findByRole("heading", { name: "No encontramos esa página" }),
		).toBeInTheDocument();
	});
});

describe("invitations", () => {
	it("lists current invitations and revokes one after confirming", async () => {
		const { user, db } = await renderApp("/w/acme/settings/invitations", {
			db: {
				invitations: [
					makeInvitation(),
					makeInvitation({ id: "i2", email: null, role: "guest" }),
				],
			},
		});
		expect(await screen.findByText("new@example.com")).toBeInTheDocument();
		expect(screen.getByText("Enlace abierto")).toBeInTheDocument();
		await user.click(
			screen.getByRole("button", {
				name: "Acciones de la invitación a new@example.com",
			}),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Revocar" }));
		const dialog = await screen.findByRole("dialog", {
			name: "¿Revocar la invitación a new@example.com?",
		});
		await user.click(within(dialog).getByRole("button", { name: "Revocar" }));
		await waitFor(() =>
			expect(screen.queryByText("new@example.com")).not.toBeInTheDocument(),
		);
		expect(db.invitations).toHaveLength(1);
	});

	it("shows the link and the no-mail notice after inviting by email", async () => {
		const { user, db } = await renderApp("/w/acme/settings/invitations");
		await user.click(await screen.findByRole("button", { name: "Invitar" }));
		const dialog = await screen.findByRole("dialog");
		await user.type(
			within(dialog).getByLabelText(/Correo electrónico/),
			"nora@example.com",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear invitación" }),
		);
		expect(
			await within(dialog).findByDisplayValue(/\/invite\/tok-/),
		).toBeInTheDocument();
		expect(
			within(dialog).getByText(
				"Este Ocicat no tiene correo configurado: comparte tú el enlace.",
			),
		).toBeInTheDocument();
		expect(
			within(dialog).getByRole("button", { name: "Copiar" }),
		).toBeInTheDocument();
		expect(db.calls.at(-1)?.body).toEqual({
			email: "nora@example.com",
			role: "member",
			teamIds: [],
		});
		await expectNoA11yViolations();
	});

	it("does not claim mail is missing when it was sent", async () => {
		const { user } = await renderApp("/w/acme/settings/invitations", {
			db: { emailed: true },
		});
		await user.click(await screen.findByRole("button", { name: "Invitar" }));
		const dialog = await screen.findByRole("dialog");
		await user.type(
			within(dialog).getByLabelText(/Correo electrónico/),
			"nora@example.com",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear invitación" }),
		);
		expect(
			await within(dialog).findByText(
				"Le enviamos el enlace a nora@example.com. Solo llega a esa dirección.",
			),
		).toBeInTheDocument();
		expect(
			within(dialog).queryByText(/no tiene correo configurado/),
		).not.toBeInTheDocument();
		// Only the mail carries the link: nothing to copy here.
		expect(
			within(dialog).queryByRole("textbox", { name: "Enlace de invitación" }),
		).not.toBeInTheDocument();
		expect(within(dialog).queryByText(/\/invite\//)).not.toBeInTheDocument();
	});

	it("creates an open link with a role and teams, never admin", async () => {
		const { user, db } = await renderApp("/w/acme/settings/invitations", {
			db: { teams: { w1: [makeTeam()] } },
		});
		await user.click(await screen.findByRole("button", { name: "Invitar" }));
		const dialog = await screen.findByRole("dialog");
		await user.click(within(dialog).getByRole("tab", { name: "Por enlace" }));
		await user.click(within(dialog).getByRole("combobox", { name: /Rol/ }));
		expect(
			screen.queryByRole("option", { name: "Admin" }),
		).not.toBeInTheDocument();
		await user.click(await screen.findByRole("option", { name: "Miembro" }));
		await user.click(within(dialog).getByRole("checkbox", { name: "Design" }));
		await user.click(
			within(dialog).getByRole("button", { name: "Crear enlace" }),
		);
		await within(dialog).findByDisplayValue(/\/invite\/tok-/);
		expect(db.calls.at(-1)?.body).toEqual({ role: "member", teamIds: ["t1"] });
		expect(
			within(dialog).queryByText(/no tiene correo configurado/),
		).not.toBeInTheDocument();
	});

	it("an open link for guests hides teams: nothing is sent that the server would refuse", async () => {
		const { user, db } = await renderApp("/w/acme/settings/invitations", {
			db: { teams: { w1: [makeTeam()] } },
		});
		await user.click(await screen.findByRole("button", { name: "Invitar" }));
		const dialog = await screen.findByRole("dialog");
		await user.click(within(dialog).getByRole("tab", { name: "Por enlace" }));
		await user.click(within(dialog).getByRole("checkbox", { name: "Design" }));
		await user.click(within(dialog).getByRole("combobox", { name: /Rol/ }));
		await user.click(await screen.findByRole("option", { name: "Invitado" }));
		expect(
			within(dialog).getByRole("checkbox", { name: "Design" }),
		).toBeDisabled();
		await user.click(
			within(dialog).getByRole("button", { name: "Crear enlace" }),
		);
		await within(dialog).findByDisplayValue(/\/invite\/tok-/);
		expect(db.calls.at(-1)?.body).toEqual({ role: "guest", teamIds: [] });
	});

	it("validates the email before sending", async () => {
		const { user, db } = await renderApp("/w/acme/settings/invitations");
		await user.click(await screen.findByRole("button", { name: "Invitar" }));
		const dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", { name: "Crear invitación" }),
		);
		expect(
			within(dialog).getByText("Este campo es obligatorio"),
		).toBeInTheDocument();
		expect(db.calls).toHaveLength(0);
	});
});

describe("teams", () => {
	it("creates a team and shows it", async () => {
		const { user } = await renderApp("/w/acme/settings/teams");
		expect(await screen.findByText("Aún no hay equipos")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Nuevo equipo" }));
		const dialog = await screen.findByRole("dialog");
		await user.type(
			within(dialog).getByLabelText(/Nombre del equipo/),
			"Producto",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear equipo" }),
		);
		expect(await screen.findByText("Producto")).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
	});

	it("renames, adds a person and deletes", async () => {
		const { user, db } = await renderApp("/w/acme/settings/teams", {
			db: { teams: { w1: [makeTeam()] } },
		});
		await user.click(
			await screen.findByRole("button", { name: "Acciones del equipo Design" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Renombrar" }),
		);
		let dialog = await screen.findByRole("dialog", {
			name: "Renombrar equipo",
		});
		const input = within(dialog).getByLabelText(/Nombre del equipo/);
		await user.clear(input);
		await user.type(input, "Design UX");
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		expect(await screen.findByText("Design UX")).toBeInTheDocument();

		await user.click(
			screen.getByRole("button", { name: "Acciones del equipo Design UX" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Añadir o quitar personas" }),
		);
		dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("checkbox", { name: /Beto Ruiz/ }),
		);
		await waitFor(() => expect(db.teams.w1?.[0]?.memberIds).toEqual(["u2"]));
		await user.click(within(dialog).getByRole("button", { name: "Listo" }));

		await user.click(
			screen.getByRole("button", { name: "Acciones del equipo Design UX" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Eliminar equipo" }),
		);
		dialog = await screen.findByRole("dialog", {
			name: "¿Eliminar el equipo Design UX?",
		});
		await user.click(
			within(dialog).getByRole("button", { name: "Eliminar equipo" }),
		);
		await waitFor(() =>
			expect(screen.queryByText("Design UX")).not.toBeInTheDocument(),
		);
	});

	it("is read-only for a member", async () => {
		await renderApp("/w/acme/settings/teams", {
			db: { ...asBeto, teams: { w1: [makeTeam()] } },
		});
		await screen.findByText("Design");
		expect(
			screen.queryByRole("button", { name: /Nuevo equipo|Acciones/ }),
		).not.toBeInTheDocument();
		await expectNoA11yViolations();
	});
});

describe("workspace settings", () => {
	it("saves name and address and follows the new address", async () => {
		const { user, path, db } = await renderApp("/w/acme/settings/workspace");
		const name = await screen.findByLabelText(/Nombre/);
		const save = screen.getByRole("button", { name: "Guardar" });
		expect(save).toBeDisabled();
		await user.clear(name);
		await user.type(name, "Acme Labs");
		const slug = screen.getByLabelText(/Dirección/);
		await user.clear(slug);
		await user.type(slug, "acme-labs");
		await user.click(save);
		await waitFor(() => expect(path()).toBe("/w/acme-labs/settings/workspace"));
		expect(db.calls.at(-1)?.body).toEqual({
			name: "Acme Labs",
			slug: "acme-labs",
		});
		await expectNoA11yViolations();
	});

	it("flags an invalid address before sending", async () => {
		const { user, db } = await renderApp("/w/acme/settings/workspace");
		const slug = await screen.findByLabelText(/Dirección/);
		await user.clear(slug);
		await user.type(slug, "-mal-");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		expect(
			screen.getByText(/Solo minúsculas, números y guiones/),
		).toBeInTheDocument();
		expect(db.calls).toHaveLength(0);
	});
});

describe("profile", () => {
	it("saves the name", async () => {
		const { user, db } = await renderApp("/settings/profile");
		const name = await screen.findByLabelText(/Tu nombre/);
		await user.clear(name);
		await user.type(name, "Ana M. Perez");
		await user.click(screen.getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(db.calls.at(-1)?.body).toEqual({ name: "Ana M. Perez" }),
		);
		await expectNoA11yViolations();
	});

	it("changes the password and clears the fields", async () => {
		const { user, db } = await renderApp("/settings/profile");
		await user.type(
			await screen.findByLabelText(/Contraseña actual/),
			"correct-horse-1",
		);
		await user.type(
			screen.getByLabelText(/^Contraseña nueva/),
			"a-long-password-1",
		);
		await user.type(
			screen.getByLabelText(/Repite la contraseña nueva/),
			"a-long-password-1",
		);
		await user.click(
			screen.getByRole("button", { name: "Cambiar contraseña" }),
		);
		await waitFor(() => expect(db.passwords.u1).toBe("a-long-password-1"));
		await waitFor(() =>
			expect(screen.getByLabelText(/Contraseña actual/)).toHaveValue(""),
		);
	});

	it("puts a wrong current password on its field", async () => {
		const { user } = await renderApp("/settings/profile");
		await user.type(await screen.findByLabelText(/Contraseña actual/), "wrong");
		await user.type(
			screen.getByLabelText(/^Contraseña nueva/),
			"a-long-password-1",
		);
		await user.type(
			screen.getByLabelText(/Repite la contraseña nueva/),
			"a-long-password-1",
		);
		await user.click(
			screen.getByRole("button", { name: "Cambiar contraseña" }),
		);
		expect(
			await screen.findByText("La contraseña actual no es correcta"),
		).toBeInTheDocument();
		expect(screen.getByLabelText(/Contraseña actual/)).toHaveAttribute(
			"aria-invalid",
			"true",
		);
	});

	it("shows the translated rate-limit text", async () => {
		const { user } = await renderApp("/settings/profile", {
			db: {
				failures: {
					"POST /auth/password": {
						status: 429,
						code: "rate_limited",
						message:
							"Demasiados intentos. Vuelve a intentarlo en unos minutos.",
					},
				},
			},
		});
		await user.type(
			await screen.findByLabelText(/Contraseña actual/),
			"correct-horse-1",
		);
		await user.type(
			screen.getByLabelText(/^Contraseña nueva/),
			"a-long-password-1",
		);
		await user.type(
			screen.getByLabelText(/Repite la contraseña nueva/),
			"a-long-password-1",
		);
		await user.click(
			screen.getByRole("button", { name: "Cambiar contraseña" }),
		);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Espera unos minutos",
		);
	});
});
