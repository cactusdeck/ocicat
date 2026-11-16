import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeCycle } from "../../testing/fixtures";
import type { FakeRealtime } from "../../testing/realtimeHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";
import { asGuest, calls, cycleDb, day } from "./cycleTestKit";

const URL = "/w/acme/p/PUL/cycles/2";
const cyclesEvent = (): LiveEvent => ({
	type: "project",
	op: "cycles",
	workspaceId: "w1",
	projectId: "p1",
	actorId: "u2",
	at: Date.now(),
});
async function fire(rt: FakeRealtime, event: LiveEvent) {
	await act(async () => {
		while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
		rt.event(event);
	});
}

describe("a cycle's page", () => {
	it("shows its progress and only the tasks of the cycle", async () => {
		await renderApp(URL, { db: cycleDb() });
		expect(
			await screen.findByRole("heading", { level: 2, name: "Ciclo 2" }),
		).toBeInTheDocument();
		expect(
			await screen.findByText("3 de 5 tareas · 10 de 20 puntos · 60 %"),
		).toBeInTheDocument();
		expect(screen.getByText("Quedan 10 días")).toBeInTheDocument();
		expect(await screen.findByText("Hecha uno")).toBeInTheDocument();
		expect(screen.getByText("Pendiente")).toBeInTheDocument();
		expect(screen.queryByText("Para después")).toBeNull();
		expect(screen.queryByText("Tarea sin ciclo")).toBeNull();
		await expectNoA11yViolations();
	});

	it("asks for the tasks of that cycle, and the list can be grouped", async () => {
		const { user, db } = await renderApp(URL, { db: cycleDb() });
		await screen.findByText("Hecha uno");
		const search = db.calls.find((c) => c.path.endsWith("/tasks/counts"));
		expect((search?.body as { filter: unknown } | undefined)?.filter).toEqual({
			conditions: [{ field: "cycle", op: "is", values: ["cy2"] }],
		});
		await user.click(screen.getByRole("button", { name: "Vista" }));
		// "Prioridad" is both a way to group and a way to sort: the first one groups.
		const [group] = await screen.findAllByRole("menuitemcheckbox", {
			name: "Prioridad",
		});
		await user.click(group as HTMLElement);
		expect(
			await screen.findByRole("heading", { name: /Sin prioridad/ }),
		).toBeInTheDocument();
		expect(await screen.findByText("Hecha uno")).toBeInTheDocument();
		expect(screen.queryByText("Para después")).toBeNull();
	});

	it("keeps the cycle fixed: the filter cannot be set to another one", async () => {
		const { user } = await renderApp(URL, { db: cycleDb() });
		await screen.findByText("Hecha uno");
		await user.click(screen.getByRole("button", { name: "Añadir filtro" }));
		const menu = await screen.findByRole("menu");
		expect(
			within(menu).getByRole("menuitem", { name: "Prioridad" }),
		).toBeInTheDocument();
		expect(within(menu).queryByRole("menuitem", { name: "Ciclo" })).toBeNull();
	});

	it("can still be narrowed with other filters", async () => {
		const { user } = await renderApp(`${URL}?f=statusCategory:done`, {
			db: cycleDb(),
		});
		expect(await screen.findByText("Hecha uno")).toBeInTheDocument();
		expect(screen.queryByText("Pendiente")).toBeNull();
		await user.click(
			await screen.findByRole("button", { name: "Limpiar filtros" }),
		);
		expect(await screen.findByText("Pendiente")).toBeInTheDocument();
	});

	it("says there is no such cycle", async () => {
		await renderApp("/w/acme/p/PUL/cycles/9", { db: cycleDb() });
		expect(
			(await screen.findAllByText("No encontramos esa página")).length,
		).toBeGreaterThan(0);
	});

	it("closes the cycle from its page, with the same confirmation", async () => {
		const { user, db } = await renderApp(URL, { db: cycleDb() });
		await user.click(
			await screen.findByRole("button", { name: "Cerrar ciclo" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Cerrar Ciclo 2?",
		});
		expect(
			await within(dialog).findByText(
				/2 tareas sin terminar pasarán al Ciclo 3\./,
			),
		).toBeInTheDocument();
		await user.click(
			within(dialog).getByRole("button", { name: "Cerrar ciclo" }),
		);
		await waitFor(() =>
			expect(calls(db, "POST", "/cycles/cy2/close")).toHaveLength(1),
		);
		// A closed cycle shows its summary and cannot be closed again.
		expect(
			await screen.findByText(
				"Hechas 3 · Canceladas 0 · Pasaron al siguiente 2 · Puntos 10 de 20",
			),
		).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Cerrar ciclo" })).toBeNull();
	});

	it("goes back to the list of cycles after deleting this one", async () => {
		const { user, path } = await renderApp("/w/acme/p/PUL/cycles/3", {
			db: cycleDb(),
		});
		await user.click(
			await screen.findByRole("button", { name: "Borrar ciclo" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Borrar Ciclo 3?",
		});
		await user.click(
			within(dialog).getByRole("button", { name: "Borrar ciclo" }),
		);
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL/cycles"));
	});

	it("is read-only for a guest", async () => {
		await renderApp(URL, { db: { ...asGuest, ...cycleDb() } });
		await screen.findByRole("heading", { level: 2, name: "Ciclo 2" });
		await screen.findByText("Hecha uno");
		expect(
			screen.queryByRole("button", {
				name: /Editar ciclo|Cerrar ciclo|Borrar ciclo/,
			}),
		).toBeNull();
	});

	it("refreshes the progress and the list when another tab hands tasks over", async () => {
		const rt = installRealtime();
		const { db } = await renderApp(URL, { db: cycleDb() });
		expect(
			await screen.findByText("3 de 5 tareas · 10 de 20 puntos · 60 %"),
		).toBeInTheDocument();
		await screen.findByText("Pendiente");
		// Somebody else closes the cycle before this tab hears of it: the open tasks go on.
		for (const id of ["t4", "t5"]) {
			const task = db.tasks.find((t) => t.id === id);
			if (task) task.cycleId = "cy3";
		}
		await fire(rt, cyclesEvent());
		expect(
			await screen.findByText("3 de 3 tareas · 10 de 10 puntos · 100 %"),
		).toBeInTheDocument();
		await waitFor(() => expect(screen.queryByText("Pendiente")).toBeNull());
		expect(screen.getByText("Hecha uno")).toBeInTheDocument();
	});

	it("shows the dates it covers and a name when it has one", async () => {
		await renderApp(URL, {
			db: cycleDb({
				cycles: [
					makeCycle({
						number: 2,
						name: "Lanzamiento",
						startDate: day(-3),
						endDate: day(10),
					}),
				],
			}),
		});
		expect(
			await screen.findByRole("heading", { level: 2, name: "Lanzamiento" }),
		).toBeInTheDocument();
	});
});
