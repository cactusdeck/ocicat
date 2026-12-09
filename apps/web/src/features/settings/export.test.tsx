import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeMember, makeUser } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const PAGE = "/w/acme/settings/integrations/export";

describe("'Integraciones → Exportar'", () => {
	it("downloads the whole workspace as JSON or CSV with ordinary links", async () => {
		await renderApp(PAGE);
		expect(
			await screen.findByRole("heading", { level: 2, name: "Exportar" }),
		).toBeInTheDocument();
		const json = screen.getByRole("link", { name: "Descargar JSON" });
		expect(json).toHaveAttribute("href", "/api/v1/workspaces/w1/export.json");
		expect(json).toHaveAttribute("download");
		const csv = screen.getByRole("link", { name: "Descargar CSV" });
		expect(csv).toHaveAttribute("href", "/api/v1/workspaces/w1/export.csv");
		expect(csv).toHaveAttribute("download");
		expect(json).toHaveAccessibleDescription(/formato ocicat-export/);
		expect(csv).toHaveAccessibleDescription(/Una fila por tarea/);
		// The server's limits, said where the downloads start.
		for (const link of [json, csv])
			expect(link).toHaveAccessibleDescription(
				/hasta 2 descargas a la vez.*más de 10 minutos se corta/,
			);
		expect(
			screen.getByText(/usa «Exportar» en la cabecera del proyecto/),
		).toBeInTheDocument();
	});

	it("is only for the workspace's admins", async () => {
		const { path } = await renderApp(PAGE, {
			db: {
				members: { w1: [makeMember(ana, "member"), makeMember(beto, "admin")] },
			},
		});
		await waitFor(() => expect(path()).toBe("/w/acme/settings/members"));
	});

	it("has no accessibility violations, in light and in dark, and speaks English", async () => {
		const { view } = await renderApp(PAGE);
		await screen.findByRole("link", { name: "Descargar JSON" });
		await expectNoA11yViolations();
		document.documentElement.dataset.theme = "dark";
		try {
			await expectNoA11yViolations();
		} finally {
			delete document.documentElement.dataset.theme;
		}
		view.unmount();
		await renderApp(PAGE, {
			db: { users: [{ ...ana, locale: "en" }, beto] },
			locale: "en",
		});
		expect(
			await screen.findByRole("link", { name: "Download JSON" }),
		).toBeInTheDocument();
	});
});

describe("Exportar in the project's header", () => {
	const PROJECT = "/w/acme/p/PUL/board";
	const exportMenu = async (
		user: Awaited<ReturnType<typeof renderApp>>["user"],
	) => {
		await user.click(await screen.findByRole("button", { name: "Exportar" }));
		return within(await screen.findByRole("menu"));
	};

	it("offers the project as JSON or CSV, as links", async () => {
		const { user } = await renderApp(PROJECT);
		const menu = await exportMenu(user);
		const items = menu.getAllByRole("menuitem");
		expect(items.map((i) => i.textContent)).toEqual([
			"Descargar JSON",
			"Descargar CSV",
		]);
		expect(items[0]).toHaveAttribute("href", "/api/v1/projects/p1/export.json");
		expect(items[1]).toHaveAttribute("href", "/api/v1/projects/p1/export.csv");
		for (const item of items) expect(item).toHaveAttribute("download");
		expect(menu.getByText("Hasta 2 descargas a la vez")).toBeInTheDocument();
	});

	it("is there for a guest who reads the project, and for an archived one", async () => {
		const { user } = await renderApp("/w/acme/p/OLD/board", {
			db: {
				members: { w1: [makeMember(ana, "guest"), makeMember(beto, "admin")] },
				guestGrants: ["p3"],
			},
		});
		const menu = await exportMenu(user);
		expect(
			menu.getByRole("menuitem", { name: "Descargar CSV" }),
		).toHaveAttribute("href", "/api/v1/projects/p3/export.csv");
	});

	it("opens from the keyboard and Escape gives the focus back", async () => {
		const { user } = await renderApp(PROJECT);
		const button = await screen.findByRole("button", { name: "Exportar" });
		button.focus();
		await user.keyboard("{Enter}");
		const menu = await screen.findByRole("menu");
		await waitFor(() =>
			expect(
				within(menu).getByRole("menuitem", { name: "Descargar JSON" }),
			).toHaveFocus(),
		);
		await user.keyboard("{ArrowDown}");
		expect(
			within(menu).getByRole("menuitem", { name: "Descargar CSV" }),
		).toHaveFocus();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		expect(button).toHaveFocus();
		await expectNoA11yViolations();
	});
});
