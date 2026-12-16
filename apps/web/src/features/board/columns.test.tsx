import type { LiveEvent, TaskSummaryDTO } from "@ocicat/shared";
import {
	act,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	makeMember,
	makeProject,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import type { FakeRealtime } from "../../testing/realtimeHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";
import { columnDropOf } from "./BoardDnd";
import { stepTargetOf, withStatusMoved } from "./columnTools";
import { stubLayout } from "./dndLayout";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const TODO = "p1-s1";
const DOING = "p1-s2";
const REVIEW = "p1-s3";
const DONE = "p1-s4";
const inStatus = (n: number, statusId: string): TaskSummaryDTO =>
	makeTask({ number: n, statusId });
const tasks = () => [
	inStatus(1, TODO),
	inStatus(2, DOING),
	inStatus(3, REVIEW),
	inStatus(4, DONE),
];

type Call = { method: string; path: string; body: unknown };
const callsTo = (db: { calls: Call[] }, method: string, path: RegExp) =>
	db.calls.filter((c) => c.method === method && path.test(c.path));
const head = (name: string) =>
	screen.findByRole("heading", { level: 2, name: new RegExp(`^${name}`) });
const names = () =>
	screen
		.getAllByRole("heading", { level: 2 })
		.map((h) => h.textContent?.replace(/\s*\d+$/, "").trim());
const menuOf = async (
	user: Awaited<ReturnType<typeof renderApp>>["user"],
	name: string,
) =>
	user.click(
		await screen.findByRole("button", {
			name: `Opciones de la columna ${name}`,
		}),
	);
const announced = () =>
	document.querySelector('[aria-live="assertive"]')?.textContent ?? "";

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("who manages the columns on the board", () => {
	it("whoever may manage the statuses gets the menu of each column and the add button", async () => {
		await renderApp("/w/acme/p/PUL/board", { db: { tasks: tasks() } });
		await head("En curso");
		expect(
			screen.getByRole("button", { name: "Opciones de la columna En curso" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Añadir columna" }),
		).toBeInTheDocument();
		await expectNoA11yViolations();
	});

	it("a guest sees the board as before: no menu, no add button", async () => {
		await renderApp("/w/acme/p/PUL/board", {
			db: {
				tasks: tasks(),
				session: "u2",
				guestGrants: ["p1"],
				members: { w1: [makeMember(ana, "admin"), makeMember(beto, "guest")] },
			},
		});
		await head("En curso");
		expect(
			screen.queryByRole("button", { name: /^Opciones de la columna/ }),
		).toBeNull();
		expect(screen.queryByRole("button", { name: "Añadir columna" })).toBeNull();
	});

	it("a member a policy keeps from managing the project (project.manage) gets none either", async () => {
		await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: tasks(), policyDenies: { p1: ["project.manage"] } },
		});
		await head("En curso");
		// They still move cards.
		expect(
			await screen.findByRole("button", { name: "Mover PUL-1" }),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: /^Opciones de la columna/ }),
		).toBeNull();
		expect(screen.queryByRole("button", { name: "Añadir columna" })).toBeNull();
	});

	it("an archived project has none", async () => {
		await renderApp("/w/acme/p/PUL/board", {
			db: {
				tasks: tasks(),
				projects: [
					makeProject({ archivedAt: Date.now() }),
					makeProject({ id: "p2", key: "WEB", name: "Web" }),
				],
			},
		});
		await head("En curso");
		expect(
			screen.queryByRole("button", { name: /^Opciones de la columna/ }),
		).toBeNull();
		expect(screen.queryByRole("button", { name: "Añadir columna" })).toBeNull();
	});
});

