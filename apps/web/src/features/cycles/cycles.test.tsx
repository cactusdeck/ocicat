import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeCycle } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { formatCalendarDate } from "../tasks/taskDates";
import { asGuest, calls, cycleDb, day } from "./cycleTestKit";

const dateText = (d: string) => formatCalendarDate(d, "es");

const URL = "/w/acme/p/PUL/cycles";
const item = async (name: string) => screen.findByRole("listitem", { name });

describe("the Ciclos tab", () => {
	it("is in the project's tabs only while cycles are on", async () => {
		const off = await renderApp("/w/acme/p/PUL/list");
		const nav = await screen.findByRole("navigation", {
			name: "Secciones del proyecto",
		});
		expect(
			within(nav).getByRole("link", { name: "Lista" }),
		).toBeInTheDocument();
		expect(within(nav).queryByRole("link", { name: "Ciclos" })).toBeNull();
		off.view.unmount();

		const { user, path } = await renderApp("/w/acme/p/PUL/list", {
			db: cycleDb(),
		});
		await user.click(await screen.findByRole("link", { name: "Ciclos" }));
		expect(path()).toBe(URL);
		expect(
			await screen.findByRole("heading", { level: 2, name: "Ciclos" }),
		).toBeInTheDocument();
	});

	it("says cycles are off when the address is opened anyway", async () => {
		await renderApp(URL);
		expect(
			await screen.findByText("Los ciclos están apagados en este proyecto."),
		).toBeInTheDocument();
		expect(
			screen.getByRole("link", { name: "Activar ciclos en los ajustes" }),
		).toHaveAttribute("href", "/w/acme/p/PUL/settings/cycles");
	});

	it("puts the active cycle on top with its progress, then the next ones and the closed ones", async () => {
		await renderApp(URL, { db: cycleDb() });
		const active = await item("Ciclo 2");
		expect(
			await within(active).findByText("3 de 5 tareas · 10 de 20 puntos · 60 %"),
		).toBeInTheDocument();
		expect(within(active).getByText("Quedan 10 días")).toBeInTheDocument();
		// One entry per status category, with its number of tasks.
		const legend = within(active).getByRole("list", {
			name: "Tareas por categoría",
		});
		expect(within(legend).getByText("Sin empezar 1")).toBeInTheDocument();
		expect(within(legend).getByText("En curso 1")).toBeInTheDocument();
		expect(within(legend).getByText("Hecho 3")).toBeInTheDocument();
		expect(within(legend).getByText("Cancelado 0")).toBeInTheDocument();
		expect(
			within(active).getByRole("link", { name: "Ciclo 2" }),
		).toHaveAttribute("href", "/w/acme/p/PUL/cycles/2");

		const headings = screen
			.getAllByRole("heading", { level: 3 })
			.map((h) => h.textContent);
		expect(headings).toEqual(["Activo", "Próximos", "Cerrados"]);
		const next = await item("Ciclo 3");
		expect(within(next).getByText("Empieza en 11 días")).toBeInTheDocument();
		const closed = await item("Ciclo 1");
		expect(
			within(closed).getByText(
				"Hechas 5 · Canceladas 1 · Pasaron al siguiente 2 · Puntos 12 de 20",
			),
		).toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("names a cycle by its name when it has one", async () => {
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
		expect(await item("Lanzamiento")).toBeInTheDocument();
	});

	it("shows a failed load with a retry", async () => {
		await renderApp(URL, {
			db: {
				...cycleDb(),
				failures: {
					"GET /projects/p1/cycles": {
						status: 500,
						code: "internal",
						message: "Algo falló",
					},
				},
			},
		});
		expect(
			await screen.findByText("No pudimos cargar los ciclos"),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Reintentar" }),
		).toBeInTheDocument();
	});

	it("asks the server for the day of the browser", async () => {
		const { db } = await renderApp(URL, { db: cycleDb() });
		await item("Ciclo 2");
		expect(db.reads).toContain("/projects/p1/cycles");
		expect(db.reads).toContain("/cycles/cy2");
	});

	it("creates a cycle that starts the day after the last one, with the project's length", async () => {
		const { user, db } = await renderApp(URL, { db: cycleDb() });
		await user.click(
			await screen.findByRole("button", { name: "Nuevo ciclo" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nuevo ciclo" });
		expect(within(dialog).getByLabelText("Empieza")).toHaveValue(day(25));
		expect(within(dialog).getByLabelText("Termina")).toHaveValue(day(38));
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre (opcional)" }),
			"Sprint de otoño",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear ciclo" }),
		);
		await waitFor(() =>
			expect(
				calls(db, "POST", "/projects/p1/cycles").map((c) => c.body),
			).toEqual([
				{ name: "Sprint de otoño", startDate: day(25), endDate: day(38) },
			]),
		);
		expect(await item("Sprint de otoño")).toBeInTheDocument();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("starts the first cycle today", async () => {
		const { user } = await renderApp(URL, {
			db: { cycleSettings: { p1: { cyclesEnabled: true, cycleWeeks: 1 } } },
		});
		expect(
			await screen.findByText("Este proyecto aún no tiene ciclos."),
		).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Nuevo ciclo" }));
		const dialog = await screen.findByRole("dialog", { name: "Nuevo ciclo" });
		expect(within(dialog).getByLabelText("Empieza")).toHaveValue(day(0));
		expect(within(dialog).getByLabelText("Termina")).toHaveValue(day(6));
	});

	it("checks the dates before sending and shows what the server refuses", async () => {
		const { user, db } = await renderApp(URL, { db: cycleDb() });
		await user.click(
			await screen.findByRole("button", { name: "Nuevo ciclo" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nuevo ciclo" });
		const end = within(dialog).getByLabelText("Termina");
		await user.clear(end);
		await user.type(end, day(20));
		await user.click(
			within(dialog).getByRole("button", { name: "Crear ciclo" }),
		);
		// day(20) is before the start (day(25)): said at the field, nothing sent.
		expect(
			await within(dialog).findByText(
				"El ciclo no puede terminar antes de empezar",
			),
		).toBeInTheDocument();
		expect(calls(db, "POST", "/projects/p1/cycles")).toHaveLength(0);
		// Overlapping the next cycle comes back from the server and is shown in the dialog.
		const start = within(dialog).getByLabelText("Empieza");
		await user.clear(start);
		await user.type(start, day(20));
		await user.clear(end);
		await user.type(end, day(30));
		await user.click(
			within(dialog).getByRole("button", { name: "Crear ciclo" }),
		);
		expect(
			await within(dialog).findByText("Las fechas se solapan con el Ciclo 3"),
		).toBeInTheDocument();
	});

	it("edits the name and the dates of a cycle", async () => {
		const { user, db } = await renderApp(URL, { db: cycleDb() });
		const row = await item("Ciclo 3");
		await user.click(
			within(row).getByRole("button", { name: "Editar Ciclo 3" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Editar ciclo" });
		expect(within(dialog).getByLabelText("Empieza")).toHaveValue(day(11));
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre (opcional)" }),
			"Cierre",
		);
		const end = within(dialog).getByLabelText("Termina");
		await user.clear(end);
		await user.type(end, day(20));
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(calls(db, "PATCH", "/cycles/cy3").map((c) => c.body)).toEqual([
				{ name: "Cierre", endDate: day(20) },
			]),
		);
		expect(await item("Cierre")).toBeInTheDocument();
	});

	it("does not offer to edit a closed cycle", async () => {
		await renderApp(URL, { db: cycleDb() });
		const closed = await item("Ciclo 1");
		expect(
			within(closed).queryByRole("button", { name: /Editar|Cerrar|Borrar/ }),
		).toBeNull();
	});

	it("says how many open tasks pass to which cycle before closing, then closes", async () => {
		const { user, db } = await renderApp(URL, { db: cycleDb() });
		const row = await item("Ciclo 2");
		await user.click(
			within(row).getByRole("button", { name: "Cerrar Ciclo 2" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Cerrar Ciclo 2?",
		});
		expect(
			await within(dialog).findByText(
				/2 tareas sin terminar pasarán al Ciclo 3\./,
			),
		).toBeInTheDocument();
		// It closes before its planned end: it gives back the days it did not use.
		expect(
			within(dialog).getByText(
				new RegExp(
					`Se cierra antes de tiempo: quedará del ${dateText(day(-3))} al ${dateText(day(-1))}\\.`,
				),
			),
		).toBeInTheDocument();
		await user.click(
			within(dialog).getByRole("button", { name: "Cerrar ciclo" }),
		);
		await waitFor(() =>
			expect(calls(db, "POST", "/cycles/cy2/close")).toHaveLength(1),
		);
		expect(db.cycles.find((c) => c.id === "cy2")?.endDate).toBe(day(-1));
		expect(db.tasks.find((t) => t.id === "t5")?.cycleId).toBe("cy3");
		expect(db.tasks.find((t) => t.id === "t1")?.cycleId).toBe("cy2");
		// Ciclo 2 is closed now: it lists under Cerrados with its summary.
		await waitFor(() =>
			expect(
				within(screen.getByRole("listitem", { name: "Ciclo 2" })).getByText(
					"Hechas 3 · Canceladas 0 · Pasaron al siguiente 2 · Puntos 10 de 20",
				),
			).toBeInTheDocument(),
		);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("says a new cycle will be made when there is no next one and cycles are on", async () => {
		const { user } = await renderApp(URL, {
			db: cycleDb({
				cycles: [
					makeCycle({ number: 2, startDate: day(-3), endDate: day(10) }),
				],
			}),
		});
		const row = await item("Ciclo 2");
		await user.click(
			within(row).getByRole("button", { name: "Cerrar Ciclo 2" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Cerrar Ciclo 2?",
		});
		expect(
			await within(dialog).findByText(
				/2 tareas sin terminar pasarán a un ciclo nuevo que empieza hoy\./,
			),
		).toBeInTheDocument();
	});

	it("says when the new cycle starts if the closed one began today", async () => {
		const { user, db } = await renderApp(URL, {
			db: cycleDb({
				cycles: [makeCycle({ number: 2, startDate: day(0), endDate: day(13) })],
			}),
		});
		const row = await item("Ciclo 2");
		await user.click(
			within(row).getByRole("button", { name: "Cerrar Ciclo 2" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Cerrar Ciclo 2?",
		});
		expect(
			await within(dialog).findByText(
				new RegExp(
					`2 tareas sin terminar pasarán a un ciclo nuevo que empieza el ${dateText(day(1))}\\.`,
				),
			),
		).toBeInTheDocument();
		await user.click(
			within(dialog).getByRole("button", { name: "Cerrar ciclo" }),
		);
		// The fake server follows the same rule: Ciclo 2 keeps today, the new one starts tomorrow.
		await waitFor(() =>
			expect(db.cycles.map((c) => [c.number, c.startDate, c.endDate])).toEqual([
				[2, day(0), day(0)],
				[3, day(1), day(14)],
			]),
		);
	});

	it("says nothing about closing early once the cycle has ended", async () => {
		const { user } = await renderApp(URL, {
			db: cycleDb({
				cycles: [
					makeCycle({ number: 2, startDate: day(-14), endDate: day(-1) }),
				],
			}),
		});
		const row = await item("Ciclo 2");
		await user.click(
			within(row).getByRole("button", { name: "Cerrar Ciclo 2" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Cerrar Ciclo 2?",
		});
		expect(
			await within(dialog).findByText(
				/2 tareas sin terminar pasarán a un ciclo nuevo que empieza hoy\./,
			),
		).toBeInTheDocument();
		expect(within(dialog).queryByText(/antes de tiempo/)).toBeNull();
	});

	it("says the tasks go back to no cycle when cycles are off", async () => {
		const { user } = await renderApp(URL, {
			db: cycleDb({
				cycleSettings: { p1: { cyclesEnabled: false, cycleWeeks: 2 } },
				cycles: [
					makeCycle({ number: 2, startDate: day(-3), endDate: day(10) }),
				],
			}),
		});
		// With cycles off the page still lists the cycles that exist.
		const row = await item("Ciclo 2");
		await user.click(
			within(row).getByRole("button", { name: "Cerrar Ciclo 2" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Cerrar Ciclo 2?",
		});
		expect(
			await within(dialog).findByText(
				/2 tareas sin terminar quedarán sin ciclo\./,
			),
		).toBeInTheDocument();
	});

	it("says there is nothing to carry when every task is finished", async () => {
		const { user } = await renderApp(URL, {
			db: cycleDb({
				tasks: [],
			}),
		});
		const row = await item("Ciclo 2");
		await user.click(
			within(row).getByRole("button", { name: "Cerrar Ciclo 2" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Cerrar Ciclo 2?",
		});
		expect(
			await within(dialog).findByText(/No quedan tareas sin terminar\./),
		).toBeInTheDocument();
	});

	it("keeps the cycle open and says why when closing fails", async () => {
		const { user } = await renderApp(URL, {
			db: {
				...cycleDb(),
				failures: {
					"POST /cycles/cy2/close": {
						status: 409,
						code: "conflict",
						message: "Ese ciclo ya está cerrado",
					},
				},
			},
		});
		const row = await item("Ciclo 2");
		await user.click(
			within(row).getByRole("button", { name: "Cerrar Ciclo 2" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Cerrar Ciclo 2?",
		});
		await user.click(
			within(dialog).getByRole("button", { name: "Cerrar ciclo" }),
		);
		expect(
			await within(dialog).findByText("Ese ciclo ya está cerrado"),
		).toBeInTheDocument();
	});

	it("deletes a cycle after confirming, and its tasks stay without a cycle", async () => {
		const { user, db } = await renderApp(URL, { db: cycleDb() });
		const row = await item("Ciclo 3");
		await user.click(
			within(row).getByRole("button", { name: "Borrar Ciclo 3" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Borrar Ciclo 3?",
		});
		expect(
			within(dialog).getByText("Sus tareas se quedan sin ciclo."),
		).toBeInTheDocument();
		await user.click(
			within(dialog).getByRole("button", { name: "Borrar ciclo" }),
		);
		await waitFor(() =>
			expect(calls(db, "DELETE", "/cycles/cy3")).toHaveLength(1),
		);
		await waitFor(() =>
			expect(screen.queryByRole("listitem", { name: "Ciclo 3" })).toBeNull(),
		);
		expect(db.tasks.find((t) => t.id === "t6")?.cycleId).toBeNull();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("only lets read, not change, to someone who cannot manage the project", async () => {
		await renderApp(URL, { db: { ...asGuest, ...cycleDb() } });
		await item("Ciclo 2");
		expect(screen.queryByRole("button", { name: "Nuevo ciclo" })).toBeNull();
		expect(
			screen.queryByRole("button", { name: /Editar|Cerrar Ciclo|Borrar/ }),
		).toBeNull();
	});
});
