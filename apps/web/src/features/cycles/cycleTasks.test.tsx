import type { LiveEvent } from "@ocicat/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { showActivity } from "../../testing/activityTab";
import { makeEvent, makeTask, makeUser } from "../../testing/fixtures";
import { keepMoreDetailsOpen } from "../../testing/moreDetails";
import type { FakeRealtime } from "../../testing/realtimeHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";
import { asGuest, calls, cycleDb, day } from "./cycleTestKit";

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
const patches = (db: Parameters<typeof calls>[0]) =>
	calls(db, "PATCH", "/tasks/t7").map((c) => c.body);
const optionNames = () =>
	screen.getAllByRole("option").map((o) => o.textContent);

describe("the Ciclo field of a task", () => {
	beforeEach(keepMoreDetailsOpen);

	it("offers the open cycles, the current one first, and none", async () => {
		const { user, db } = await renderApp("/w/acme/t/PUL-7", { db: cycleDb() });
		const field = await screen.findByRole("combobox", { name: "Ciclo" });
		expect(field).toHaveTextContent("Sin ciclo");
		await user.click(field);
		await screen.findByRole("option", { name: "Sin ciclo" });
		// The closed Ciclo 1 is not offered.
		expect(optionNames()).toEqual([
			"Ciclo actual · Ciclo 2",
			"Ciclo 3",
			"Sin ciclo",
		]);
		await user.click(
			screen.getByRole("option", { name: "Ciclo actual · Ciclo 2" }),
		);
		await waitFor(() => expect(patches(db)).toEqual([{ cycleId: "cy2" }]));
		expect(db.tasks.find((t) => t.id === "t7")?.cycleId).toBe("cy2");
		expect(screen.getByRole("combobox", { name: "Ciclo" })).toHaveTextContent(
			"Ciclo actual · Ciclo 2",
		);
		await user.click(screen.getByRole("combobox", { name: "Ciclo" }));
		await user.click(await screen.findByRole("option", { name: "Sin ciclo" }));
		await waitFor(() =>
			expect(patches(db)).toEqual([{ cycleId: "cy2" }, { cycleId: null }]),
		);
	});

	it("shows the cycle a task is in, also when it is closed", async () => {
		await renderApp("/w/acme/t/PUL-8", {
			db: cycleDb({
				tasks: [makeTask({ number: 8, title: "Old", cycleId: "cy1" })],
			}),
		});
		const field = await screen.findByRole("combobox", { name: "Ciclo" });
		// The name arrives with the list of cycles.
		await waitFor(() => expect(field).toHaveTextContent("Ciclo 1"));
	});

	it("marks the current cycle", async () => {
		await renderApp("/w/acme/t/PUL-1", { db: cycleDb() });
		const field = await screen.findByRole("combobox", { name: "Ciclo" });
		await waitFor(() =>
			expect(field).toHaveTextContent("Ciclo actual · Ciclo 2"),
		);
	});

	it("is not there while the project has cycles off", async () => {
		await renderApp("/w/acme/t/PUL-7", {
			db: cycleDb({ cycleSettings: {} }),
		});
		await screen.findByRole("combobox", { name: "Tipo" });
		expect(screen.queryByRole("combobox", { name: "Ciclo" })).toBeNull();
	});

	it("stays on a task that is in a cycle while the project has cycles off, so it can be taken out", async () => {
		const { user, db } = await renderApp("/w/acme/t/PUL-1", {
			db: cycleDb({ cycleSettings: {} }),
		});
		const field = await screen.findByRole("combobox", { name: "Ciclo" });
		await waitFor(() => expect(field).toHaveTextContent("Ciclo 2"));
		await user.click(field);
		await user.click(await screen.findByRole("option", { name: "Sin ciclo" }));
		await waitFor(() =>
			expect(calls(db, "PATCH", "/tasks/t1").map((c) => c.body)).toEqual([
				{ cycleId: null },
			]),
		);
		expect(db.tasks.find((t) => t.id === "t1")?.cycleId).toBeNull();
	});

	it("is read-only for a guest", async () => {
		await renderApp("/w/acme/t/PUL-1", { db: { ...asGuest, ...cycleDb() } });
		expect(
			await screen.findByRole("combobox", { name: "Ciclo" }),
		).toBeDisabled();
	});

	it("puts the field back when the server refuses", async () => {
		const { user } = await renderApp("/w/acme/t/PUL-7", {
			db: {
				...cycleDb(),
				failures: {
					"PATCH /tasks/t7": {
						status: 422,
						code: "validation",
						message: "Ese ciclo no existe en este proyecto o ya está cerrado",
						details: { field: "cycleId" },
					},
				},
			},
		});
		await user.click(await screen.findByRole("combobox", { name: "Ciclo" }));
		await user.click(await screen.findByRole("option", { name: "Ciclo 3" }));
		await waitFor(() =>
			expect(screen.getByRole("combobox", { name: "Ciclo" })).toHaveTextContent(
				"Sin ciclo",
			),
		);
	});
});