describe("adding a column with the + after the last one", () => {
	it("asks for a name, keeping the button on the name's line under the message", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: tasks() },
		});
		await user.click(
			await screen.findByRole("button", { name: "Añadir columna" }),
		);
		const panel = await screen.findByRole("dialog", { name: "Nueva columna" });
		const name = within(panel).getByRole("textbox", { name: "Nombre" });
		expect(name).toHaveFocus();
		const add = within(panel).getByRole("button", { name: "Añadir" });
		await user.click(add);
		const message = await within(panel).findByRole("alert");
		expect(message).toHaveTextContent("Este campo es obligatorio");
		expect(name).toHaveAttribute("aria-invalid", "true");
		// The field (with its message under it) and the button share a row: the button stays next
		// to the name, at the top of the row, whatever grows under the field.
		const row = add.parentElement as HTMLElement;
		expect(row.contains(name)).toBe(true);
		expect(row.contains(message)).toBe(true);
		expect(row.firstElementChild?.contains(name)).toBe(true);
		expect(row.lastElementChild).toBe(add);
		expect(callsTo(db, "POST", /\/projects\/p1\/statuses$/)).toHaveLength(0);
	});

	it("adds it at the end of the group chosen (En curso by default), and the column shows", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: tasks() },
		});
		await user.click(
			await screen.findByRole("button", { name: "Añadir columna" }),
		);
		const panel = await screen.findByRole("dialog", { name: "Nueva columna" });
		expect(
			within(panel).getByRole("combobox", { name: "Grupo" }),
		).toHaveTextContent("En curso");
		await user.type(
			within(panel).getByRole("textbox", { name: "Nombre" }),
			"Bloqueado{Enter}",
		);
		await waitFor(() =>
			expect(callsTo(db, "POST", /\/projects\/p1\/statuses$/)[0]?.body).toEqual(
				{ name: "Bloqueado", category: "started", color: "amber" },
			),
		);
		expect(
			await screen.findByText("Se añadió la columna «Bloqueado»"),
		).toBeInTheDocument();
		await head("Bloqueado");
		expect(names()).toEqual([
			"Por hacer",
			"En curso",
			"En revisión",
			"Bloqueado",
			"Hecho",
			"Cancelado",
		]);
		expect(screen.queryByRole("dialog", { name: "Nueva columna" })).toBeNull();
	});

	it("takes another group, and shows the server's refusal under the name", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: tasks() },
		});
		await user.click(
			await screen.findByRole("button", { name: "Añadir columna" }),
		);
		const panel = await screen.findByRole("dialog", { name: "Nueva columna" });
		await user.click(within(panel).getByRole("combobox", { name: "Grupo" }));
		await user.click(await screen.findByRole("option", { name: "Hecho" }));
		await user.type(
			within(panel).getByRole("textbox", { name: "Nombre" }),
			"en curso{Enter}",
		);
		expect(
			await within(panel).findByText("Ya existe un estado con ese nombre"),
		).toBeInTheDocument();
		expect(callsTo(db, "POST", /\/projects\/p1\/statuses$/)[0]?.body).toEqual({
			name: "en curso",
			category: "done",
			color: "green",
		});
	});
});

