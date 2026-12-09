import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeUser } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const html = () => document.documentElement.dataset.density;

describe("density in Ajustes → Personal", () => {
	it("applies at once, is kept in the browser and saved in the profile", async () => {
		const { user, db } = await renderApp("/settings/profile");
		const select = await screen.findByRole("combobox", { name: "Densidad" });
		expect(select).toHaveTextContent("Cómoda");
		await user.click(select);
		await user.click(await screen.findByRole("option", { name: "Compacta" }));
		expect(html()).toBe("compact");
		expect(localStorage.getItem("ocicat.density")).toBe("compact");
		await waitFor(() =>
			expect(db.calls.at(-1)).toMatchObject({
				method: "PATCH",
				path: "/auth/me",
				body: { density: "compact" },
			}),
		);
		expect(db.users.find((u) => u.id === "u1")?.density).toBe("compact");
		await expectNoA11yViolations();
	});

	it("comes back on arrival from the profile, whatever this browser had", async () => {
		localStorage.setItem("ocicat.density", "comfortable");
		await renderApp("/w/acme", {
			db: { users: [makeUser({ density: "compact" }), makeUser({ id: "u2" })] },
		});
		await screen.findByRole("heading", { level: 1 });
		await waitFor(() => expect(html()).toBe("compact"));
		expect(localStorage.getItem("ocicat.density")).toBe("compact");
	});

	it("goes back to the previous density when the save fails", async () => {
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
		const select = await screen.findByRole("combobox", { name: "Densidad" });
		await user.click(select);
		await user.click(await screen.findByRole("option", { name: "Compacta" }));
		expect(
			await screen.findByText("Algo salió mal. Inténtalo de nuevo."),
		).toBeInTheDocument();
		await waitFor(() => expect(html()).toBe("comfortable"));
	});
});