describe("the Ciclo field of the new task sheet", () => {
	const open = async (db: Record<string, unknown>) => {
		// The field waits under «Más detalles».
		keepMoreDetailsOpen();
		const view = await renderApp("/w/acme/p/PUL/list", { db });
		await view.user.click(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		return { ...view, dialog };
	};

	it("sends the chosen cycle, none by default", async () => {
		const { user, db, dialog } = await open(cycleDb());
		const field = within(dialog).getByRole("combobox", { name: "Ciclo" });
		expect(field).toHaveTextContent("Sin ciclo");
		await user.type(
			within(dialog).getByRole("textbox", { name: "Título" }),
			"New with a cycle",
		);
		await user.click(field);
		await user.click(await screen.findByRole("option", { name: "Ciclo 3" }));
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		await waitFor(() => expect(calls(db, "POST", "/tasks")).toHaveLength(1));
		expect(calls(db, "POST", "/tasks")[0]?.body).toMatchObject({
			title: "New with a cycle",
			cycleId: "cy3",
		});
		expect(db.tasks.find((t) => t.title === "New with a cycle")?.cycleId).toBe(
			"cy3",
		);
	});

	it("sends no cycle when none is chosen", async () => {
		const { user, db, dialog } = await open(cycleDb());
		await user.type(
			within(dialog).getByRole("textbox", { name: "Título" }),
			"Loose",
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Crear tarea" }),
		);
		await waitFor(() => expect(calls(db, "POST", "/tasks")).toHaveLength(1));
		expect(calls(db, "POST", "/tasks")[0]?.body).not.toHaveProperty("cycleId");
	});

	it("is not there while the project has cycles off", async () => {
		const { dialog } = await open(cycleDb({ cycleSettings: {} }));
		expect(
			within(dialog).queryByRole("combobox", { name: "Ciclo" }),
		).toBeNull();
	});
});

describe("filtering and grouping the list by cycle", () => {
	const filterBy = async (
		user: Awaited<ReturnType<typeof renderApp>>["user"],
		value: string,
	) => {
		await user.click(
			await screen.findByRole("button", { name: "Añadir filtro" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Ciclo" }));
		const picker = await screen.findByRole("dialog", { name: "Filtro: ciclo" });
		await user.click(within(picker).getByRole("checkbox", { name: value }));
		return picker;
	};

	it("offers the current cycle, no cycle and each cycle, and filters", async () => {
		const { user, db, path } = await renderApp("/w/acme/p/PUL/list", {
			db: cycleDb(),
		});
		await screen.findByText("Open item");
		const picker = await filterBy(user, "ciclo actual");
		expect(
			within(picker)
				.getAllByRole("checkbox")
				.map((b) => b.closest("label")?.textContent),
		).toEqual(["ciclo actual", "sin ciclo", "Ciclo 1", "Ciclo 2", "Ciclo 3"]);
		await waitFor(() =>
			expect(new URLSearchParams(path().split("?")[1]).get("f")).toBe(
				"cycle:current",
			),
		);
		expect(
			await screen.findByRole("button", { name: /^ciclo es ciclo actual$/ }),
		).toBeInTheDocument();
		await waitFor(() => expect(screen.queryByText("For later")).toBeNull());
		expect(screen.getByText("Open item")).toBeInTheDocument();
		const body = db.calls.filter((c) => c.path.endsWith("/tasks/search")).at(-1)
			?.body as { filter: { conditions: unknown[] }; today: string };
		expect(body.filter.conditions).toEqual([
			{ field: "cycle", op: "is", values: ["current"] },
		]);
		expect(body.today).toBe(day(0));
	});

	it("filters by one cycle, named in the sentence", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", { db: cycleDb() });
		await screen.findByText("For later");
		await filterBy(user, "Ciclo 3");
		expect(
			await screen.findByRole("button", { name: /^ciclo es Ciclo 3$/ }),
		).toBeInTheDocument();
		await waitFor(() => expect(screen.queryByText("Open item")).toBeNull());
		expect(screen.getByText("For later")).toBeInTheDocument();
	});

	it("reads 'sin ciclo' from the address", async () => {
		await renderApp("/w/acme/p/PUL/list?f=cycle:none", { db: cycleDb() });
		expect(
			await screen.findByRole("button", { name: /^ciclo es sin ciclo$/ }),
		).toBeInTheDocument();
		expect(await screen.findByText("Task with no cycle")).toBeInTheDocument();
		expect(screen.queryByText("Open item")).toBeNull();
	});

	it("does not offer the filter or the grouping while cycles are off", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: cycleDb({ cycleSettings: {} }),
		});
		await screen.findByText("Open item");
		await user.click(screen.getByRole("button", { name: "Añadir filtro" }));
		const menu = await screen.findByRole("menu");
		expect(within(menu).queryByRole("menuitem", { name: "Ciclo" })).toBeNull();
		await user.keyboard("{Escape}");
		await user.click(screen.getByRole("button", { name: "Vista" }));
		await screen.findAllByRole("menuitemcheckbox", { name: "Prioridad" });
		expect(
			screen.queryByRole("menuitemcheckbox", { name: "Ciclo" }),
		).toBeNull();
	});

	it("groups by cycle in date order, with the tasks without one last", async () => {
		const { user, path } = await renderApp("/w/acme/p/PUL/list", {
			db: cycleDb(),
		});
		await screen.findByText("Open item");
		await user.click(screen.getByRole("button", { name: "Vista" }));
		await user.click(
			await screen.findByRole("menuitemcheckbox", { name: "Ciclo" }),
		);
		await waitFor(() => expect(path()).toContain("group=cycle"));
		await waitFor(() =>
			expect(
				screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
			).toEqual(["Ciclo 2 5", "Ciclo 3 1", "Sin ciclo 1"]),
		);
		const group = screen
			.getByRole("heading", { level: 2, name: /^Ciclo 3/ })
			.closest("section") as HTMLElement;
		expect(await within(group).findByText("For later")).toBeInTheDocument();
		await expectNoA11yViolations();
	});
});