describe("the menu of a column", () => {
	it("adds a column to the right of another one, in its group, in one request", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: tasks() },
		});
		await menuOf(user, "En curso");
		await user.click(
			await screen.findByRole("menuitem", {
				name: "Añadir columna a la derecha",
			}),
		);
		const panel = await screen.findByRole("dialog", {
			name: "Añadir columna a la derecha",
		});
		expect(panel).toHaveTextContent(
			"Va a la derecha de «En curso», en el grupo «En curso».",
		);
		const name = within(panel).getByRole("textbox", { name: "Nombre" });
		await waitFor(() => expect(name).toHaveFocus());
		await user.type(name, "Bloqueado{Enter}");
		await waitFor(() =>
			expect(callsTo(db, "POST", /\/projects\/p1\/statuses$/)[0]?.body).toEqual(
				{
					name: "Bloqueado",
					category: "started",
					color: "amber",
					afterStatusId: DOING,
				},
			),
		);
		await head("Bloqueado");
		expect(names().slice(0, 4)).toEqual([
			"Por hacer",
			"En curso",
			"Bloqueado",
			"En revisión",
		]);
	});

	it("adds a column to the left of the first one as the first of the board", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: tasks() },
		});
		await menuOf(user, "Por hacer");
		await user.click(
			await screen.findByRole("menuitem", {
				name: "Añadir columna a la izquierda",
			}),
		);
		const panel = await screen.findByRole("dialog", {
			name: "Añadir columna a la izquierda",
		});
		await user.type(
			within(panel).getByRole("textbox", { name: "Nombre" }),
			"Ideas{Enter}",
		);
		await waitFor(() =>
			expect(callsTo(db, "POST", /\/projects\/p1\/statuses$/)[0]?.body).toEqual(
				{
					name: "Ideas",
					category: "unstarted",
					color: "gray",
					afterStatusId: null,
				},
			),
		);
		await head("Ideas");
		expect(names()[0]).toBe("Ideas");
	});

	it("renames in place: the name is selected, Enter saves, and the focus goes back to the menu", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: tasks() },
		});
		await menuOf(user, "En curso");
		await user.click(
			await screen.findByRole("menuitem", { name: "Renombrar" }),
		);
		const field = await screen.findByRole("textbox", {
			name: "Nombre de En curso",
		});
		await waitFor(() => expect(field).toHaveFocus());
		await user.keyboard("Doing{Enter}");
		await waitFor(() =>
			expect(callsTo(db, "PATCH", /\/statuses\/p1-s2$/)[0]?.body).toEqual({
				name: "Doing",
			}),
		);
		await head("Doing");
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: "Opciones de la columna Doing" }),
			).toHaveFocus(),
		);
	});

	it("Escape leaves a rename without saving", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: tasks() },
		});
		await menuOf(user, "En curso");
		await user.click(
			await screen.findByRole("menuitem", { name: "Renombrar" }),
		);
		const field = await screen.findByRole("textbox", {
			name: "Nombre de En curso",
		});
		await waitFor(() => expect(field).toHaveFocus());
		await user.keyboard("Otro{Escape}");
		await head("En curso");
		expect(callsTo(db, "PATCH", /\/statuses\//)).toHaveLength(0);
	});

	it("changes the colour and the task limit, and refuses a limit that is not one", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: tasks() },
		});
		await menuOf(user, "En curso");
		await user.click(await screen.findByRole("menuitem", { name: "Color" }));
		const colors = await screen.findByRole("dialog", {
			name: "Color de En curso",
		});
		await user.click(within(colors).getByRole("radio", { name: "Azul" }));
		await waitFor(() =>
			expect(callsTo(db, "PATCH", /\/statuses\/p1-s2$/)[0]?.body).toEqual({
				color: "blue",
			}),
		);
		await menuOf(user, "En curso");
		await user.click(
			await screen.findByRole("menuitem", { name: "Límite de tareas" }),
		);
		const wip = await screen.findByRole("dialog", {
			name: "Límite de En curso",
		});
		const box = within(wip).getByRole("spinbutton", {
			name: "Límite de tareas",
		});
		await user.type(box, "0");
		await user.click(within(wip).getByRole("button", { name: "Guardar" }));
		expect(
			await within(wip).findByText(
				"El límite debe ser un número entero de 1 a 999",
			),
		).toBeInTheDocument();
		await user.clear(box);
		await user.type(box, "3{Enter}");
		await waitFor(() =>
			expect(callsTo(db, "PATCH", /\/statuses\/p1-s2$/)[1]?.body).toEqual({
				wipLimit: 3,
			}),
		);
		expect(await screen.findByText(/1 \/ 3/)).toBeInTheDocument();
	});

	it("moves a column one step within its group, never past its edge", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: tasks() },
		});
		await menuOf(user, "En curso");
		expect(
			await screen.findByRole("menuitem", { name: "Mover a la izquierda" }),
		).toHaveAttribute("aria-disabled", "true");
		await user.click(
			screen.getByRole("menuitem", { name: "Mover a la derecha" }),
		);
		await waitFor(() =>
			expect(callsTo(db, "POST", /\/statuses\/p1-s2\/move$/)[0]?.body).toEqual({
				afterStatusId: REVIEW,
			}),
		);
		expect(
			await screen.findByText("En curso: posición 2 de 2"),
		).toBeInTheDocument();
		await waitFor(() =>
			expect(names().slice(0, 3)).toEqual([
				"Por hacer",
				"En revisión",
				"En curso",
			]),
		);
		await menuOf(user, "En curso");
		expect(
			await screen.findByRole("menuitem", { name: "Mover a la derecha" }),
		).toHaveAttribute("aria-disabled", "true");
		// Por hacer is alone in its group: it cannot move either way.
		await user.keyboard("{Escape}");
		await menuOf(user, "Por hacer");
		expect(
			await screen.findByRole("menuitem", { name: "Mover a la izquierda" }),
		).toHaveAttribute("aria-disabled", "true");
		expect(
			screen.getByRole("menuitem", { name: "Mover a la derecha" }),
		).toHaveAttribute("aria-disabled", "true");
	});

	it("deletes with the status that receives its tasks, and keeps the last of a group", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: tasks() },
		});
		await menuOf(user, "En revisión");
		await user.click(await screen.findByRole("menuitem", { name: "Eliminar" }));
		const dialog = await screen.findByRole("dialog", {
			name: "Eliminar En revisión",
		});
		// Another status of its group first.
		expect(
			within(dialog).getByRole("combobox", { name: "Mover sus tareas a" }),
		).toHaveTextContent("En curso");
		await user.click(within(dialog).getByRole("button", { name: "Eliminar" }));
		await waitFor(() =>
			expect(callsTo(db, "DELETE", /\/statuses\/p1-s3/)[0]?.path).toBe(
				`/statuses/p1-s3?replacement=${DOING}`,
			),
		);
		expect(
			await screen.findByText("Se eliminó En revisión"),
		).toBeInTheDocument();
		await waitFor(() =>
			expect(
				screen.queryByRole("heading", { level: 2, name: /^En revisión/ }),
			).toBeNull(),
		);
		// En curso is now the only one of its group: the server keeps it, and the dialog says why.
		await menuOf(user, "En curso");
		await user.click(await screen.findByRole("menuitem", { name: "Eliminar" }));
		const last = await screen.findByRole("dialog", {
			name: "Eliminar En curso",
		});
		await user.click(within(last).getByRole("button", { name: "Eliminar" }));
		expect(
			await within(last).findByText(
				"Cada categoría necesita al menos un estado",
			),
		).toBeInTheDocument();
		await user.click(within(last).getByRole("button", { name: "Cancelar" }));
		await head("En curso");
	});
});

