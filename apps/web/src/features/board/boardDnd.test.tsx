import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import {
	act,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activateLocale } from "../../i18n";
import {
	makeMember,
	makeProject,
	makeTask,
	makeUser,
} from "../../testing/fixtures";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { boardCollisions } from "./BoardDnd";
import {
	boardKeyboardCoordinates,
	boardSlots,
	type KeyboardColumn,
	nextSlot,
	type Slot,
} from "./boardKeyboard";
import { stubLayout } from "./dndLayout";
import {
	columnDropId,
	type DropColumn,
	dropTarget,
	isSamePlace,
} from "./dropTarget";

const ana = makeUser();
const beto = makeUser({
	id: "u2",
	name: "Beto Ruiz",
	email: "beto@example.com",
});
const asGuest = {
	session: "u2",
	guestGrants: ["p1"],
	members: { w1: [makeMember(ana, "admin"), makeMember(beto, "guest")] },
};

const TODO = "p1-s1";
const DOING = "p1-s2";
const CANCELED = "p1-s5";
const inStatus = (n: number, statusId: string) =>
	makeTask({ number: n, statusId }) satisfies TaskSummaryDTO;
const three = () => [inStatus(1, TODO), inStatus(2, TODO), inStatus(3, DOING)];

type Call = { path: string; body: unknown };
const moves = (db: { calls: Call[] }) =>
	db.calls.filter((c) => /\/tasks\/[^/]+\/move$/.test(c.path));

describe("dropTarget", () => {
	const columns: DropColumn[] = [
		{ statusId: "a", taskIds: ["t1", "t2", "t3"] },
		{ statusId: "b", taskIds: [] },
		{ statusId: "c", taskIds: ["t4"] },
	];

	it("puts the card at the top of a column when it is dropped on the upper half of the first card", () => {
		expect(dropTarget(columns, "t1", "top")).toEqual({
			toStatusId: "a",
			afterTaskId: null,
		});
	});

	it("puts it after a card when dropped on its lower half", () => {
		expect(dropTarget(columns, "t1", "bottom")).toEqual({
			toStatusId: "a",
			afterTaskId: "t1",
		});
		expect(dropTarget(columns, "t4", "bottom")).toEqual({
			toStatusId: "c",
			afterTaskId: "t4",
		});
	});

	it("puts it after the card above when dropped on the upper half of a later card", () => {
		expect(dropTarget(columns, "t3", "top")).toEqual({
			toStatusId: "a",
			afterTaskId: "t2",
		});
	});

	it("goes to the top of an empty or folded column", () => {
		expect(dropTarget(columns, columnDropId("b"), "bottom")).toEqual({
			toStatusId: "b",
			afterTaskId: null,
		});
	});

	it("leaves the dragged card out of the neighbours", () => {
		// Dragging t2, dropped on the upper half of t3: right where it is, so after t1.
		expect(dropTarget(columns, "t3", "top", "t2")).toEqual({
			toStatusId: "a",
			afterTaskId: "t1",
		});
		// Dropped on the lower half of t1 while dragging t1 over itself: its own place.
		expect(dropTarget(columns, "t1", "bottom", "t1")).toEqual({
			toStatusId: "a",
			afterTaskId: null,
		});
	});

	it("knows nothing about an id that is not on the board", () => {
		expect(dropTarget(columns, "nope", "top")).toBeNull();
		expect(dropTarget(columns, columnDropId("zzz"), "top")).toBeNull();
	});

	it("says when a target is the dragged card's own place", () => {
		expect(
			isSamePlace(columns, "t2", { toStatusId: "a", afterTaskId: "t1" }),
		).toBe(true);
		expect(
			isSamePlace(columns, "t1", { toStatusId: "a", afterTaskId: null }),
		).toBe(true);
		expect(
			isSamePlace(columns, "t2", { toStatusId: "a", afterTaskId: "t3" }),
		).toBe(false);
		expect(
			isSamePlace(columns, "t2", { toStatusId: "b", afterTaskId: null }),
		).toBe(false);
	});
});

