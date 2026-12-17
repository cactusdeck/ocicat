import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { makeMember, makeUser, makeWorkspace } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { server } from "../../testing/server";

describe("shell", () => {
	it("has landmarks, one h1 and marks the current page", async () => {
		await renderApp("/w/acme");
		await screen.findByRole("heading", { level: 1, name: "Acme" });
		expect(
			screen.getByRole("navigation", { name: "Principal" }),
		).toBeInTheDocument();
		expect(screen.getByRole("main")).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Inicio" })).toHaveAttribute(
			"aria-current",
			"page",
		);
		expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
		expect(
			screen.getByRole("list", { name: "Proyectos activos" }),
		).toBeInTheDocument();
		expect(document.title).toBe("Inicio · Acme · Ocicat");
		await expectNoA11yViolations();
	});

	it("keeps the Administration link marked on every tab of Administration", async () => {
		const ana = makeUser({ isInstanceAdmin: true });
		const db = { users: [ana], members: { w1: [makeMember(ana, "admin")] } };
		for (const tab of ["people", "appearance", "mail"]) {
			await renderApp(`/admin/${tab}`, { db });
			const nav = await screen.findByRole("navigation", { name: "Principal" });
			await waitFor(() =>
				expect(
					within(nav).getByRole("link", { name: "Administración" }),
				).toHaveAttribute("aria-current", "page"),
			);
			cleanup();
		}
	});

	it("titles settings pages '<Page> · <Workspace> · Ocicat'", async () => {
		await renderApp("/w/acme/settings/teams");
		await screen.findByRole("heading", { level: 2, name: "Equipos" });
		expect(document.title).toBe("Equipos · Acme · Ocicat");
	});

	it("changes the language from the menu without reloading, title included", async () => {
		const { user, db } = await renderApp("/w/acme/settings/members");
		await screen.findByRole("heading", { level: 2, name: "Miembros" });
		expect(document.title).toBe("Miembros · Acme · Ocicat");
		await user.click(screen.getByRole("button", { name: "Menú de Ana Perez" }));
		await user.click(
			await screen.findByRole("menuitemcheckbox", { name: "English" }),
		);
		await waitFor(() => expect(document.title).toBe("Members · Acme · Ocicat"));
		expect(document.documentElement.lang).toBe("en");
		await waitFor(() =>
			expect(db.calls.at(-1)).toMatchObject({
				path: "/auth/me",
				body: { locale: "en" },
			}),
		);
	});

	it("switches the theme from the menu", async () => {
		const { user } = await renderApp("/w/acme");
		await user.click(
			await screen.findByRole("button", { name: "Menú de Ana Perez" }),
		);
		await user.click(
			await screen.findByRole("menuitemcheckbox", { name: "Oscuro" }),
		);
		expect(document.documentElement.dataset.theme).toBe("dark");
	});

	it("signs out and lands on the login", async () => {
		const { user, path, db } = await renderApp("/w/acme");
		await user.click(
			await screen.findByRole("button", { name: "Menú de Ana Perez" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Cerrar sesión" }),
		);
		await screen.findByRole("heading", { name: "Inicia sesión" });
		expect(path()).toBe("/login");
		expect(db.session).toBeNull();
	});

	it("goes to the profile from the menu", async () => {
		const { user, path } = await renderApp("/w/acme");
		await user.click(
			await screen.findByRole("button", { name: "Menú de Ana Perez" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Perfil" }));
		await waitFor(() => expect(path()).toBe("/settings/profile"));
	});

	it("sends a session that ended mid-use to the login with next", async () => {
		const { db, user, path } = await renderApp("/w/acme/settings/members");
		await screen.findByText("Beto Ruiz");
		db.session = null;
		await user.click(
			screen.getByRole("combobox", { name: "Rol de Beto Ruiz" }),
		);
		await user.click(await screen.findByRole("option", { name: "Invitado" }));
		await screen.findByRole("heading", { name: "Inicia sesión" });
		expect(path()).toBe("/login?next=%2Fw%2Facme%2Fsettings%2Fmembers");
	});

	it("a slow screen change shows the loading mark after 300 ms, not before", async () => {
		// An installation admin opens a space they do not belong to: the shell asks for it first.
		const ana = makeUser({ isInstanceAdmin: true });
		const other = makeWorkspace({ id: "w2", slug: "other", name: "Other" });
		await renderApp("/w/other", {
			db: {
				users: [ana],
				workspaces: [makeWorkspace(), other],
				members: { w1: [makeMember(ana, "admin")], w2: [] },
			},
		});
		server.use(
			http.get("*/api/v1/workspaces/other", () => new Promise(() => {})),
		);
		const main = await screen.findByRole("main");
		const started = performance.now();
		expect(within(main).queryByRole("status", { name: "Cargando" })).toBeNull();
		const mark = await within(main).findByRole(
			"status",
			{ name: "Cargando" },
			{ timeout: 2000 },
		);
		expect(performance.now() - started).toBeGreaterThanOrEqual(250);
		// The Ocicat mark, not the small spinner.
		expect(mark.querySelectorAll("polygon")).toHaveLength(5);
	});
});