describe("dragging a column by its heading", () => {
	beforeEach(() => {
		stubLayout();
	});
	const press = (el: Element, x: number, y: number) =>
		fireEvent.mouseDown(el, { button: 0, clientX: x, clientY: y });
	const moveTo = (x: number, y: number) =>
		fireEvent.mouseMove(document, { clientX: x, clientY: y });
	const drop = (x: number, y: number) =>
		fireEvent.mouseUp(document, { clientX: x, clientY: y });

	it("moves it within its group, where the bar showed", async () => {
		const { db } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: tasks() },
		});
		const review = await head("En revisión");
		await screen.findByText("Task 3");
		// Columns sit 300 px apart (stubLayout): the dragged one is the third, its target the second.
		press(review, 2 * 300 + 40, 20);
		moveTo(2 * 300 + 50, 20);
		await waitFor(() =>
			expect(announced()).toBe("Levantaste la columna En revisión."),
		);
		moveTo(300 + 60, 20);
		const doing = document.getElementById(`column-${DOING}`) as HTMLElement;
		await waitFor(() =>
			expect(doing).toHaveAttribute("data-column-drop", "before"),
		);
		expect(announced()).toBe(
			"La columna En revisión iría a la izquierda de En curso.",
		);
		drop(300 + 60, 20);
		await waitFor(() =>
			expect(callsTo(db, "POST", /\/statuses\/p1-s3\/move$/)[0]?.body).toEqual({
				afterStatusId: TODO,
			}),
		);
		expect(announced()).toBe(
			"Soltaste la columna En revisión a la izquierda de En curso.",
		);
		await waitFor(() =>
			expect(names().slice(0, 3)).toEqual([
				"Por hacer",
				"En revisión",
				"En curso",
			]),
		);
	});

	it("refuses another group: nothing moves, the column stays and a notice says why", async () => {
		const { db } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: tasks() },
		});
		const review = await head("En revisión");
		await screen.findByText("Task 3");
		press(review, 2 * 300 + 40, 20);
		moveTo(2 * 300 + 50, 20);
		await waitFor(() => expect(announced()).toMatch(/^Levantaste la columna/));
		// Over the done column, another group.
		moveTo(3 * 300 + 60, 20);
		const done = document.getElementById(`column-${DONE}`) as HTMLElement;
		await waitFor(() =>
			expect(done).toHaveAttribute("data-column-drop", "refused"),
		);
		expect(announced()).toBe(
			"La columna En revisión no puede ir junto a Hecho: solo se mueve dentro de su grupo, En curso.",
		);
		expect(
			document.querySelector("[data-column-overlay]")?.textContent,
		).toContain("Solo dentro de «En curso»");
		drop(3 * 300 + 60, 20);
		expect(
			await screen.findByText(
				"«En revisión» solo se mueve dentro de «En curso»",
			),
		).toBeInTheDocument();
		expect(
			screen.getByText(/En otro grupo cambiaría el estado de sus tareas/),
		).toBeInTheDocument();
		expect(announced()).toBe(
			"La columna En revisión volvió a su sitio: solo se mueve dentro de su grupo, En curso.",
		);
		expect(callsTo(db, "POST", /\/statuses\/[^/]+\/move$/)).toHaveLength(0);
		expect(done).not.toHaveAttribute("data-column-drop");
		expect(names().slice(0, 4)).toEqual([
			"Por hacer",
			"En curso",
			"En revisión",
			"Hecho",
		]);
	});

	it("a press on its menu button lifts nothing, and cards still drag as before", async () => {
		const { db } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: tasks() },
		});
		await screen.findByText("Task 3");
		const button = screen.getByRole("button", {
			name: "Opciones de la columna En revisión",
		});
		press(button, 2 * 300 + 260, 20);
		moveTo(2 * 300 + 200, 20);
		moveTo(300 + 60, 20);
		expect(announced()).not.toMatch(/Levantaste/);
		drop(300 + 60, 20);
		// A card goes from Por hacer to En curso, as before.
		const card = (await screen.findByText("Task 1")).closest(
			"li",
		) as HTMLElement;
		press(card, 20, 60);
		moveTo(30, 62);
		await waitFor(() => expect(announced()).toMatch(/^Levantaste PUL-1/));
		moveTo(320, 40 + 70);
		drop(320, 110);
		await waitFor(() =>
			expect(callsTo(db, "POST", /\/tasks\/[^/]+\/move$/)[0]?.body).toEqual({
				statusId: DOING,
				afterTaskId: "t2",
			}),
		);
		expect(callsTo(db, "POST", /\/statuses\/[^/]+\/move$/)).toHaveLength(0);
	});
});

