import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeEvent, makeMilestone, makeUser } from "../../testing/fixtures";
import type { FakeRealtime } from "../../testing/realtimeHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";
import { asGuest, calls, day, milestoneDb } from "./milestoneTestKit";

const milestonesEvent = (): LiveEvent => ({
	type: "milestones",
	workspaceId: "w1",
	projectId: null,
	actorId: "u2",
	at: Date.now(),
});
async function fire(rt: FakeRealtime, event: LiveEvent) {
	await act(async () => {
		while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
		rt.event(event);
	});
}
const patches = (db: Parameters<typeof calls>[0], id: string) =>
	calls(db, "PATCH", `/tasks/${id}`).map((c) => c.body);
const optionNames = () =>
	screen.getAllByRole("option").map((o) => o.textContent);

describe("the Hito field of a task", () => {
	it("offers the open milestones by date and none, and changes the task at once", async () => {
		const { user, db } = await renderApp("/w/acme/t/PUL-6", {
			db: milestoneDb(),
		});
		const field = await screen.findByRole("combobox", { name: "Hito" });
		expect(field).toHaveTextContent("Sin hito");
		await user.click(field);
		await screen.findByRole("option", { name: "Sin hito" });
		// The closed Piloto is not offered.
		expect(optionNames()).toEqual(["Beta", "Lanzamiento", "Sin hito"]);
		await user.click(screen.getByRole("option", { name: "Beta" }));
		await waitFor(() =>
			expect(patches(db, "t6")).toEqual([{ milestoneId: "m1" }]),
		);
		expect(db.tasks.find((t) => t.id === "t6")?.milestoneId).toBe("m1");
		expect(screen.getByRole("combobox", { name: "Hito" })).toHaveTextContent(
			"Beta",
		);
		await user.click(screen.getByRole("combobox", { name: "Hito" }));
		await user.click(await screen.findByRole("option", { name: "Sin hito" }));
		await waitFor(() =>
			expect(patches(db, "t6")).toEqual([
				{ milestoneId: "m1" },
				{ milestoneId: null },
			]),
		);
	});

	it("shows the milestone a task is in, also when it is closed", async () => {
		await renderApp("/w/acme/t/PUL-5", { db: milestoneDb() });
		const field = await screen.findByRole("combobox", { name: "Hito" });
		await waitFor(() => expect(field).toHaveTextContent("Piloto"));
	});

	it("puts the field back when the server refuses", async () => {
		const { user } = await renderApp("/w/acme/t/PUL-6", {
			db: {
				...milestoneDb(),
				failures: {
					"PATCH /tasks/t6": {
						status: 422,
						code: "validation",
						message: "Ese hito no existe en este espacio o ya está cerrado",
						details: { field: "milestoneId" },
					},
				},
			},
		});
		await user.click(await screen.findByRole("combobox", { name: "Hito" }));
		await user.click(await screen.findByRole("option", { name: "Beta" }));
		await waitFor(() =>
			expect(screen.getByRole("combobox", { name: "Hito" })).toHaveTextContent(
				"Sin hito",
			),
		);
	});

	it("is not there for a guest, who never asks for milestones", async () => {
		const { db } = await renderApp("/w/acme/t/PUL-1", {
			db: { ...asGuest, ...milestoneDb() },
		});
		await screen.findByRole("combobox", { name: "Tipo" });
		expect(screen.queryByRole("combobox", { name: "Hito" })).toBeNull();
		expect(db.calls.filter((c) => c.path.includes("milestones"))).toEqual([]);
	});
});

describe("the Hito field of the new task dialog", () => {
	const open = async (db: Record<string, unknown>) => {
		const view = await renderApp("/w/acme/p/PUL/list", { db });
		await view.user.click(
			await screen.findByRole("button", { name: "Nueva tarea" }),
		);
		const dialog = await screen.findByRole("dialog", { name: "Nueva tarea" });
		return { ...view, dialog };
	};

	it("sends the chosen milestone, none by default", async () => {
		const { user, db, dialog } = await open(milestoneDb());
		const field = within(dialog).getByRole("combobox", { name: "Hito" });
		expect(field).toHaveTextContent("Sin hito");
		await user.type(
			within(dialog).getByRole("textbox", { name: "Título" }),
			"Con hito",
		);
		await user.click(field);
		await user.click(
			await screen.findByRole("option", { name: "Lanzamiento" }),
		);
		await user.click(within(dialog).getByRole("button", { name: "Crear" }));
		await waitFor(() => expect(calls(db, "POST", "/tasks")).toHaveLength(1));
		expect(calls(db, "POST", "/tasks")[0]?.body).toMatchObject({
			title: "Con hito",
			milestoneId: "m2",
		});
		expect(db.tasks.find((t) => t.title === "Con hito")?.milestoneId).toBe(
			"m2",
		);
	});

	it("sends no milestone when none is chosen", async () => {
		const { user, db, dialog } = await open(milestoneDb());
		await user.type(
			within(dialog).getByRole("textbox", { name: "Título" }),
			"Suelta",
		);
		await user.click(within(dialog).getByRole("button", { name: "Crear" }));
		await waitFor(() => expect(calls(db, "POST", "/tasks")).toHaveLength(1));
		expect(calls(db, "POST", "/tasks")[0]?.body).not.toHaveProperty(
			"milestoneId",
		);
	});
});

