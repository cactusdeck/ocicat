import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeUser } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const html = () => document.documentElement.dataset.taskView;

describe("how tasks open, in Ajustes → Personal", () => {
	it("Profile › Preferencias changes how tasks open and saves it", async () => {
		const { user, db } = await renderApp("/settings/profile");
		const select = await screen.findByRole("combobox", {
			name: "Abrir tareas en",
		});
		expect(select).toHaveTextContent("Panel lateral");
		await user.click(select);
		await user.click(
			await screen.findByRole("option", { name: "Ventana centrada" }),
		);
		expect(html()).toBe("modal");
		expect(localStorage.getItem("ocicat.taskView")).toBe("modal");
		await waitFor(() =>
			expect(db.calls.at(-1)).toMatchObject({
				method: "PATCH",
				path: "/auth/me",
				body: { taskView: "modal" },
			}),
		);
		expect(db.users.find((u) => u.id === "u1")?.taskView).toBe("modal");
		await expectNoA11yViolations();
	});

	it("comes back on arrival from the profile, whatever this browser had", async () => {
		localStorage.setItem("ocicat.taskView", "drawer");
		await renderApp("/w/acme", {
			db: {
				users: [makeUser({ taskView: "modal" }), makeUser({ id: "u2" })],
			},
		});
		await screen.findByRole("heading", { level: 1 });
		await waitFor(() => expect(html()).toBe("modal"));
		expect(localStorage.getItem("ocicat.taskView")).toBe("modal");
	});

	it("goes back when the server refuses", async () => {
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
			name: "Abrir tareas en",
		});
		await user.click(select);
		await user.click(
			await screen.findByRole("option", { name: "Ventana centrada" }),
		);
		expect(
			await screen.findByText("Algo salió mal. Inténtalo de nuevo."),
		).toBeInTheDocument();
		await waitFor(() => expect(html()).toBe("drawer"));
	});
});