describe("the column tools' rules", () => {
	const order = [
		{ id: "a", category: "unstarted" },
		{ id: "b", category: "started" },
		{ id: "c", category: "started" },
		{ id: "d", category: "started" },
		{ id: "e", category: "done" },
	] as never[];

	it("a dragged column lands beside a column of its group, and is refused elsewhere", () => {
		expect(columnDropOf(order, "d", "b", "before")).toMatchObject({
			kind: "move",
			afterStatusId: "a",
		});
		expect(columnDropOf(order, "b", "c", "after")).toMatchObject({
			kind: "move",
			afterStatusId: "c",
		});
		// Where it already is.
		expect(columnDropOf(order, "c", "b", "after")).toMatchObject({
			kind: "stays",
		});
		expect(columnDropOf(order, "c", "c", "before")).toMatchObject({
			kind: "stays",
		});
		expect(columnDropOf(order, "b", "a", "after")).toMatchObject({
			kind: "refused",
		});
		expect(columnDropOf(order, "d", "e", "before")).toMatchObject({
			kind: "refused",
		});
	});

	it("one step goes to the neighbour of its group, never out of it", () => {
		const [, b, c, d] = order as unknown as { id: string }[];
		expect(stepTargetOf(order, b as never, -1)).toBeUndefined();
		expect(stepTargetOf(order, b as never, 1)).toBe("c");
		expect(stepTargetOf(order, c as never, -1)).toBe("a");
		expect(stepTargetOf(order, d as never, 1)).toBeUndefined();
	});

	it("places a moved status at once between the same neighbours as the server", () => {
		const project = {
			statuses: [
				{ id: "a", position: "a0" },
				{ id: "b", position: "a1" },
				{ id: "c", position: "a2" },
			],
		} as never;
		const moved = withStatusMoved(project, "c", "a") as unknown as {
			statuses: { id: string; position: string }[];
		};
		expect(moved.statuses.map((s) => s.id)).toEqual(["a", "c", "b"]);
		const position = moved.statuses[1]?.position ?? "";
		expect(position > "a0").toBe(true);
		expect(position < "a1").toBe(true);
	});
});

describe("columns changed by someone else", () => {
	it("a column added elsewhere shows on the board (live)", async () => {
		const rt: FakeRealtime = installRealtime();
		const { db } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: tasks() },
		});
		await head("En curso");
		const doing = db.statuses.find((s) => s.id === DOING);
		db.statuses.push({
			...(doing as NonNullable<typeof doing>),
			id: "p1-s9",
			name: "Bloqueado",
			position: `${doing?.position}V`,
			taskCount: 0,
		});
		const event: LiveEvent = {
			type: "project",
			op: "statuses",
			workspaceId: "w1",
			projectId: "p1",
			actorId: "u2",
			at: Date.now(),
		};
		await act(async () => {
			while (rt.open === 0) await new Promise((r) => setTimeout(r, 10));
			rt.event(event);
		});
		await head("Bloqueado");
		expect(names().slice(0, 4)).toEqual([
			"Por hacer",
			"En curso",
			"Bloqueado",
			"En revisión",
		]);
	});
});
