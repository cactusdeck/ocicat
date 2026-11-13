import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	makeInvitation,
	makeMember,
	makeTeam,
	makeUser,
	makeWorkspace,
} from "../../testing/fixtures";
import { renderApp } from "../../testing/render";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
/** Built per test: the fake backend mutates what it is given. */
const twoAdmins = () => ({
	members: { w1: [makeMember(ana, "admin"), makeMember(beto, "admin")] },
});

describe("leaving a workspace", () => {
	it("ends on the empty state when it was the only workspace", async () => {
		const { user, path } = await renderApp("/w/acme/settings/members", {
			db: twoAdmins(),
		});
		await user.click(
			await screen.findByRole("button", { name: "Acciones de Ana Pérez" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Salir del espacio" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Salir de Acme?",
		});
		await user.click(
			within(dialog).getByRole("button", { name: "Salir del espacio" }),
		);
		await waitFor(() => expect(path()).toBe("/"));
		expect(
			await screen.findByRole("heading", {
				name: "Aún no estás en ningún espacio",
			}),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("heading", { name: "No encontramos esa página" }),
		).not.toBeInTheDocument();
		// No workspace, so no workspace switcher pretending there is one.
		expect(
			screen.queryByRole("button", { name: /Espacio:/ }),
		).not.toBeInTheDocument();
	});

	it("ends in another workspace when there is one", async () => {
		const beta = makeWorkspace({ id: "w2", slug: "beta", name: "Beta" });
		const { user, path } = await renderApp("/w/acme/settings/members", {
			db: {
				workspaces: [makeWorkspace(), beta],
				members: { ...twoAdmins().members, w2: [makeMember(ana, "admin")] },
				teams: { w1: [], w2: [] },
			},
		});
		await user.click(
			await screen.findByRole("button", { name: "Acciones de Ana Pérez" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Salir del espacio" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", { name: "Salir del espacio" }),
		);
		await waitFor(() => expect(path()).toBe("/w/beta"));
		expect(
			await screen.findByRole("heading", { level: 1, name: "Beta" }),
		).toBeInTheDocument();
	});

	it("shows the last-admin refusal inside the dialog", async () => {
		const { user, path } = await renderApp("/w/acme/settings/members");
		await user.click(
			await screen.findByRole("button", { name: "Acciones de Ana Pérez" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Salir del espacio" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", { name: "Salir del espacio" }),
		);
		expect(await within(dialog).findByRole("alert")).toHaveTextContent(
			"al menos un administrador",
		);
		expect(path()).toBe("/w/acme/settings/members");
	});

	it("lets a plain member leave from their own row only", async () => {
		await renderApp("/w/acme/settings/members", { db: { session: "u2" } });
		await screen.findByText("Ana Pérez");
		expect(
			screen.getByRole("button", { name: "Acciones de Beto Ruiz" }),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Acciones de Ana Pérez" }),
		).not.toBeInTheDocument();
	});
});

describe("focus around destructive dialogs", () => {
	it("returns focus to the row menu when the dialog is cancelled with Escape", async () => {
		const { user } = await renderApp("/w/acme/settings/members");
		const trigger = await screen.findByRole("button", {
			name: "Acciones de Beto Ruiz",
		});
		await user.click(trigger);
		await user.click(
			await screen.findByRole("menuitem", { name: "Quitar del espacio" }),
		);
		await screen.findByRole("dialog");
		await user.keyboard("{Escape}");
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
		await waitFor(() => expect(trigger).toHaveFocus());
	});

	it("returns focus to the row menu when cancelled with the button", async () => {
		const { user } = await renderApp("/w/acme/settings/members");
		const trigger = await screen.findByRole("button", {
			name: "Acciones de Beto Ruiz",
		});
		await user.click(trigger);
		await user.click(
			await screen.findByRole("menuitem", { name: "Quitar del espacio" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
		await waitFor(() => expect(trigger).toHaveFocus());
	});

	it("moves focus to the page heading and announces a removal", async () => {
		const { user } = await renderApp("/w/acme/settings/members");
		await user.click(
			await screen.findByRole("button", { name: "Acciones de Beto Ruiz" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Quitar del espacio" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", { name: "Quitar del espacio" }),
		);
		expect(await screen.findByText("Se quitó a Beto Ruiz")).toBeInTheDocument();
		await waitFor(() =>
			expect(
				screen.queryByText("Beto Ruiz", { selector: "td *" }),
			).not.toBeInTheDocument(),
		);
		expect(
			screen.getByRole("heading", { level: 1, name: "Ajustes" }),
		).toHaveFocus();
	});

	it("does the same for deleting a team (and returns focus on cancel)", async () => {
		const { user } = await renderApp("/w/acme/settings/teams", {
			db: { teams: { w1: [makeTeam()] } },
		});
		const trigger = await screen.findByRole("button", {
			name: "Acciones del equipo Diseño",
		});
		await user.click(trigger);
		await user.click(
			await screen.findByRole("menuitem", { name: "Eliminar equipo" }),
		);
		await user.keyboard("{Escape}");
		await waitFor(() => expect(trigger).toHaveFocus());
		await user.click(trigger);
		await user.click(
			await screen.findByRole("menuitem", { name: "Eliminar equipo" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.click(
			within(dialog).getByRole("button", { name: "Eliminar equipo" }),
		);
		expect(
			await screen.findByText("Se eliminó el equipo Diseño"),
		).toBeInTheDocument();
		expect(
			screen.getByRole("heading", { level: 1, name: "Ajustes" }),
		).toHaveFocus();
	});

	it("does the same for revoking an invitation (and returns focus on cancel)", async () => {
		const { user } = await renderApp("/w/acme/settings/invitations", {
			db: { invitations: [makeInvitation()] },
		});
		const trigger = await screen.findByRole("button", {
			name: "Acciones de la invitación a nuevo@example.com",
		});
		await user.click(trigger);
		await user.click(await screen.findByRole("menuitem", { name: "Revocar" }));
		await user.keyboard("{Escape}");
		await waitFor(() => expect(trigger).toHaveFocus());
		await user.click(trigger);
		await user.click(await screen.findByRole("menuitem", { name: "Revocar" }));
		const dialog = await screen.findByRole("dialog");
		await user.click(within(dialog).getByRole("button", { name: "Revocar" }));
		expect(
			await screen.findByText("Se revocó la invitación a nuevo@example.com"),
		).toBeInTheDocument();
		expect(
			screen.getByRole("heading", { level: 1, name: "Ajustes" }),
		).toHaveFocus();
	});
});
