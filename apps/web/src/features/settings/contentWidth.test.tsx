import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeUser } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const html = () => document.documentElement.dataset.contentWidth;

describe("content width in Ajustes → Personal", () => {
	it("applies at once, is kept in the browser and saved in the profile", async () => {
		const { user, db } = await renderApp("/settings/profile");
		const select = await screen.findByRole("combobox", {
			name: "Ancho del contenido",
		});
		expect(select).toHaveTextContent("Ajustado");
		await user.click(select);
		await user.click(
			await screen.findByRole("option", { name: "Ancho completo" }),
		);
		expect(html()).toBe("full");
		expect(localStorage.getItem("ocicat.contentWidth")).toBe("full");
		await waitFor(() =>
			expect(db.calls.at(-1)).toMatchObject({
				method: "PATCH",
				path: "/auth/me",
				body: { contentWidth: "full" },
			}),
		);
		expect(db.users.find((u) => u.id === "u1")?.contentWidth).toBe("full");
		await expectNoA11yViolations();
	});

	it("comes back on arrival from the profile, whatever this browser had", async () => {
		localStorage.setItem("ocicat.contentWidth", "contained");
		await renderApp("/w/acme", {
			db: {
				users: [makeUser({ contentWidth: "full" }), makeUser({ id: "u2" })],
			},
		});
		await screen.findByRole("heading", { level: 1 });
		await waitFor(() => expect(html()).toBe("full"));
		expect(localStorage.getItem("ocicat.contentWidth")).toBe("full");
	});

	it("goes back to the previous width when the save fails", async () => {
		const { user } = await renderApp("/settings/profile", {
			db: {
				failures: {
					"PATCH /auth/me": {
						status: 500,
						code: "internal",
						message: "Error",
					},
				},
			},
		});
		const select = await screen.findByRole("combobox", {
			name: "Ancho del contenido",
		});
		await user.click(select);
		await user.click(
			await screen.findByRole("option", { name: "Ancho completo" }),
		);
		expect(
			await screen.findByText("Algo salió mal. Inténtalo de nuevo."),
		).toBeInTheDocument();
		await waitFor(() => expect(html()).toBe("contained"));
	});
});
