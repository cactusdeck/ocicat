import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeMilestone } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { asGuest, asMember, calls, day, milestoneDb } from "./milestoneTestKit";

const URL = "/w/acme/milestones";
const item = async (name: string) => screen.findByRole("listitem", { name });

describe("the Hitos page", () => {
	it("is in the side navigation and opens the page", async () => {
		const { user, path } = await renderApp("/w/acme/tasks", {
			db: milestoneDb(),
		});
		const nav = await screen.findByRole("navigation", { name: "Principal" });
		await user.click(within(nav).getByRole("link", { name: "Hitos" }));
		expect(path()).toBe(URL);
		expect(
			await screen.findByRole("heading", { level: 1, name: "Hitos" }),
		).toBeInTheDocument();
	});

	it("lists the open milestones with progress, target date and how far it is", async () => {
		await renderApp(URL, { db: milestoneDb() });
		const beta = await item("Beta");
		expect(
			await within(beta).findByText("3 de 4 tareas · 10 de 20 puntos · 75 %"),
		).toBeInTheDocument();
		expect(within(beta).getByText("Vence en 5 días")).toBeInTheDocument();
		const legend = within(beta).getByRole("list", {
			name: "Tareas por categoría",
		});
		expect(within(legend).getByText("Hecho 3")).toBeInTheDocument();
		const launch = await item("Launch");
		expect(within(launch).getByText("Sin fecha objetivo")).toBeInTheDocument();
		// Dated milestones first, the one without a date last.
		expect(
			screen
				.getAllByRole("listitem")
				.map((li) => li.getAttribute("aria-label"))
				.filter(Boolean),
		).toEqual(["Beta", "Launch"]);
		await expectNoA11yViolations();
	});

	it("says a milestone is due today, tomorrow, or was due days ago", async () => {
		await renderApp(URL, {
			db: milestoneDb({
				milestones: [
					makeMilestone({ id: "m1", name: "Hoy", targetDate: day(0) }),
					makeMilestone({ id: "m2", name: "Tomorrow", targetDate: day(1) }),
					makeMilestone({ id: "m3", name: "Yesterday", targetDate: day(-1) }),
					makeMilestone({ id: "m4", name: "Overdue one", targetDate: day(-2) }),
				],
			}),
		});
		expect(
			within(await item("Hoy")).getByText("Vence hoy"),
		).toBeInTheDocument();
		expect(
			within(await item("Tomorrow")).getByText("Vence mañana"),
		).toBeInTheDocument();
		expect(
			within(await item("Yesterday")).getByText("Venció ayer"),
		).toBeInTheDocument();
		expect(
			within(await item("Overdue one")).getByText("Venció hace 2 días"),
		).toBeInTheDocument();
	});

	it("keeps the closed milestones folded until asked", async () => {
		const { user } = await renderApp(URL, { db: milestoneDb() });
		await item("Beta");
		const toggle = screen.getByRole("button", { name: "Cerrados (1)" });
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByRole("listitem", { name: "Pilot" })).toBeNull();
		await user.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		expect(await item("Pilot")).toBeInTheDocument();
	});

	it("opens the workspace's tasks filtered by the milestone with one click", async () => {
		const { user, path } = await renderApp(URL, { db: milestoneDb() });
		const beta = await item("Beta");
		await user.click(within(beta).getByRole("link", { name: "Beta" }));
		await waitFor(() => expect(path()).toBe("/w/acme/tasks?f=milestone:m1"));
		expect(
			await screen.findByRole("button", { name: /^hito es Beta$/ }),
		).toBeInTheDocument();
		expect(await screen.findByText("Done one")).toBeInTheDocument();
		await waitFor(() => expect(screen.queryByText("Loose task")).toBeNull());
	});

	it("says there are none yet", async () => {
		await renderApp(URL, { db: milestoneDb({ milestones: [], tasks: [] }) });
		expect(
			await screen.findByText("Este espacio aún no tiene hitos."),
		).toBeInTheDocument();
	});

	it("shows a failed load with a retry", async () => {
		await renderApp(URL, {
			db: {
				...milestoneDb(),
				failures: {
					"GET /workspaces/w1/milestones": {
						status: 500,
						code: "internal",
						message: "Something failed",
					},
				},
			},
		});
		expect(
			await screen.findByText("No pudimos cargar los hitos"),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Reintentar" }),
		).toBeInTheDocument();
	});

	it("creates a milestone with a name, a description and a target date", async () => {
		const { user, db } = await renderApp(URL, { db: milestoneDb() });
		await user.click(await screen.findByRole("button", { name: "Nuevo hito" }));
		const dialog = await screen.findByRole("dialog", { name: "Nuevo hito" });
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre" }),
			"Release",
		);
		await user.type(
			within(dialog).getByRole("textbox", { name: "Descripción" }),
			"All in production",
		);
		await user.type(within(dialog).getByLabelText("Fecha objetivo"), day(30));
		await user.click(
			within(dialog).getByRole("button", { name: "Crear hito" }),
		);
		await waitFor(() =>
			expect(calls(db, "POST", "/workspaces/w1/milestones")).toHaveLength(1),
		);
		expect(calls(db, "POST", "/workspaces/w1/milestones")[0]?.body).toEqual({
			name: "Release",
			description: "All in production",
			targetDate: day(30),
		});
		expect(await item("Release")).toBeInTheDocument();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("sends only the name when nothing else is filled in", async () => {
		const { user, db } = await renderApp(URL, { db: milestoneDb() });
		await user.click(await screen.findByRole("button", { name: "Nuevo hito" }));
		const dialog = await screen.findByRole("dialog", { name: "Nuevo hito" });
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre" }),
			"  Only a name ",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear hito" }),
		);
		await waitFor(() =>
			expect(calls(db, "POST", "/workspaces/w1/milestones")).toHaveLength(1),
		);
		expect(calls(db, "POST", "/workspaces/w1/milestones")[0]?.body).toEqual({
			name: "Only a name",
		});
	});

	it("asks for a name before sending and shows a repeated name from the server", async () => {
		const { user, db } = await renderApp(URL, { db: milestoneDb() });
		await user.click(await screen.findByRole("button", { name: "Nuevo hito" }));
		const dialog = await screen.findByRole("dialog", { name: "Nuevo hito" });
		await user.click(
			within(dialog).getByRole("button", { name: "Crear hito" }),
		);
		expect(
			await within(dialog).findByText("Este campo es obligatorio"),
		).toBeInTheDocument();
		expect(calls(db, "POST", "/workspaces/w1/milestones")).toHaveLength(0);
		await user.type(
			within(dialog).getByRole("textbox", { name: "Nombre" }),
			"BETA",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear hito" }),
		);
		expect(
			await within(dialog).findByText("Ya hay un hito con ese nombre"),
		).toBeInTheDocument();
	});

	it("edits the name, the description and the date, sending only what changed", async () => {
		const { user, db } = await renderApp(URL, { db: milestoneDb() });
		const row = await item("Beta");
		await user.click(within(row).getByRole("button", { name: "Editar Beta" }));
		const dialog = await screen.findByRole("dialog", { name: "Editar hito" });
		expect(within(dialog).getByRole("textbox", { name: "Nombre" })).toHaveValue(
			"Beta",
		);
		expect(within(dialog).getByLabelText("Fecha objetivo")).toHaveValue(day(5));
		const name = within(dialog).getByRole("textbox", { name: "Nombre" });
		await user.clear(name);
		await user.type(name, "Public beta");
		await user.clear(within(dialog).getByLabelText("Fecha objetivo"));
		await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
		await waitFor(() =>
			expect(calls(db, "PATCH", "/milestones/m1").map((c) => c.body)).toEqual([
				{ name: "Public beta", targetDate: null },
			]),
		);
		const renamed = await item("Public beta");
		expect(within(renamed).getByText("Sin fecha objetivo")).toBeInTheDocument();
	});

	it("closes a milestone and reopens it from the closed ones", async () => {
		const { user, db } = await renderApp(URL, { db: milestoneDb() });
		const row = await item("Beta");
		await user.click(within(row).getByRole("button", { name: "Cerrar Beta" }));
		await waitFor(() =>
			expect(calls(db, "PATCH", "/milestones/m1").map((c) => c.body)).toEqual([
				{ closed: true },
			]),
		);
		await waitFor(() =>
			expect(screen.queryByRole("listitem", { name: "Beta" })).toBeNull(),
		);
		await user.click(screen.getByRole("button", { name: "Cerrados (2)" }));
		const closed = await item("Beta");
		await user.click(
			within(closed).getByRole("button", { name: "Reabrir Beta" }),
		);
		await waitFor(() =>
			expect(calls(db, "PATCH", "/milestones/m1").map((c) => c.body)).toEqual([
				{ closed: true },
				{ closed: false },
			]),
		);
		expect(
			await screen.findByRole("button", { name: "Cerrados (1)" }),
		).toBeVisible();
	});

	it("says how many tasks are left without a milestone before deleting, then deletes", async () => {
		const { user, db } = await renderApp(URL, { db: milestoneDb() });
		const row = await item("Beta");
		await user.click(within(row).getByRole("button", { name: "Borrar Beta" }));
		const dialog = await screen.findByRole("dialog", {
			name: "¿Borrar Beta?",
		});
		expect(
			within(dialog).getByText("Sus 4 tareas se quedarán sin hito."),
		).toBeInTheDocument();
		await user.click(
			within(dialog).getByRole("button", { name: "Borrar hito" }),
		);
		await waitFor(() =>
			expect(calls(db, "DELETE", "/milestones/m1")).toHaveLength(1),
		);
		await waitFor(() =>
			expect(screen.queryByRole("listitem", { name: "Beta" })).toBeNull(),
		);
		expect(db.tasks.find((t) => t.id === "t1")?.milestoneId).toBeNull();
		expect(screen.queryByRole("dialog")).toBeNull();
		// The page goes on: focus is back on the heading and a notice says what happened.
		expect(await screen.findByText("Se borró Beta")).toBeInTheDocument();
	});

	it("says so when a milestone has no tasks to leave", async () => {
		const { user } = await renderApp(URL, { db: milestoneDb() });
		const row = await item("Launch");
		await user.click(
			within(row).getByRole("button", { name: "Borrar Launch" }),
		);
		const dialog = await screen.findByRole("dialog", {
			name: "¿Borrar Launch?",
		});
		expect(
			within(dialog).getByText(
				"No tiene tareas. Esta acción no se puede deshacer.",
			),
		).toBeInTheDocument();
	});

	it("keeps the dialog open and says why when deleting fails", async () => {
		const { user } = await renderApp(URL, {
			db: {
				...milestoneDb(),
				failures: {
					"DELETE /milestones/m1": {
						status: 500,
						code: "internal",
						message: "Something failed",
					},
				},
			},
		});
		const row = await item("Beta");
		await user.click(within(row).getByRole("button", { name: "Borrar Beta" }));
		const dialog = await screen.findByRole("dialog", {
			name: "¿Borrar Beta?",
		});
		await user.click(
			within(dialog).getByRole("button", { name: "Borrar hito" }),
		);
		expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
		expect(
			screen.getByRole("listitem", { name: "Beta", hidden: true }),
		).toBeInTheDocument();
	});

	it("is open to a member, who manages milestones too", async () => {
		await renderApp(URL, { db: { ...asMember, ...milestoneDb() } });
		const row = await item("Beta");
		expect(
			screen.getByRole("button", { name: "Nuevo hito" }),
		).toBeInTheDocument();
		expect(
			within(row).getByRole("button", { name: "Editar Beta" }),
		).toBeInTheDocument();
	});
});

describe("milestones stay out of a guest's sight", () => {
	it("has no Hitos entry in the navigation", async () => {
		await renderApp("/w/acme/tasks", { db: { ...asGuest, ...milestoneDb() } });
		const nav = await screen.findByRole("navigation", { name: "Principal" });
		expect(
			within(nav).getByRole("link", { name: "Todas las tareas" }),
		).toBeVisible();
		expect(within(nav).queryByRole("link", { name: "Hitos" })).toBeNull();
	});

	it("shows the same page as for an unknown address when the URL is typed anyway", async () => {
		const { db } = await renderApp(URL, {
			db: { ...asGuest, ...milestoneDb() },
		});
		expect(
			await screen.findByRole("heading", {
				level: 1,
				name: "No encontramos esa página",
			}),
		).toBeInTheDocument();
		expect(screen.queryByRole("heading", { name: "Hitos" })).toBeNull();
		// Nothing was even asked of the server.
		expect(db.calls.filter((c) => c.path.includes("milestones"))).toEqual([]);
	});
});
