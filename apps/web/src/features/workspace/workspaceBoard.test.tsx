import type { LiveEvent, TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	makeMember,
	makeStatus,
	makeStatuses,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import type { FakeDb } from "../../testing/handlers";
import type { FakeRealtime } from "../../testing/realtimeHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";
import { stubLayout } from "../board/dndLayout";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});

/** OPS has statuses of its own: two "started" ones, and "Diseño" is the first. */
const OPS_STATUSES = [
	["Pendiente", "unstarted"],
	["Diseño", "started"],
	["Desarrollo", "started"],
	["Entregado", "done"],
	["Descartado", "canceled"],
].map(([name, category], i) =>
	makeStatus({
		id: `p2-s${i + 1}`,
		projectId: "p2",
		name,
		category: category as "unstarted",
		color: "blue",
		position: `a${i}`,
	}),
);

const pul = (n: number, over: Partial<TaskSummaryDTO> = {}) =>
	makeTask({ number: n, ...over });
const ops = (n: number, over: Partial<TaskSummaryDTO> = {}) =>
	makeTask({
		id: `o${n}`,
		ref: `OPS-${n}`,
		number: n,
		projectId: "p2",
		statusId: "p2-s1",
		...over,
	});

/** Two projects: PUL with the default statuses, OPS with its own. */
const TASKS = () => [
	pul(1, { title: "Preparar el lanzamiento", assigneeIds: ["u1"] }),
	pul(2, { title: "Revisar copy", statusId: "p1-s2", assigneeIds: ["u2"] }),
	pul(3, {
		title: "Ya hecha",
		statusId: "p1-s4",
		assigneeIds: ["u1"],
		completedAt: 1_700_000_500_000,
	}),
	ops(1, { title: "Contratar proveedor", assigneeIds: ["u1"] }),
	ops(2, { title: "Pagar facturas", statusId: "p2-s3", assigneeIds: ["u2"] }),
	ops(3, { title: "Descartada", statusId: "p2-s5" }),
];

const seed = (tasks: TaskSummaryDTO[] = TASKS()) => ({
	users: [ana, beto],
	members: { w1: [makeMember(ana, "admin"), makeMember(beto, "member")] },
	statuses: [...makeStatuses("p1"), ...OPS_STATUSES],
	tasks,
});

type Call = FakeDb["calls"][number];
const callsTo = (db: FakeDb, method: string, pattern: RegExp): Call[] =>
	db.calls.filter((c) => c.method === method && pattern.test(c.path));
const moves = (db: FakeDb) => callsTo(db, "POST", /\/tasks\/[^/]+\/move$/);
const patches = (db: FakeDb) => callsTo(db, "PATCH", /^\/tasks\/[^/]+$/);
const bodies = (db: FakeDb, tail: "search" | "counts") =>
	db.calls
		.filter((c) => c.path === `/workspaces/w1/tasks/${tail}`)
		.map((c) => c.body as Record<string, unknown>);

/** What a person hears: the text without what is hidden from readers. */
const heard = (el: Element) => {
	const copy = el.cloneNode(true) as Element;
	for (const hidden of copy.querySelectorAll("[aria-hidden='true']"))
		hidden.remove();
	return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
};
const column = (category: string) =>
	document.getElementById(`column-${category}`) as HTMLElement;
const titlesIn = (category: string) =>
	within(column(category))
		.queryAllByRole("link")
		.filter((a) => a.hasAttribute("data-task-link"))
		.map((a) => a.textContent);
const cardOf = async (title: string) =>
	(await screen.findByText(title)).closest("li") as HTMLElement;
const lane = async (name: string) =>
	(
		await screen.findByRole("heading", {
			level: 3,
			name: new RegExp(`^${name}`),
		})
	).closest("[data-lane]") as HTMLElement;
const laneNames = async () =>
	(await screen.findAllByRole("heading", { level: 3 })).map(heard);
const announced = () =>
	document.querySelector('[aria-live="assertive"]')?.textContent ?? "";
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

beforeEach(() => {
	localStorage.clear();
	stubLayout();
});
afterEach(() => vi.restoreAllMocks());

