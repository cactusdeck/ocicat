import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import {
	act,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeMember, makeTask, makeUser } from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});

/** 12 tasks: 3 high (two for Ana, one for Beto), 3 low, 6 without priority. */
const TASKS: TaskSummaryDTO[] = Array.from({ length: 12 }, (_, i) => {
	const n = i + 1;
	return makeTask({
		number: n,
		statusId: n % 2 === 0 ? "p1-s1" : "p1-s2",
		priority: n <= 3 ? "high" : n <= 6 ? "low" : "none",
		assigneeIds: n <= 2 ? ["u1"] : n === 3 ? ["u2"] : [],
	});
});

const asGuest = {
	session: "u2",
	guestGrants: ["p1"],
	members: { w1: [makeMember(ana, "admin"), makeMember(beto, "guest")] },
};

const searchBodies = (
	calls: { method: string; path: string; body: unknown }[],
) =>
	calls
		.filter((c) => c.path.endsWith("/tasks/search"))
		.map((c) => c.body as { filter: { conditions: unknown[]; q?: string } });

const query = (path: string) => new URLSearchParams(path.split("?")[1] ?? "");

const bar = async () => screen.findByRole("group", { name: "Filtros" });
const showing = (text: string) => screen.findByText(text);

describe("filter bar", () => {
	it("says 'Todas las tareas' with no filters, counts everything and offers no clearing", async () => {
		await renderApp("/w/acme/p/PUL/list", { db: { tasks: TASKS } });
		const region = await bar();
		expect(within(region).getByText("Todas las tareas")).toBeInTheDocument();
		await showing("Mostrando 12 de 12");
		expect(
			within(region).getByRole("button", { name: "Añadir filtro" }),
		).toBeInTheDocument();
		expect(
			within(region).queryByRole("button", { name: "Limpiar filtros" }),
		).not.toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("adds 'Prioridad es Alta' with the keyboard alone: URL, request and the count follow", async () => {
		const { db, user, path } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: TASKS },
		});
		await showing("Mostrando 12 de 12");
		const add = await screen.findByRole("button", { name: "Añadir filtro" });
		add.focus();
		await user.keyboard("{Enter}");
		const menu = await screen.findByRole("menu");
		expect(within(menu).getAllByRole("menuitem")).toHaveLength(10);
		await user.click(within(menu).getByRole("menuitem", { name: "Prioridad" }));
		const picker = await screen.findByRole("dialog", {
			name: "Filtro: prioridad",
		});
		await user.keyboard("{ArrowDown}");
		// Urgente, Alta, Media, Baja, Sin prioridad: Alta is the second.
		const boxes = within(picker).getAllByRole("checkbox");
		expect(boxes[1]).toHaveAccessibleName("Alta");
		boxes[1]?.focus();
		await user.keyboard(" ");

		await waitFor(() => expect(query(path()).get("f")).toBe("priority:high"));
		await showing("Mostrando 3 de 12");
		expect(searchBodies(db.calls).at(-1)?.filter.conditions).toEqual([
			{ field: "priority", op: "is", values: ["high"] },
		]);
		expect(
			screen.getByRole("button", { name: /^prioridad es Alta$/ }),
		).toBeInTheDocument();
		// A second condition reads as a sentence.
		await user.keyboard("{Escape}");
		expect(
			screen.getByRole("button", { name: /^prioridad es Alta$/ }),
		).toHaveFocus();
		expect(screen.getByText("Tareas donde")).toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("reads the sentence from the address: two conditions, 'o' between values, 'y' between conditions", async () => {
		await renderApp("/w/acme/p/PUL/list?f=assignee:me,u2;priority!:low", {
			db: { tasks: TASKS },
		});
		const region = await bar();
		await within(region).findByRole("button", {
			name: /asignada a es yo o Beto Ruiz/,
		});
		expect(
			within(region).getByRole("button", { name: /prioridad no es Baja/ }),
		).toBeInTheDocument();
		expect(region).toHaveTextContent(
			/Tareas donde asignada a es yo o Beto Ruiz y prioridad no es Baja/,
		);
		// 3 tasks are Ana's or Beto's, none of them low.
		await showing("Mostrando 3 de 12");
		expect(
			within(region).getByRole("button", { name: "Limpiar filtros" }),
		).toBeInTheDocument();
	});

	it("switches 'es' to 'no es' and asks the server again", async () => {
		const { user, path, db } = await renderApp(
			"/w/acme/p/PUL/list?f=priority:high",
			{
				db: { tasks: TASKS },
			},
		);
		await showing("Mostrando 3 de 12");
		await user.click(
			await screen.findByRole("button", { name: /^prioridad es Alta$/ }),
		);
		const picker = await screen.findByRole("dialog", {
			name: "Filtro: prioridad",
		});
		await user.click(within(picker).getByRole("radio", { name: "no es" }));
		await waitFor(() => expect(query(path()).get("f")).toBe("priority!:high"));
		await showing("Mostrando 9 de 12");
		expect(searchBodies(db.calls).at(-1)?.filter.conditions).toEqual([
			{ field: "priority", op: "is_not", values: ["high"] },
		]);
	});

	it("removing the last checked value removes the whole condition and the focus goes to 'Añadir filtro'", async () => {
		const { user, path } = await renderApp(
			"/w/acme/p/PUL/list?f=priority:high",
			{
				db: { tasks: TASKS },
			},
		);
		await showing("Mostrando 3 de 12");
		await user.click(
			await screen.findByRole("button", { name: /^prioridad es Alta$/ }),
		);
		const picker = await screen.findByRole("dialog", {
			name: "Filtro: prioridad",
		});
		await user.click(within(picker).getByRole("checkbox", { name: "Alta" }));
		await waitFor(() => expect(query(path()).has("f")).toBe(false));
		await showing("Mostrando 12 de 12");
		expect(
			within(screen.getByRole("group", { name: "Filtros" })).getByText(
				"Todas las tareas",
			),
		).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Añadir filtro" })).toHaveFocus();
	});

	it("'Quitar' takes the condition off", async () => {
		const { user, path } = await renderApp(
			"/w/acme/p/PUL/list?f=priority:high;assignee:me",
			{
				db: { tasks: TASKS },
			},
		);
		await user.click(
			await screen.findByRole("button", { name: /^prioridad es Alta$/ }),
		);
		const picker = await screen.findByRole("dialog", {
			name: "Filtro: prioridad",
		});
		await user.click(within(picker).getByRole("button", { name: "Quitar" }));
		await waitFor(() => expect(query(path()).get("f")).toBe("assignee:me"));
		expect(screen.getByRole("button", { name: "Añadir filtro" })).toHaveFocus();
	});

	it("'Limpiar filtros' goes back to 'Todas las tareas' and the focus to 'Añadir filtro'", async () => {
		const { user, path } = await renderApp(
			"/w/acme/p/PUL/list?f=priority:high&q=tarea",
			{ db: { tasks: TASKS } },
		);
		await showing("Mostrando 3 de 12");
		await user.click(screen.getByRole("button", { name: "Limpiar filtros" }));
		await showing("Mostrando 12 de 12");
		expect(
			within(screen.getByRole("group", { name: "Filtros" })).getByText(
				"Todas las tareas",
			),
		).toBeInTheDocument();
		expect(path()).toBe("/w/acme/p/PUL/list");
		expect(screen.getByRole("button", { name: "Añadir filtro" })).toHaveFocus();
		expect(
			screen.getByRole("searchbox", { name: "Buscar en las tareas" }),
		).toHaveValue("");
	});

	it("offers only the fields that are not in use", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list?f=priority:high,low", {
			db: { tasks: TASKS },
		});
		await user.click(
			await screen.findByRole("button", { name: "Añadir filtro" }),
		);
		const menu = await screen.findByRole("menu");
		const names = within(menu)
			.getAllByRole("menuitem")
			.map((i) => i.textContent);
		expect(names).toHaveLength(9);
		expect(names).not.toContain("Prioridad");
	});

	it("shows a value that no longer exists struck through as '(no disponible)', with 'Quitar'", async () => {
		const { user, path } = await renderApp(
			"/w/acme/p/PUL/list?f=assignee:me,gone",
			{
				db: { tasks: TASKS },
			},
		);
		const button = await screen.findByRole("button", {
			name: /asignada a es yo o \(no disponible\)/,
		});
		expect(within(button).getByText("(no disponible)").tagName).toBe("S");
		await user.click(button);
		const picker = await screen.findByRole("dialog", {
			name: "Filtro: asignada a",
		});
		await user.click(
			within(picker).getByRole("button", { name: "Quitar (no disponible)" }),
		);
		await waitFor(() => expect(query(path()).get("f")).toBe("assignee:me"));
	});

	it("searches by text after 250 ms without a history entry per key", async () => {
		const { user, path, db } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: TASKS },
		});
		await showing("Mostrando 12 de 12");
		await user.type(
			await screen.findByRole("searchbox", { name: "Buscar en las tareas" }),
			"tarea 1",
		);
		expect(path()).toBe("/w/acme/p/PUL/list");
		await waitFor(() => expect(query(path()).get("q")).toBe("tarea 1"));
		// "tarea 1", "tarea 10", "tarea 11", "tarea 12".
		await showing("Mostrando 4 de 12");
		expect(
			searchBodies(db.calls)
				.filter((b) => b.filter.q !== undefined)
				.every((b) => b.filter.q === "tarea 1"),
		).toBe(true);
	});

	it("looks the same to a guest", async () => {
		await renderApp("/w/acme/p/PUL/list", { db: { ...asGuest, tasks: TASKS } });
		const region = await bar();
		expect(within(region).getByText("Todas las tareas")).toBeInTheDocument();
		expect(
			within(region).getByRole("button", { name: "Añadir filtro" }),
		).toBeInTheDocument();
		await showing("Mostrando 12 de 12");
	});

	it("speaks English", async () => {
		await renderApp("/w/acme/p/PUL/list?f=priority!:low", {
			db: { tasks: TASKS, users: [makeUser({ locale: "en" }), beto] },
			locale: "en",
		});
		const region = await screen.findByRole("group", { name: "Filters" });
		await within(region).findByRole("button", { name: /priority is not Low/ });
		expect(region).toHaveTextContent("Tasks where priority is not Low");
		await showing("Showing 9 of 12");
		expect(
			within(region).getByRole("button", { name: "Clear filters" }),
		).toBeInTheDocument();
	});

	it("says so when no task matches, with a way back", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list?f=priority:urgent", {
			db: { tasks: TASKS },
		});
		await showing("Mostrando 0 de 12");
		expect(
			await screen.findByText("Ninguna tarea coincide con los filtros"),
		).toBeInTheDocument();
		const clear = screen.getAllByRole("button", { name: "Limpiar filtros" });
		await user.click(clear[clear.length - 1] as HTMLElement);
		await showing("Mostrando 12 de 12");
	});

	it("keeps the bar when the people fail to load: names read '…', not '(no disponible)', and clearing works", async () => {
		const { user, path } = await renderApp("/w/acme/p/PUL/list?f=assignee:u2", {
			db: {
				tasks: TASKS,
				failures: {
					"GET /projects/p1/people": {
						status: 500,
						code: "internal",
						message: "Error",
					},
				},
			},
		});
		const button = await screen.findByRole(
			"button",
			{ name: /asignada a es …/ },
			{ timeout: 9000 },
		);
		expect(button).not.toHaveTextContent("(no disponible)");
		await user.click(screen.getByRole("button", { name: "Limpiar filtros" }));
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL/list"));
		expect(
			within(screen.getByRole("group", { name: "Filtros" })).getByText(
				"Todas las tareas",
			),
		).toBeInTheDocument();
	}, 15000);

	it("keeps one status region across filter changes and never empties it", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: TASKS },
		});
		await showing("Mostrando 12 de 12");
		// The shell keeps its own (empty) status region for the connection notice: pick this one.
		const countRegion = () =>
			screen
				.getAllByRole("status")
				.find((el) => el.textContent?.includes("Mostrando")) as HTMLElement;
		const region = countRegion();
		const seen: string[] = [];
		const watcher = new MutationObserver(() =>
			seen.push(region.textContent ?? ""),
		);
		watcher.observe(region, {
			childList: true,
			characterData: true,
			subtree: true,
		});
		await user.click(screen.getByRole("button", { name: "Añadir filtro" }));
		await user.click(
			await screen.findByRole("menuitem", { name: "Prioridad" }),
		);
		const picker = await screen.findByRole("dialog", {
			name: "Filtro: prioridad",
		});
		await user.click(within(picker).getByRole("checkbox", { name: "Alta" }));
		await showing("Mostrando 3 de 12");
		await user.click(within(picker).getByRole("checkbox", { name: "Baja" }));
		await showing("Mostrando 6 de 12");
		watcher.disconnect();
		expect(countRegion()).toBe(region);
		expect(region.isConnected).toBe(true);
		expect(seen.length).toBeGreaterThan(0);
		expect(seen.every((text) => text !== "")).toBe(true);
	});

	it("says the counts failed and retries them", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/list", {
			db: {
				tasks: TASKS,
				failures: {
					"POST /workspaces/w1/tasks/counts": {
						status: 422,
						code: "validation",
						message: "No",
					},
				},
			},
		});
		const region = await bar();
		expect(
			await within(region).findByText("No se pudieron cargar los recuentos"),
		).toBeInTheDocument();
		delete db.failures["POST /workspaces/w1/tasks/counts"];
		await user.click(
			within(region).getByRole("button", { name: "Reintentar" }),
		);
		await showing("Mostrando 12 de 12");
		expect(
			within(region).queryByText("No se pudieron cargar los recuentos"),
		).not.toBeInTheDocument();
	});

	it("two toggles in the same tick both stick", async () => {
		const { user, path } = await renderApp(
			"/w/acme/p/PUL/list?f=priority:urgent",
			{
				db: { tasks: TASKS },
			},
		);
		await user.click(
			await screen.findByRole("button", { name: /^prioridad es Urgente$/ }),
		);
		const picker = await screen.findByRole("dialog", {
			name: "Filtro: prioridad",
		});
		const alta = within(picker).getByRole("checkbox", { name: "Alta" });
		const media = within(picker).getByRole("checkbox", { name: "Media" });
		act(() => {
			fireEvent.click(alta);
			fireEvent.click(media);
		});
		await waitFor(() =>
			expect(query(path()).get("f")).toBe("priority:urgent,high,medium"),
		);
	});

	it("checking and unchecking a value of a new field leaves no empty condition behind", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: TASKS },
		});
		await showing("Mostrando 12 de 12");
		await user.click(screen.getByRole("button", { name: "Añadir filtro" }));
		await user.click(
			await screen.findByRole("menuitem", { name: "Prioridad" }),
		);
		const picker = await screen.findByRole("dialog", {
			name: "Filtro: prioridad",
		});
		await user.click(within(picker).getByRole("checkbox", { name: "Alta" }));
		await showing("Mostrando 3 de 12");
		await user.click(screen.getByRole("checkbox", { name: "Alta" }));
		await showing("Mostrando 12 de 12");
		expect(
			within(screen.getByRole("group", { name: "Filtros" })).getByText(
				"Todas las tareas",
			),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: /^prioridad/ }),
		).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Añadir filtro" })).toHaveFocus();
	});

	it("going Back after adding a value leaves no empty condition behind", async () => {
		const { user, back } = await renderApp("/w/acme/p/PUL/list", {
			db: { tasks: TASKS },
		});
		await showing("Mostrando 12 de 12");
		await user.click(screen.getByRole("button", { name: "Añadir filtro" }));
		await user.click(
			await screen.findByRole("menuitem", { name: "Prioridad" }),
		);
		const picker = await screen.findByRole("dialog", {
			name: "Filtro: prioridad",
		});
		await user.click(within(picker).getByRole("checkbox", { name: "Alta" }));
		await showing("Mostrando 3 de 12");
		await user.keyboard("{Escape}");
		await back();
		await showing("Mostrando 12 de 12");
		expect(
			within(screen.getByRole("group", { name: "Filtros" })).getByText(
				"Todas las tareas",
			),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: /^prioridad/ }),
		).not.toBeInTheDocument();
	});

	it("ArrowDown from 'Quitar' does not jump back to the first value", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/list?f=priority:high", {
			db: { tasks: TASKS },
		});
		await user.click(
			await screen.findByRole("button", { name: /^prioridad es Alta$/ }),
		);
		const picker = await screen.findByRole("dialog", {
			name: "Filtro: prioridad",
		});
		const remove = within(picker).getByRole("button", { name: "Quitar" });
		remove.focus();
		await user.keyboard("{ArrowDown}");
		expect(remove).toHaveFocus();
		await user.keyboard("{ArrowUp}");
		expect(document.activeElement).toBe(
			within(picker).getAllByRole("checkbox").at(-1),
		);
	});
});