describe("the keyboard's places", () => {
	const box = (left: number, top: number, height = 90) => ({
		left,
		top,
		width: 200,
		height,
	});
	const columns: KeyboardColumn[] = [
		{
			statusId: "a",
			box: box(0, 0, 600),
			cards: [
				{ id: "t1", box: box(0, 40) },
				{ id: "t2", box: box(0, 140) },
				{ id: "t3", box: box(0, 240) },
			],
		},
		{ statusId: "b", box: box(300, 0, 600), cards: [] },
		{
			statusId: "c",
			box: box(600, 0, 600),
			cards: [{ id: "t4", box: box(600, 40) }],
		},
	];

	it("has a place before each other card and one after the last, the card's own place at its centre", () => {
		const slots = boardSlots(columns, "t2");
		expect(
			slots.map((col) =>
				col.map((s) => `${s.toStatusId}:${s.afterTaskId ?? "top"}`),
			),
		).toEqual([["a:top", "a:t1", "a:t3"], ["b:top"], ["c:top", "c:t4"]]);
		const own = slots[0]?.[1];
		expect(own).toMatchObject({ x: 100, y: 185 });
	});

	it("walks down and up a column, one place per key", () => {
		const slots = boardSlots(columns, "t1");
		const own = slots[0]?.[0];
		expect(own).toMatchObject({ afterTaskId: null, y: 85 });
		const down = nextSlot(
			slots,
			{ x: own?.x ?? 0, y: own?.y ?? 0 },
			"ArrowDown",
		);
		expect(down).toMatchObject({ toStatusId: "a", afterTaskId: "t2" });
		expect(
			nextSlot(slots, { x: own?.x ?? 0, y: own?.y ?? 0 }, "ArrowUp"),
		).toBeNull();
		const last = slots[0]?.[2];
		expect(
			nextSlot(slots, { x: last?.x ?? 0, y: last?.y ?? 0 }, "ArrowDown"),
		).toBeNull();
	});

	it("goes to the next column on the right at the same place from the top, and back", () => {
		const slots = boardSlots(columns, "t3");
		const own = slots[0]?.[2];
		const here = { x: own?.x ?? 0, y: own?.y ?? 0 };
		const empty = nextSlot(slots, here, "ArrowRight");
		expect(empty).toMatchObject({ toStatusId: "b", afterTaskId: null });
		const further = nextSlot(
			slots,
			{ x: empty?.x ?? 0, y: empty?.y ?? 0 },
			"ArrowRight",
		);
		expect(further).toMatchObject({ toStatusId: "c" });
		expect(
			nextSlot(slots, { x: empty?.x ?? 0, y: empty?.y ?? 0 }, "ArrowLeft"),
		).toMatchObject({ toStatusId: "a" });
		expect(
			nextSlot(slots, { x: further?.x ?? 0, y: further?.y ?? 0 }, "ArrowRight"),
		).toBeNull();
		expect(nextSlot(slots, here, "KeyA")).toBeNull();
	});

	it("is the coordinate getter dnd-kit calls: a corner that centres the card on the place", () => {
		const rects = new Map<string, ReturnType<typeof box>>();
		const containers = [
			{ id: "column:a", data: { current: { type: "column", statusId: "a" } } },
			{ id: "column:b", data: { current: { type: "column", statusId: "b" } } },
			{ id: "t1", data: { current: { type: "card", statusId: "a" } } },
			{ id: "t2", data: { current: { type: "card", statusId: "a" } } },
		];
		rects.set("column:a", box(0, 0, 600));
		rects.set("column:b", box(300, 0, 600));
		rects.set("t1", box(0, 40));
		rects.set("t2", box(0, 140));
		const result = boardKeyboardCoordinates(
			new KeyboardEvent("keydown", { code: "ArrowRight" }),
			{
				active: { id: "t1" },
				currentCoordinates: { x: 0, y: 40 },
				context: {
					active: { id: "t1" },
					collisionRect: { left: 0, top: 40, width: 200, height: 90 },
					droppableRects: rects,
					droppableContainers: { getEnabled: () => containers },
				},
			} as unknown as Parameters<typeof boardKeyboardCoordinates>[1],
		);
		// Column b is empty: its place is x = 300 + 100, y = 60; the corner is half a card up and left.
		expect(result).toEqual({ x: 300, y: 60 - 45 });
	});
});