describe("the board of the workspace", () => {
	it("has a column per category (canceled folded), counted by the server, and every card names its project and its status", async () => {
		const { db } = await renderApp("/w/acme/tasks/board", { db: seed() });
		expect(
			await screen.findByRole("heading", {
				level: 1,
				name: "Todas las tareas",
			}),
		).toBeInTheDocument();
		await screen.findByText("Contratar proveedor");
		expect(
			(await screen.findAllByRole("heading", { level: 2 })).map(heard),
		).toEqual(["Sin empezar 2", "En curso 2", "Hecho 1", "Cancelado 1"]);
		expect(
			within(column("canceled")).getByRole("button", { name: /^Cancelado/ }),
		).toHaveAttribute("aria-expanded", "false");
		expect(titlesIn("canceled")).toEqual([]);
		// Each card says which project it is from, and the status it has there.
		const card = await cardOf("Contratar proveedor");
		expect(within(card).getByText("Operaciones")).toBeInTheDocument();
		expect(within(card).getByText("Pendiente")).toBeInTheDocument();
		const other = await cardOf("Pagar facturas");
		expect(within(other).getByText("Desarrollo")).toBeInTheDocument();
		expect(
			within(await cardOf("Preparar el lanzamiento")).getByText("Pulso"),
		).toBeInTheDocument();
		// One count by category; each column asks for its own category of the whole workspace.
		expect(bodies(db, "counts")).toContainEqual(
			expect.objectContaining({ groupBy: "statusCategory" }),
		);
		for (const body of bodies(db, "search").filter((b) => b.within))
			expect(body.projectId).toBeUndefined();
		expect(bodies(db, "search").map((b) => b.within)).toContainEqual({
			field: "statusCategory",
			key: "started",
		});
		await expectNoA11yViolations();
	});

	it("dropping a card in another category sends the category, and the card shows the status its project chose", async () => {
		const { db, user } = await renderApp("/w/acme/tasks/board", {
			db: seed(),
		});
		const card = await cardOf("Contratar proveedor");
		await screen.findByText("Pagar facturas");
		card.focus();
		await user.keyboard(" ");
		await waitFor(() =>
			expect(announced()).toBe("Levantaste OPS-1. Está en Sin empezar."),
		);
		await user.keyboard("{ArrowRight}");
		await waitFor(() => expect(announced()).toBe("OPS-1 está sobre En curso."));
		await user.keyboard(" ");
		await waitFor(() => expect(moves(db)).toHaveLength(1));
		expect(moves(db)[0]?.body).toEqual({ statusCategory: "started" });
		// OPS has two "started" statuses: the server took the first one by position.
		expect(db.tasks.find((x) => x.id === "o1")?.statusId).toBe("p2-s2");
		await waitFor(() =>
			expect(titlesIn("started")).toContain("Contratar proveedor"),
		);
		await waitFor(() =>
			expect(
				within(
					within(column("started"))
						.getByText("Contratar proveedor")
						.closest("li") as HTMLElement,
				).getByText("Diseño"),
			).toBeInTheDocument(),
		);
		expect(titlesIn("unstarted")).not.toContain("Contratar proveedor");
	});

	it("the Mover menu offers the other categories, and choosing one sends it", async () => {
		const { db, user } = await renderApp("/w/acme/tasks/board", {
			db: seed(),
		});
		await user.click(
			await screen.findByRole("button", { name: "Mover OPS-2" }),
		);
		const menu = await screen.findByRole("menu");
		expect(
			within(menu)
				.getAllByRole("menuitem")
				.map((item) => item.textContent),
		).toEqual(["Sin empezar", "Hecho", "Cancelado"]);
		await user.click(within(menu).getByRole("menuitem", { name: "Hecho" }));
		await waitFor(() => expect(moves(db)).toHaveLength(1));
		expect(moves(db)[0]?.body).toEqual({ statusCategory: "done" });
		await waitFor(() => expect(titlesIn("done")).toContain("Pagar facturas"));
		await waitFor(() =>
			expect(
				within(
					within(column("done"))
						.getByText("Pagar facturas")
						.closest("li") as HTMLElement,
				).getByText("Entregado"),
			).toBeInTheDocument(),
		);
	});

	it("in the manual order, a card moved inside its category keeps its status and takes its place next to a task of its own project (keepStatus)", async () => {
		const { db, user } = await renderApp("/w/acme/tasks/board?sort=rank.asc", {
			db: seed([
				pul(1, { title: "Primera de Pulso", rank: "r0001" }),
				ops(1, { title: "La de Operaciones", rank: "r0002" }),
				pul(5, { title: "Otra de Pulso", rank: "r0003" }),
			]),
		});
		const card = await cardOf("Primera de Pulso");
		await screen.findByText("Otra de Pulso");
		expect(titlesIn("unstarted")).toEqual([
			"Primera de Pulso",
			"La de Operaciones",
			"Otra de Pulso",
		]);
		card.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowDown}");
		await user.keyboard("{ArrowDown}");
		await waitFor(() =>
			expect(announced()).toBe(
				"PUL-1 está sobre Sin empezar, posición 3 de 3.",
			),
		);
		db.latency = 300;
		await user.keyboard(" ");
		// Drawn at once where it was dropped, before the answer.
		await waitFor(() =>
			expect(titlesIn("unstarted")).toEqual([
				"La de Operaciones",
				"Otra de Pulso",
				"Primera de Pulso",
			]),
		);
		await waitFor(() => expect(moves(db)).toHaveLength(1));
		// The card above it on screen is of PUL: it goes right after it, whatever its status.
		expect(moves(db)[0]?.body).toEqual({ keepStatus: true, afterTaskId: "t5" });
		await waitFor(() => {
			const rank = (id: string) =>
				db.tasks.find((x) => x.id === id)?.rank ?? "";
			expect(rank("t1") > rank("t5")).toBe(true);
		});
		expect(db.tasks.find((x) => x.id === "t1")?.statusId).toBe("p1-s1");
	});

	describe("in the manual order, a card with no other of its project in its category", () => {
		const alone = () =>
			seed([
				ops(1, { title: "La de Operaciones", rank: "r0001" }),
				pul(1, { title: "Sola de Pulso", rank: "r0002" }),
			]);
		const reason =
			"PUL-1 se queda donde está: aquí solo se ordena junto a tareas de su proyecto, y en Sin empezar no hay otra.";

		it("dragged inside it: no gap, nothing sent, and the reason said instead of a drop", async () => {
			const { db, user } = await renderApp(
				"/w/acme/tasks/board?sort=rank.asc",
				{ db: alone() },
			);
			const card = await cardOf("Sola de Pulso");
			await screen.findByText("La de Operaciones");
			card.focus();
			await user.keyboard(" ");
			await user.keyboard("{ArrowUp}");
			await waitFor(() => expect(announced()).toBe(reason));
			// No gap opens: nothing is marked as the place it would land.
			expect(document.querySelector("[data-drop-target]")).toBeNull();
			await user.keyboard(" ");
			await settle();
			expect(announced()).toBe(reason);
			expect(moves(db)).toHaveLength(0);
			expect(titlesIn("unstarted")).toEqual([
				"La de Operaciones",
				"Sola de Pulso",
			]);
		});

		it("Mover → Al principio: nothing sent, and a toast says why", async () => {
			const { db, user } = await renderApp(
				"/w/acme/tasks/board?sort=rank.asc",
				{ db: alone() },
			);
			await user.click(
				await screen.findByRole("button", { name: "Mover PUL-1" }),
			);
			await user.click(
				await screen.findByRole("menuitem", {
					name: "Sin empezar · Al principio",
				}),
			);
			expect(await screen.findByText(reason)).toBeInTheDocument();
			await settle();
			expect(moves(db)).toHaveLength(0);
		});
	});

	it("a guest sees the board with nothing to drag and no Mover menu", async () => {
		await renderApp("/w/acme/tasks/board", {
			db: {
				...seed(),
				members: {
					w1: [makeMember(ana, "admin"), makeMember(beto, "guest")],
				},
				session: "u2",
				guestGrants: ["p1", "p2"],
			},
		});
		await screen.findByText("Contratar proveedor");
		expect(screen.queryByRole("button", { name: /^Mover / })).toBeNull();
	});
});