describe("history lines about the cycle", () => {
	const at = (n: number) => 1_700_000_000_000 + n * 60_000;
	it("names the cycle a person moved a task to, from and out of", async () => {
		await renderApp("/w/acme/t/PUL-7", {
			db: cycleDb({
				events: [
					makeEvent({
						id: "e1",
						taskId: "t7",
						kind: "cycle",
						data: { from: null, to: "cy2" },
						createdAt: at(1),
					}),
					makeEvent({
						id: "e2",
						taskId: "t7",
						kind: "cycle",
						data: { from: "cy2", to: "cy3" },
						createdAt: at(2),
					}),
					makeEvent({
						id: "e3",
						taskId: "t7",
						kind: "cycle",
						data: { from: "cy3", to: null },
						createdAt: at(3),
					}),
				],
			}),
		});
		await showActivity();
		expect(
			await screen.findByText("Ana Perez pasó la tarea al Ciclo 2"),
		).toBeInTheDocument();
		expect(
			screen.getByText("Ana Perez pasó la tarea del Ciclo 2 al Ciclo 3"),
		).toBeInTheDocument();
		expect(
			screen.getByText("Ana Perez quitó la tarea del Ciclo 3"),
		).toBeInTheDocument();
	});

	it("says Ocicat when the hand-over moved it, and names a closed cycle", async () => {
		await renderApp("/w/acme/t/PUL-7", {
			db: cycleDb({
				events: [
					makeEvent({
						id: "e1",
						taskId: "t7",
						actorId: null,
						via: "system",
						kind: "cycle",
						data: { from: "cy1", to: "cy2", carried: true },
					}),
					makeEvent({
						id: "e2",
						taskId: "t7",
						actorId: null,
						via: "system",
						kind: "cycle",
						data: { from: "cy1", to: null, carried: true },
						createdAt: 1_700_000_060_000,
					}),
				],
			}),
		});
		await showActivity();
		expect(
			await screen.findByText("Ocicat la pasó al Ciclo 2"),
		).toBeInTheDocument();
		expect(
			screen.getByText("Ocicat la devolvió al backlog al cerrar el Ciclo 1"),
		).toBeInTheDocument();
	});

	it("reads in English too", async () => {
		await renderApp("/w/acme/t/PUL-7", {
			locale: "en",
			db: cycleDb({
				users: [makeUser({ locale: "en" })],
				events: [
					makeEvent({
						id: "e1",
						taskId: "t7",
						actorId: null,
						via: "system",
						kind: "cycle",
						data: { from: "cy1", to: "cy2", carried: true },
					}),
				],
			}),
		});
		await showActivity();
		expect(
			await screen.findByText("Ocicat carried it over to Cycle 2"),
		).toBeInTheDocument();
	});

	it("does not stumble on a cycle that was deleted", async () => {
		await renderApp("/w/acme/t/PUL-7", {
			db: cycleDb({
				events: [
					makeEvent({
						id: "e1",
						taskId: "t7",
						kind: "cycle",
						data: { from: null, to: "gone" },
					}),
				],
			}),
		});
		await showActivity();
		expect(
			await screen.findByText("Ana Perez pasó la tarea al (eliminado)"),
		).toBeInTheDocument();
	});
});

describe("live changes of cycles", () => {
	it("refreshes the cycles tab when another tab creates or hands over", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/p/PUL/cycles", { db: cycleDb() });
		await screen.findByRole("listitem", { name: "Ciclo 2" });
		db.cycles.push({
			id: "cy4",
			projectId: "p1",
			number: 4,
			name: null,
			startDate: day(25),
			endDate: day(38),
			closedAt: null,
			summary: null,
		});
		await fire(rt, cyclesEvent());
		expect(
			await screen.findByRole("listitem", { name: "Ciclo 4" }),
		).toBeInTheDocument();
	});

	it("moves a task in the open panel to its new cycle", async () => {
		keepMoreDetailsOpen();
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/t/PUL-5", { db: cycleDb() });
		const field = await screen.findByRole("combobox", { name: "Ciclo" });
		await waitFor(() =>
			expect(field).toHaveTextContent("Ciclo actual · Ciclo 2"),
		);
		const task = db.tasks.find((t) => t.id === "t5");
		if (task) task.cycleId = "cy3";
		await fire(rt, cyclesEvent());
		await waitFor(() =>
			expect(screen.getByRole("combobox", { name: "Ciclo" })).toHaveTextContent(
				"Ciclo 3",
			),
		);
	});
});