describe("lanes: cells of lane × column", () => {
	const cells: DropColumn[] = [
		{ statusId: "a", laneKey: "u1", taskIds: ["t1"] },
		{ statusId: "b", laneKey: "u1", taskIds: [] },
		{ statusId: "a", laneKey: null, taskIds: ["t2", "t3"] },
		{ statusId: "b", laneKey: null, taskIds: [] },
	];

	it("a drop names the lane as well as the status", () => {
		expect(dropTarget(cells, "t3", "top")).toEqual({
			toStatusId: "a",
			toLaneKey: null,
			afterTaskId: "t2",
		});
		expect(dropTarget(cells, columnDropId("b", "u1"), "top")).toEqual({
			toStatusId: "b",
			toLaneKey: "u1",
			afterTaskId: null,
		});
		// The same status in another lane is another cell.
		expect(columnDropId("b", "u1")).not.toBe(columnDropId("b", null));
		expect(columnDropId("b", null)).not.toBe(columnDropId("b"));
		expect(dropTarget(cells, columnDropId("b", "nobody"), "top")).toBeNull();
	});

	it("the same status in another lane is not the same place", () => {
		expect(
			isSamePlace(cells, "t1", {
				toStatusId: "a",
				toLaneKey: "u1",
				afterTaskId: null,
			}),
		).toBe(true);
		expect(
			isSamePlace(cells, "t1", {
				toStatusId: "a",
				toLaneKey: null,
				afterTaskId: null,
			}),
		).toBe(false);
	});

	const box = (left: number, top: number, height = 90) => ({
		left,
		top,
		width: 200,
		height,
	});
	// Two lanes: Ana's from y = 0 to 400, nobody's from y = 500 to 900; columns a and b.
	const grid: KeyboardColumn[] = [
		{
			statusId: "a",
			laneKey: "u1",
			box: box(0, 0, 400),
			cards: [
				{ id: "t1", box: box(0, 40) },
				{ id: "t2", box: box(0, 140) },
			],
		},
		{ statusId: "b", laneKey: "u1", box: box(300, 0, 400), cards: [] },
		{
			statusId: "a",
			laneKey: null,
			box: box(0, 500, 400),
			cards: [{ id: "t3", box: box(0, 540) }],
		},
		{
			statusId: "b",
			laneKey: null,
			box: box(300, 500, 400),
			cards: [{ id: "t4", box: box(300, 540) }],
		},
	];
	const at = (slot: { x: number; y: number } | null | undefined) => ({
		x: slot?.x ?? -1,
		y: slot?.y ?? -1,
	});
	const name = (slot: Slot | null) =>
		slot
			? `${String(slot.toLaneKey)}/${slot.toStatusId}:${slot.afterTaskId ?? "top"}`
			: null;

	it("↓ past the last place of a cell goes to the same column of the lane below, ↑ comes back", () => {
		const slots = boardSlots(grid, "t2");
		const own = slots[0]?.[1];
		const down = nextSlot(slots, at(own), "ArrowDown");
		expect(name(down)).toBe("null/a:top");
		const further = nextSlot(slots, at(down), "ArrowDown");
		expect(name(further)).toBe("null/a:t3");
		expect(nextSlot(slots, at(further), "ArrowDown")).toBeNull();
		expect(name(nextSlot(slots, at(down), "ArrowUp"))).toBe("u1/a:t1");
	});

	it("← and → stay in the lane", () => {
		const slots = boardSlots(grid, "t3");
		const own = slots[2]?.[0];
		const right = nextSlot(slots, at(own), "ArrowRight");
		expect(name(right)).toBe("null/b:top");
		expect(nextSlot(slots, at(right), "ArrowRight")).toBeNull();
		const up = nextSlot(slots, at(right), "ArrowUp");
		expect(name(up)).toBe("u1/b:top");
		expect(name(nextSlot(slots, at(up), "ArrowLeft"))).toBe("u1/a:top");
	});

	it("the collision picks the cell under the point: lane by height, column by width", () => {
		const rect = (left: number, top: number, height: number) => ({
			left,
			top,
			width: 288,
			height,
			right: left + 288,
			bottom: top + height,
		});
		const container = (id: string, data: object) =>
			({ id, data: { current: data } }) as never;
		const containers = [
			container(columnDropId("a", "u1"), {
				type: "column",
				statusId: "a",
				laneKey: "u1",
			}),
			container(columnDropId("b", "u1"), {
				type: "column",
				statusId: "b",
				laneKey: "u1",
			}),
			container(columnDropId("a", null), {
				type: "column",
				statusId: "a",
				laneKey: null,
			}),
			container(columnDropId("b", null), {
				type: "column",
				statusId: "b",
				laneKey: null,
			}),
			container("t1", { type: "card", statusId: "a", laneKey: "u1" }),
			container("t3", { type: "card", statusId: "a", laneKey: null }),
		];
		const rects = new Map<string, ReturnType<typeof rect>>([
			[columnDropId("a", "u1"), rect(0, 0, 400)],
			[columnDropId("b", "u1"), rect(300, 0, 400)],
			[columnDropId("a", null), rect(0, 500, 400)],
			[columnDropId("b", null), rect(300, 500, 400)],
			["t1", rect(8, 40, 92)],
			["t3", rect(8, 540, 92)],
		]);
		const hit = (x: number, y: number) =>
			boardCollisions({
				droppableContainers: containers,
				droppableRects: rects,
				pointerCoordinates: { x, y },
				collisionRect: null,
			} as never)[0]?.id;
		expect(hit(100, 60)).toBe("t1");
		expect(hit(100, 600)).toBe("t3");
		expect(hit(400, 600)).toBe(columnDropId("b", null));
		expect(hit(400, 100)).toBe(columnDropId("b", "u1"));
		// Below the last lane by more than the leeway: nowhere.
		expect(hit(100, 1000)).toBeUndefined();
	});
});