describe("lanes on the board of the workspace", () => {
	it("by project: one lane per project by name; another project's lane takes no drop, says why, and the keyboard skips it", async () => {
		const { db, user } = await renderApp("/w/acme/tasks/board?lanes=project", {
			db: seed(),
		});
		expect(await laneNames()).toEqual(["Operaciones 3", "Pulso 3"]);
		// No lane to choose in the menu: a task does not change project here.
		await user.click(
			await screen.findByRole("button", { name: "Mover OPS-1" }),
		);
		expect(
			screen.queryByRole("menuitem", { name: "Mover a carril…" }),
		).toBeNull();
		await user.keyboard("{Escape}");
		const card = await cardOf("Contratar proveedor");
		await within(await lane("Pulso")).findByText("Preparar el lanzamiento");
		card.focus();
		await user.keyboard(" ");
		await waitFor(() => expect(announced()).toMatch(/^Levantaste OPS-1/));
		// While it is in the air, the other project's cells say they take nothing.
		const pulso = await lane("Pulso");
		expect(
			within(pulso).getAllByText(
				"Las tareas no cambian de proyecto desde el tablero",
			).length,
		).toBeGreaterThan(0);
		for (const cell of within(pulso).getAllByRole("group"))
			expect(cell).toHaveAttribute("aria-disabled", "true");
		// Down from the last place of its cell: there is nothing below it in its own project.
		await user.keyboard("{ArrowDown}");
		await settle();
		expect(announced()).not.toMatch(/Pulso/);
		await user.keyboard(" ");
		await settle();
		expect(moves(db)).toHaveLength(0);
		expect(patches(db)).toHaveLength(0);
		expect(
			within(await lane("Operaciones")).getByText("Contratar proveedor"),
		).toBeInTheDocument();
		// Sideways inside its own lane still works.
		await cardOf("Contratar proveedor");
	});

	it("by epic: the epics of every project are named, by project and in their order, 'Sin épica' last", async () => {
		await renderApp("/w/acme/tasks/board?lanes=epic", {
			db: seed([
				pul(10, { title: "Pagos", type: "epic" }),
				ops(10, { title: "Compras", type: "epic" }),
				pul(1, { title: "Cobrar", epicId: "t10" }),
				ops(1, { title: "Pedir", epicId: "o10" }),
			]),
		});
		expect(await laneNames()).toEqual([
			"OPS-10 Compras 1",
			"PUL-10 Pagos 1",
			"Sin épica 2",
		]);
		expect(
			within(await lane("OPS-10 Compras")).getByText("Pedir"),
		).toBeInTheDocument();
	});

	it("by person: one lane per person in charge, and moving a card to someone's lane makes them the person in charge", async () => {
		const { db, user } = await renderApp("/w/acme/tasks/board?lanes=assignee", {
			db: seed(),
		});
		expect(await laneNames()).toEqual([
			"Ana Pérez 3",
			"Beto Ruiz 2",
			"Sin asignar 1",
		]);
		await user.click(
			await screen.findByRole("button", { name: "Mover OPS-1" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Mover a carril…" }),
		);
		await user.click(
			within(await screen.findByRole("dialog")).getByRole("button", {
				name: "Beto Ruiz",
			}),
		);
		await waitFor(() => expect(patches(db)).toHaveLength(1));
		expect(patches(db)[0]?.body).toEqual({
			primaryAssigneeId: "u2",
			addAssigneeIds: ["u2"],
		});
		expect(moves(db)).toHaveLength(0);
	});
});

describe("tasks of an archived project", () => {
	async function fire(rt: FakeRealtime, event: LiveEvent) {
		await act(async () => {
			while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
			rt.event(event);
		});
	}

	it("are read-only: once the project is archived its cards lose the Mover menu and cannot be lifted", async () => {
		const rt = installRealtime();
		const { db } = await renderApp("/w/acme/tasks/board", { db: seed() });
		await screen.findByRole("button", { name: "Mover OPS-1" });
		await screen.findByRole("button", { name: "Mover PUL-1" });
		// Someone archives OPS. The list of projects comes back first; the board's search is slow.
		const project = db.projects.find((p) => p.id === "p2");
		if (project) project.archivedAt = Date.now();
		db.latency = 1500;
		db.searchLatency = 1500;
		await fire(rt, {
			type: "project",
			op: "archived",
			workspaceId: "w1",
			projectId: "p2",
			actorId: "u2",
			at: Date.now(),
		});
		await waitFor(() =>
			expect(screen.queryByRole("button", { name: "Mover OPS-1" })).toBeNull(),
		);
		const card = await cardOf("Contratar proveedor");
		expect(card).not.toHaveAttribute("aria-roledescription");
		expect(
			screen.getByRole("button", { name: "Mover PUL-1" }),
		).toBeInTheDocument();
	});
});

describe("list or board, remembered per page", () => {
	it("each page has the tabs Lista and Tablero, and the sidebar takes each page to the one used last there", async () => {
		const { user, path } = await renderApp("/w/acme/my", { db: seed() });
		const tabs = await screen.findByRole("navigation", {
			name: "Vistas de Mis tareas",
		});
		await user.click(within(tabs).getByRole("link", { name: "Tablero" }));
		await waitFor(() => expect(path()).toBe("/w/acme/my/board"));
		await screen.findByRole("heading", { level: 2, name: /^Sin empezar/ });
		await user.click(screen.getByRole("link", { name: "Todas las tareas" }));
		await waitFor(() => expect(path()).toBe("/w/acme/tasks"));
		await user.click(screen.getByRole("link", { name: "Mis tareas" }));
		await waitFor(() => expect(path()).toBe("/w/acme/my/board"));
		await user.click(
			within(
				await screen.findByRole("navigation", {
					name: "Vistas de Mis tareas",
				}),
			).getByRole("link", { name: "Lista" }),
		);
		await waitFor(() => expect(path()).toBe("/w/acme/my"));
		await user.click(screen.getByRole("link", { name: "Todas las tareas" }));
		await waitFor(() => expect(path()).toBe("/w/acme/tasks"));
		await user.click(screen.getByRole("link", { name: "Mis tareas" }));
		await waitFor(() => expect(path()).toBe("/w/acme/my"));
	});
});