describe("filtering and grouping the lists by milestone", () => {
	const filterBy = async (
		user: Awaited<ReturnType<typeof renderApp>>["user"],
		value: string,
	) => {
		await user.click(
			await screen.findByRole("button", { name: "Añadir filtro" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Hito" }));
		const picker = await screen.findByRole("dialog", { name: "Filtro: hito" });
		await user.click(within(picker).getByRole("checkbox", { name: value }));
		return picker;
	};

	it("offers no milestone and each milestone in a project's list, and filters", async () => {
		const { user, db, path } = await renderApp("/w/acme/p/PUL/list", {
			db: milestoneDb(),
		});
		await screen.findByText("Tarea suelta");
		const picker = await filterBy(user, "Lanzamiento");
		expect(
			within(picker)
				.getAllByRole("checkbox")
				.map((b) => b.closest("label")?.textContent),
		).toEqual(["sin hito", "Piloto", "Beta", "Lanzamiento"]);
		await waitFor(() =>
			expect(new URLSearchParams(path().split("?")[1]).get("f")).toBe(
				"milestone:m2",
			),
		);
		expect(
			await screen.findByRole("button", { name: /^hito es Lanzamiento$/ }),
		).toBeInTheDocument();
		const body = db.calls.filter((c) => c.path.endsWith("/tasks/search")).at(-1)
			?.body as { filter: { conditions: unknown[] } };
		expect(body.filter.conditions).toEqual([
			{ field: "milestone", op: "is", values: ["m2"] },
		]);
	});

	it("reads 'sin hito' from the address and lists only those tasks", async () => {
		await renderApp("/w/acme/p/PUL/list?f=milestone:none", {
			db: milestoneDb(),
		});
		expect(
			await screen.findByRole("button", { name: /^hito es sin hito$/ }),
		).toBeInTheDocument();
		expect(await screen.findByText("Tarea suelta")).toBeInTheDocument();
		expect(screen.queryByText("Hecha uno")).toBeNull();
	});

	it("filters the lists of the whole workspace too", async () => {
		const { user } = await renderApp("/w/acme/tasks", { db: milestoneDb() });
		await screen.findByText("Hecha uno");
		await filterBy(user, "Beta");
		await waitFor(() => expect(screen.queryByText("Tarea suelta")).toBeNull());
		expect(screen.getByText("Hecha uno")).toBeInTheDocument();
	});

	it("groups by milestone in date order, with the tasks without one last", async () => {
		const { user, path } = await renderApp("/w/acme/p/PUL/list", {
			db: milestoneDb(),
		});
		await screen.findByText("Tarea suelta");
		await user.click(screen.getByRole("button", { name: "Vista" }));
		await user.click(
			await screen.findByRole("menuitemcheckbox", { name: "Hito" }),
		);
		await waitFor(() => expect(path()).toContain("group=milestone"));
		// Piloto (20 days ago), Beta (in 5 days), then the tasks with none.
		await waitFor(() =>
			expect(
				screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
			).toEqual(["Piloto 1", "Beta 4", "Sin hito 1"]),
		);
		const group = screen
			.getByRole("heading", { level: 2, name: /^Beta/ })
			.closest("section") as HTMLElement;
		expect(await within(group).findByText("Hecha uno")).toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("offers neither the filter nor the grouping to a guest", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: { ...asGuest, ...milestoneDb() },
		});
		await screen.findByText("Pendiente");
		await user.click(screen.getByRole("button", { name: "Añadir filtro" }));
		const menu = await screen.findByRole("menu");
		expect(
			within(menu).getByRole("menuitem", { name: "Prioridad" }),
		).toBeVisible();
		expect(within(menu).queryByRole("menuitem", { name: "Hito" })).toBeNull();
		await user.keyboard("{Escape}");
		await user.click(screen.getByRole("button", { name: "Vista" }));
		await screen.findAllByRole("menuitemcheckbox", { name: "Prioridad" });
		expect(screen.queryByRole("menuitemcheckbox", { name: "Hito" })).toBeNull();
	});
});

describe("history lines about the milestone", () => {
	const at = (n: number) => 1_700_000_000_000 + n * 60_000;
	it("names the milestone a person put a task in, moved it to, and took it out of", async () => {
		await renderApp("/w/acme/t/PUL-6", {
			db: milestoneDb({
				events: [
					makeEvent({
						id: "e1",
						taskId: "t6",
						kind: "milestone",
						data: { from: null, to: "m1" },
						createdAt: at(1),
					}),
					makeEvent({
						id: "e2",
						taskId: "t6",
						kind: "milestone",
						data: { from: "m1", to: "m2" },
						createdAt: at(2),
					}),
					makeEvent({
						id: "e3",
						taskId: "t6",
						kind: "milestone",
						data: { from: "m2", to: null },
						createdAt: at(3),
					}),
				],
			}),
		});
		expect(
			await screen.findByText("Ana Pérez puso la tarea en el hito Beta"),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				"Ana Pérez pasó la tarea del hito Beta al hito Lanzamiento",
			),
		).toBeInTheDocument();
		expect(
			screen.getByText("Ana Pérez quitó la tarea del hito Lanzamiento"),
		).toBeInTheDocument();
	});

	it("names a closed milestone and reads in English", async () => {
		await renderApp("/w/acme/t/PUL-6", {
			locale: "en",
			db: milestoneDb({
				users: [makeUser({ locale: "en" })],
				events: [
					makeEvent({
						id: "e1",
						taskId: "t6",
						kind: "milestone",
						data: { from: null, to: "m3" },
					}),
				],
			}),
		});
		expect(
			await screen.findByText("Ana Pérez put the task in milestone Piloto"),
		).toBeInTheDocument();
	});

	it("does not stumble on a milestone that was deleted", async () => {
		await renderApp("/w/acme/t/PUL-6", {
			db: milestoneDb({
				events: [
					makeEvent({
						id: "e1",
						taskId: "t6",
						kind: "milestone",
						data: { from: null, to: "gone" },
					}),
				],
			}),
		});
		expect(
			await screen.findByText("Ana Pérez puso la tarea en el hito (eliminado)"),
		).toBeInTheDocument();
	});
});

describe("live changes of milestones", () => {
	it("refreshes the Hitos page when another tab creates or changes one", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/milestones", {
			db: milestoneDb(),
		});
		await screen.findByRole("listitem", { name: "Beta" });
		db.milestones.push(
			makeMilestone({ id: "m4", name: "Final", targetDate: day(40) }),
		);
		await fire(rt, milestonesEvent());
		expect(
			await screen.findByRole("listitem", { name: "Final" }),
		).toBeInTheDocument();
	});

	it("refreshes the progress when a task of the milestone changes", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/milestones", {
			db: milestoneDb(),
		});
		const beta = await screen.findByRole("listitem", { name: "Beta" });
		await within(beta).findByText("3 de 4 tareas · 10 de 20 puntos · 75 %");
		const task = db.tasks.find((t) => t.id === "t4");
		if (task) task.statusId = "p1-s4";
		await fire(rt, {
			type: "task",
			op: "updated",
			workspaceId: "w1",
			projectId: "p1",
			taskId: "t4",
			ref: "PUL-4",
			actorId: "u2",
			at: Date.now(),
		});
		await within(beta).findByText("4 de 4 tareas · 20 de 20 puntos · 100 %");
	});

	it("moves a task in the open panel to its new milestone", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/t/PUL-6", { db: milestoneDb() });
		const field = await screen.findByRole("combobox", { name: "Hito" });
		await waitFor(() => expect(field).toHaveTextContent("Sin hito"));
		const task = db.tasks.find((t) => t.id === "t6");
		if (task) task.milestoneId = "m2";
		await fire(rt, milestonesEvent());
		await waitFor(() =>
			expect(screen.getByRole("combobox", { name: "Hito" })).toHaveTextContent(
				"Lanzamiento",
			),
		);
	});
});