const cardOf = async (title: string) =>
	(await screen.findByText(title)).closest("li") as HTMLElement;
/** A key press is settled once dnd-kit has measured it; a real person is never faster than this. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
const announced = () =>
	document.querySelector('[aria-live="assertive"]')?.textContent ?? "";

beforeEach(() => {
	localStorage.clear();
	stubLayout();
});
afterEach(async () => {
	vi.restoreAllMocks();
});

describe("dragging with the keyboard", () => {
	it("lifts with Space, moves with the arrows, drops with Space, and says where it is each time", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		const card = await cardOf("Tarea 2");
		await screen.findByText("Tarea 3");
		card.focus();
		await user.keyboard(" ");
		await waitFor(() =>
			expect(announced()).toBe(
				"Levantaste PUL-2. Está en Por hacer, posición 2 de 2.",
			),
		);
		await user.keyboard("{ArrowRight}");
		await waitFor(() =>
			expect(announced()).toBe("PUL-2 está sobre En curso, posición 2 de 2."),
		);
		await user.keyboard(" ");
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({
				statusId: DOING,
				afterTaskId: "t3",
			}),
		);
		expect(announced()).toBe("Soltaste PUL-2 en En curso, posición 2 de 2.");
		// A keyboard drop leaves the focus on the card, in its new column.
		await waitFor(() =>
			expect(
				within(document.getElementById(`column-${DOING}`) as HTMLElement)
					.getByText("Tarea 2")
					.closest("li"),
			).toHaveFocus(),
		);
		expect(
			within(document.getElementById(`column-${DOING}`) as HTMLElement)
				.getAllByRole("listitem")
				.map((c) => within(c).getByRole("link").textContent),
		).toEqual(["Tarea 3", "Tarea 2"]);
	});

	it("moves within a column and lands on the place it said", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		const card = await cardOf("Tarea 2");
		card.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowUp}");
		await waitFor(() =>
			expect(announced()).toBe("PUL-2 está sobre Por hacer, posición 1 de 2."),
		);
		await user.keyboard(" ");
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({ statusId: TODO, afterTaskId: null }),
		);
	});

	it("drops on its own place without asking for anything", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		const card = await cardOf("Tarea 2");
		card.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowUp}");
		await waitFor(() => expect(announced()).toMatch(/posición 1 de 2/));
		await user.keyboard("{ArrowDown}");
		await waitFor(() => expect(announced()).toMatch(/posición 2 de 2/));
		await user.keyboard(" ");
		await waitFor(() => expect(announced()).toMatch(/^Soltaste PUL-2/));
		expect(moves(db)).toHaveLength(0);
	});

	it("has no accessibility violations while a card is lifted, with its copy and its gap on screen", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		const card = await cardOf("Tarea 2");
		await screen.findByText("Tarea 3");
		card.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowRight}");
		await waitFor(() => expect(announced()).toMatch(/En curso/));
		expect(
			document.querySelector("[aria-hidden='true'][class*='dropGap']"),
		).not.toBeNull();
		expect(document.querySelector("[data-overlay]")).not.toBeNull();
		await expectNoA11yViolations();
		await user.keyboard("{Escape}");
	});

	it("Escape cancels: nothing is sent and the card stays", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		const card = await cardOf("Tarea 2");
		card.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowRight}");
		await settle();
		await user.keyboard("{Escape}");
		await waitFor(() =>
			expect(announced()).toBe(
				"Cancelaste el movimiento: PUL-2 sigue en Por hacer.",
			),
		);
		expect(moves(db)).toHaveLength(0);
		expect(
			within(
				document.getElementById(`column-${TODO}`) as HTMLElement,
			).getByText("Tarea 2"),
		).toBeInTheDocument();
	});

	it("gives the card a role description in the language of the page, and tells how to use it", async () => {
		await renderApp("/w/acme/p/PUL/board", { db: { tasks: three() } });
		const card = await cardOf("Tarea 1");
		expect(card).toHaveAttribute("aria-roledescription", "tarjeta arrastrable");
		expect(card).toHaveAttribute("tabindex", "0");
		const hint = document.getElementById(
			card.getAttribute("aria-describedby") ?? "none",
		);
		expect(hint?.textContent).toMatch(/Espacio/);
	});

	it("announces in English with the English interface", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		const card = await cardOf("Tarea 2");
		await act(() => activateLocale("en"));
		card.focus();
		await user.keyboard(" ");
		await waitFor(() =>
			expect(announced()).toBe(
				"You picked up PUL-2. It is in Por hacer, position 2 of 2.",
			),
		);
	});

	it("with another order only the status travels, and the same column is never a move", async () => {
		const { db, user } = await renderApp(
			"/w/acme/p/PUL/board?sort=priority.asc",
			{ db: { tasks: three() } },
		);
		const card = await cardOf("Tarea 1");
		await screen.findByText("Tarea 3");
		card.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowDown}");
		await settle();
		await user.keyboard(" ");
		await waitFor(() => expect(announced()).toMatch(/^Soltaste PUL-1/));
		expect(moves(db)).toHaveLength(0);
		(await cardOf("Tarea 1")).focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowRight}");
		await waitFor(() => expect(announced()).toBe("PUL-1 está sobre En curso."));
		await user.keyboard(" ");
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({ statusId: DOING }),
		);
		expect(moves(db)).toHaveLength(1);
	});

	it("brings the card back, with the toast, when the server says the neighbour is gone (422)", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		const card = await cardOf("Tarea 2");
		await screen.findByText("Tarea 3");
		db.failures["POST /tasks/t2/move"] = {
			status: 422,
			code: "validation",
			message: "La tarea de referencia no está en esa columna",
		};
		db.latency = 100;
		card.focus();
		await user.keyboard(" ");
		await user.keyboard("{ArrowRight}");
		await settle();
		await user.keyboard(" ");
		expect(
			await screen.findByText(
				"No se pudo mover PUL-2; la devolvimos a su sitio",
			),
		).toBeInTheDocument();
		expect(
			await within(
				document.getElementById(`column-${TODO}`) as HTMLElement,
			).findByText("Tarea 2"),
		).toBeInTheDocument();
		expect(
			within(
				document.getElementById(`column-${DOING}`) as HTMLElement,
			).queryByText("Tarea 2"),
		).toBeNull();
	});

	it("cannot lift a card whose move has not been answered", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		await screen.findByText("Tarea 3");
		db.latency = 600;
		await user.click(
			await screen.findByRole("button", { name: "Mover PUL-1" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "En curso · Al final" }),
		);
		const card = await cardOf("Tarea 1");
		expect(card).toHaveAttribute("aria-disabled", "true");
		card.focus();
		await user.keyboard(" ");
		expect(announced()).not.toMatch(/Levantaste/);
		await waitFor(() => expect(moves(db)).toHaveLength(1));
	});
});

describe("dragging with the mouse", () => {
	const press = (el: Element, x: number, y: number) =>
		fireEvent.mouseDown(el, { button: 0, clientX: x, clientY: y });
	const moveTo = (x: number, y: number) =>
		fireEvent.mouseMove(document, { clientX: x, clientY: y });

	it("a plain click still opens the task (in the side panel), and a few pixels do not start a drag", async () => {
		const { path, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		const card = await cardOf("Tarea 1");
		press(card, 20, 60);
		moveTo(23, 62);
		expect(announced()).not.toMatch(/Levantaste/);
		fireEvent.mouseUp(document, { clientX: 23, clientY: 62 });
		await user.click(within(card).getByRole("link"));
		await waitFor(() => expect(path()).toBe("/w/acme/p/PUL/board?peek=PUL-1"));
	});

	it("starts after 6 px, drops on the lower half of a card in another column, and does not follow the link", async () => {
		const { db, path } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		const card = await cardOf("Tarea 1");
		await screen.findByText("Tarea 3");
		press(card, 20, 60);
		moveTo(30, 62);
		await waitFor(() => expect(announced()).toMatch(/^Levantaste PUL-1/));
		moveTo(320, 40 + 70);
		await waitFor(() =>
			expect(announced()).toBe("PUL-1 está sobre En curso, posición 2 de 2."),
		);
		fireEvent.mouseUp(document, { clientX: 320, clientY: 110 });
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({
				statusId: DOING,
				afterTaskId: "t3",
			}),
		);
		expect(path()).toBe("/w/acme/p/PUL/board");
	});

	it("drops on the upper half of the first card to put it on top", async () => {
		const { db } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		const card = await cardOf("Tarea 1");
		await screen.findByText("Tarea 3");
		press(card, 20, 60);
		moveTo(40, 62);
		moveTo(320, 40 + 10);
		fireEvent.mouseUp(document, { clientX: 320, clientY: 50 });
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({
				statusId: DOING,
				afterTaskId: null,
			}),
		);
	});

	it("dropped on a folded column it goes there, on top, and the column opens when held over", async () => {
		const { db } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		const card = await cardOf("Tarea 1");
		await screen.findByText("Tarea 3");
		press(card, 20, 60);
		moveTo(40, 62);
		moveTo(4 * 300 + 20, 200);
		const column = document.getElementById(`column-${CANCELED}`) as HTMLElement;
		await waitFor(() =>
			expect(column).toHaveAttribute("data-drop-target", "true"),
		);
		fireEvent.mouseUp(document, { clientX: 1220, clientY: 200 });
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({
				statusId: CANCELED,
				afterTaskId: null,
			}),
		);
	});

	it("unfolds a folded column after 600 ms over it", async () => {
		await renderApp("/w/acme/p/PUL/board", { db: { tasks: three() } });
		const card = await cardOf("Tarea 1");
		await screen.findByText("Tarea 3");
		press(card, 20, 60);
		moveTo(40, 62);
		moveTo(4 * 300 + 20, 200);
		const column = document.getElementById(`column-${CANCELED}`) as HTMLElement;
		expect(column).toHaveAttribute("data-folded", "true");
		await new Promise((r) => setTimeout(r, 300));
		expect(column).toHaveAttribute("data-folded", "true");
		await waitFor(() => expect(column).not.toHaveAttribute("data-folded"), {
			timeout: 1500,
		});
		fireEvent.keyDown(document, { code: "Escape" });
	});
});

describe("the Mover menu is not part of the card's drag", () => {
	it("pressing and moving on a menu option, with the mouse or a finger, lifts nothing; choosing it still moves the card", async () => {
		const { db, user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		await screen.findByText("Tarea 3");
		await user.click(
			await screen.findByRole("button", { name: "Mover PUL-1" }),
		);
		const option = await screen.findByRole("menuitem", {
			name: "En curso · Al final",
		});
		fireEvent.mouseDown(option, { button: 0, clientX: 20, clientY: 60 });
		fireEvent.mouseMove(document, { clientX: 40, clientY: 80 });
		fireEvent.mouseUp(document, { clientX: 40, clientY: 80 });
		const point = { clientX: 20, clientY: 60, identifier: 1, target: option };
		const touch = { touches: [point], changedTouches: [point] };
		fireEvent.touchStart(option, touch);
		await new Promise((resolve) => setTimeout(resolve, 300));
		fireEvent.touchEnd(option, { touches: [], changedTouches: [point] });
		expect(announced()).not.toMatch(/Levantaste/);
		expect(document.querySelector("[data-overlay]")).toBeNull();
		await user.click(option);
		await waitFor(() =>
			expect(moves(db)[0]?.body).toEqual({ statusId: DOING, atEnd: true }),
		);
	});

	it("keeps the copy that follows the pointer out of the reading order: hidden, inert, not a second task", async () => {
		const { user } = await renderApp("/w/acme/p/PUL/board", {
			db: { tasks: three() },
		});
		const card = await cardOf("Tarea 2");
		await screen.findByText("Tarea 3");
		card.focus();
		await user.keyboard(" ");
		await waitFor(() => expect(announced()).toMatch(/Levantaste/));
		const copy = document.querySelector("[data-overlay]") as HTMLElement;
		expect(copy.closest("[aria-hidden='true']")).not.toBeNull();
		expect(copy.closest("[inert]")).not.toBeNull();
		expect(document.querySelectorAll('[data-task-id="t2"]')).toHaveLength(1);
		await user.keyboard("{Escape}");
	});
});

describe("dragging with a finger", () => {
	it("needs a 200 ms press: moving earlier is the page scrolling", async () => {
		await renderApp("/w/acme/p/PUL/board", { db: { tasks: three() } });
		const card = await cardOf("Tarea 1");
		const touch = (x: number, y: number) => ({
			touches: [{ clientX: x, clientY: y, identifier: 1, target: card }],
		});
		fireEvent.touchStart(card, touch(20, 60));
		fireEvent.touchMove(card, touch(20, 90));
		await new Promise((r) => setTimeout(r, 300));
		expect(announced()).not.toMatch(/Levantaste/);
		fireEvent.touchEnd(card);
		fireEvent.touchStart(card, touch(20, 60));
		await waitFor(() => expect(announced()).toMatch(/^Levantaste PUL-1/), {
			timeout: 1500,
		});
		fireEvent.keyDown(document, { code: "Escape" });
	});
});

describe("who can drag", () => {
	it("a guest gets cards nobody can drag", async () => {
		await renderApp("/w/acme/p/PUL/board", {
			db: { ...asGuest, tasks: three() },
		});
		const card = await cardOf("Tarea 1");
		expect(document.querySelector("[aria-roledescription]")).toBeNull();
		expect(card).not.toHaveAttribute("tabindex");
		fireEvent.mouseDown(card, { button: 0, clientX: 20, clientY: 60 });
		fireEvent.mouseMove(document, { clientX: 60, clientY: 60 });
		expect(announced()).toBe("");
	});

	it("an archived project is read-only too", async () => {
		await renderApp("/w/acme/p/PUL/board", {
			db: { projects: [makeProject({ archivedAt: 1 })], tasks: three() },
		});
		await cardOf("Tarea 1");
		expect(document.querySelector("[aria-roledescription]")).toBeNull();
	});
});
