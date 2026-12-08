import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { asGuest, calls } from "./cycleTestKit";

const URL = "/w/acme/p/PUL/settings/cycles";

describe("project settings: 'Ciclos'", () => {
	it("is a tab of the project settings, off until someone turns it on", async () => {
		const { user, path } = await renderApp("/w/acme/p/PUL/settings");
		await user.click(await screen.findByRole("link", { name: "Ciclos" }));
		expect(path()).toBe(URL);
		expect(
			await screen.findByRole("heading", { level: 2, name: "Ciclos" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("checkbox", { name: "Usar ciclos en este proyecto" }),
		).not.toBeChecked();
		await expectNoA11yViolations();
	});

	it("turns cycles on and the project gets its Ciclos tab", async () => {
		const { user, db } = await renderApp(URL);
		const nav = await screen.findByRole("navigation", {
			name: "Secciones del proyecto",
		});
		expect(nav).not.toHaveTextContent("Ciclos");
		await user.click(
			await screen.findByRole("checkbox", {
				name: "Usar ciclos en este proyecto",
			}),
		);
		await waitFor(() =>
			expect(calls(db, "PATCH", "/projects/p1").map((c) => c.body)).toEqual([
				{ cyclesEnabled: true },
			]),
		);
		expect(
			await within(nav).findByRole("link", { name: "Ciclos" }),
		).toBeInTheDocument();
		expect(db.cycleSettings.p1?.cyclesEnabled).toBe(true);
	});

	it("saves the length of a new cycle in weeks", async () => {
		const { user, db } = await renderApp(URL, {
			db: { cycleSettings: { p1: { cyclesEnabled: true, cycleWeeks: 2 } } },
		});
		const weeks = await screen.findByRole("combobox", {
			name: "Duración de un ciclo",
		});
		expect(weeks).toHaveTextContent("2 semanas");
		await user.click(weeks);
		await user.click(await screen.findByRole("option", { name: "3 semanas" }));
		await waitFor(() =>
			expect(calls(db, "PATCH", "/projects/p1").map((c) => c.body)).toEqual([
				{ cycleWeeks: 3 },
			]),
		);
		expect(db.cycleSettings.p1?.cycleWeeks).toBe(3);
	});

	it("shows an error when the server refuses the change", async () => {
		const { user } = await renderApp(URL, {
			db: {
				failures: {
					"PATCH /projects/p1": {
						status: 500,
						code: "internal",
						message: "Something failed",
					},
				},
			},
		});
		await user.click(
			await screen.findByRole("checkbox", {
				name: "Usar ciclos en este proyecto",
			}),
		);
		expect(await screen.findByText("Something failed")).toBeInTheDocument();
		expect(
			screen.getByRole("checkbox", { name: "Usar ciclos en este proyecto" }),
		).not.toBeChecked();
	});

	it("is read-only for someone who cannot manage the project", async () => {
		await renderApp(URL, {
			db: {
				...asGuest,
				cycleSettings: { p1: { cyclesEnabled: true, cycleWeeks: 4 } },
			},
		});
		expect(
			await screen.findByText("Como invitado solo puedes ver estos ajustes."),
		).toBeInTheDocument();
		expect(
			screen.getByRole("checkbox", { name: "Usar ciclos en este proyecto" }),
		).toBeDisabled();
		expect(
			screen.getByRole("checkbox", { name: "Usar ciclos en este proyecto" }),
		).toBeChecked();
		expect(
			screen.getByRole("combobox", { name: "Duración de un ciclo" }),
		).toBeDisabled();
	});
});