describe("round 1: agents in the assignee filter", () => {
	it("tells an agent from a person with the same name, by an icon and by text", async () => {
		const revisor = makeUser({ id: "u3", name: "Revisor", email: "r@x.com" });
		const bot = makeUser({
			id: "a1",
			kind: "agent",
			name: "Revisor",
			email: null,
		});
		const { user } = await renderApp("/w/acme/p/PUL/list?f=assignee:me", {
			db: {
				tasks: TASKS,
				users: [ana, beto, revisor, bot],
				members: {
					w1: [
						makeMember(ana, "admin"),
						makeMember(beto, "member"),
						makeMember(revisor, "member"),
						makeMember(bot, "member"),
					],
				},
			},
		});
		const region = await bar();
		await user.click(
			await within(region).findByRole("button", { name: /asignada a es yo/ }),
		);
		const person = await screen.findByRole("checkbox", { name: "Revisor" });
		const agent = screen.getByRole("checkbox", { name: "Revisor (agente)" });
		expect(person).not.toBe(agent);
		expect(agent.closest("label")?.querySelector("svg")).not.toBeNull();
		expect(person.closest("label")?.querySelector("svg")).toBeNull();
		// Chosen, the sentence keeps the difference.
		await user.click(agent);
		expect(
			await within(region).findByRole("button", {
				name: /asignada a es yo o Revisor \(agente\)/,
			}),
		).toBeInTheDocument();
	});
});
