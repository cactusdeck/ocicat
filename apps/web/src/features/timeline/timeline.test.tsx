import {
	addDays,
	daysBetween,
	type LiveEvent,
	startOfWeek,
	type TaskSummaryDTO,
} from "@cactusdeck/pulso-shared";
import {
	act,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { todayISO } from "../../api/today";
import { makeProject, makeTask, makeUser } from "../../testing/fixtures";
import type { FakeRealtime } from "../../testing/realtimeHandlers";
import { expectNoA11yViolations, renderApp } from "../../testing/render";
import { installRealtime } from "../../testing/server";
import { asGuest } from "../cycles/cycleTestKit";

const URL = "/w/acme/p/PUL/timeline";
const today = todayISO();
const day = (n: number) => addDays(today, n);
/** The first day the week zoom draws: the Monday of last week. */
const winStart = addDays(startOfWeek(today), -7);
/** Pixels per day of the week zoom. */
const WEEK_PX = 32;

type Call = { method: string; path: string; body: unknown };
const patches = (db: { calls: Call[] }, id: string) =>
	db.calls.filter((c) => c.method === "PATCH" && c.path === `/tasks/${id}`);
const relationPosts = (db: { calls: Call[] }) =>
	db.calls.filter((c) => c.method === "POST" && c.path.endsWith("/relations"));
const announced = () =>
	document.getElementById("pulso-live")?.textContent ?? "";
const bar = (id: string) =>
	document.querySelector<HTMLElement>(`[data-bar="${id}"]`);
const barOf = async (id: string) => {
	await waitFor(() => expect(bar(id)).not.toBeNull());
	return bar(id) as HTMLElement;
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const seed = (over: Record<string, unknown> = {}) => ({
	tasks: [
		makeTask({
			number: 1,
			title: "Launch",
			type: "epic",
			startDate: day(0),
			dueDate: day(20),
			rank: "r01",
		}),
		makeTask({
			number: 2,
			title: "Design",
			epicId: "t1",
			startDate: day(1),
			dueDate: day(3),
			rank: "r02",
		}),
		makeTask({
			number: 3,
			title: "Build",
			epicId: "t1",
			startDate: day(2),
			dueDate: day(6),
			rank: "r03",
		}),
		makeTask({
			number: 4,
			title: "Loose",
			startDate: day(4),
			dueDate: day(5),
			rank: "r04",
		}),
		makeTask({ number: 5, title: "To be planned", rank: "r05" }),
		makeTask({
			number: 6,
			title: "Far away",
			startDate: day(70),
			dueDate: day(200),
			rank: "r06",
		}),
	] satisfies TaskSummaryDTO[],
	...over,
});

/** Every box measures as a big canvas at the origin: lanes start at x = 0. */
function stubLayout() {
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
		x: 0,
		y: 0,
		left: 0,
		top: 0,
		right: 10_000,
		bottom: 10_000,
		width: 10_000,
		height: 10_000,
		toJSON: () => ({}),
	});
}

const drag = async (
	el: Element,
	from: number,
	to: number,
	at: Element | null = null,
) => {
	fireEvent.pointerDown(el, {
		button: 0,
		pointerId: 1,
		clientX: from,
		clientY: 5,
	});
	fireEvent.pointerMove(window, {
		pointerId: 1,
		clientX: from + 3,
		clientY: 5,
	});
	fireEvent.pointerMove(window, { pointerId: 1, clientX: to, clientY: 5 });
	if (at) document.elementFromPoint = () => at;
	fireEvent.pointerUp(window, { pointerId: 1, clientX: to, clientY: 5 });
};

beforeEach(() => {
	localStorage.clear();
	stubLayout();
});
afterEach(() => {
	vi.restoreAllMocks();
	// biome-ignore lint/suspicious/noExplicitAny: jsdom has no elementFromPoint; tests add one
	delete (document as any).elementFromPoint;
});

describe("the Cronograma tab", () => {
	it("is a tab of the project and keeps the filters of the address", async () => {
		await renderApp("/w/acme/p/PUL/board?f=priority:high");
		expect(
			await screen.findByRole("link", { name: "Cronograma" }),
		).toHaveAttribute("href", "/w/acme/p/PUL/timeline?f=priority%3Ahigh");
	});
});

describe("rows and the tray", () => {
	it("groups the dated tasks by epic (the epic's own bar heads its group) and keeps undated ones in the tray", async () => {
		await renderApp(URL, { db: seed() });
		await barOf("t2");
		const grid = screen.getByRole("region", { name: "Cronograma" });
		const labels = [...grid.querySelectorAll("[data-row]")].map((r) =>
			r.getAttribute("data-row"),
		);
		expect(labels).toEqual(["t1", "t2", "t3", "none", "t4", "t6"]);
		expect(bar("t1")).not.toBeNull();
		expect(within(grid).getByText("Sin épica")).toBeInTheDocument();
		const tray = screen.getByRole("region", { name: /Sin fechas/ });
		expect(within(tray).getByText(/To be planned/)).toBeInTheDocument();
		expect(within(tray).queryByText(/Design/)).toBeNull();
	});

	it("asks for the tasks in the project's order, as many per request as allowed", async () => {
		const { db } = await renderApp(URL, { db: seed() });
		await barOf("t2");
		const body = db.calls.find(
			(c) =>
				c.path.endsWith("/tasks/search") &&
				(c.body as { limit?: number }).limit === 200,
		)?.body as Record<string, unknown>;
		expect(body.sort).toEqual({ field: "rank", dir: "asc" });
		expect(body.projectId).toBe("p1");
	});

	it("follows the filter of the address", async () => {
		const { db } = await renderApp(`${URL}?f=priority:high`, {
			db: seed(),
		});
		await screen.findByRole("region", { name: "Cronograma" });
		await waitFor(() =>
			expect(
				db.calls.some(
					(c) =>
						c.path.endsWith("/tasks/search") &&
						JSON.stringify((c.body as { filter: unknown }).filter).includes(
							"high",
						),
				),
			).toBe(true),
		);
	});
});

describe("zoom", () => {
	it("draws twelve weeks, twelve months or eight quarters", async () => {
		const { user } = await renderApp(URL, { db: seed() });
		await barOf("t2");
		const scale = () =>
			screen.getByRole("list", { name: /Semanas|Meses|Trimestres/ });
		expect(within(scale()).getAllByRole("listitem")).toHaveLength(12);
		await user.click(screen.getByRole("button", { name: "Mes" }));
		expect(scale()).toHaveAccessibleName("Meses");
		expect(within(scale()).getAllByRole("listitem")).toHaveLength(12);
		await user.click(screen.getByRole("button", { name: "Trimestre" }));
		expect(scale()).toHaveAccessibleName("Trimestres");
		expect(within(scale()).getAllByRole("listitem")).toHaveLength(8);
	});

	it("a bar that goes past the window is cut there and marked with an arrow", async () => {
		await renderApp(URL, { db: seed() });
		const far = await barOf("t6");
		expect(far).toHaveAttribute("data-clipped-end", "true");
		expect(far.querySelector("[data-arrow='after']")).not.toBeNull();
	});
});

describe("changing dates with the keyboard", () => {
	it("arrows move the whole bar a day; Shift moves the end, Alt the start; each change is said, then saved once", async () => {
		const { db, user } = await renderApp(URL, { db: seed() });
		const b = await barOf("t2");
		b.focus();
		await user.keyboard("{ArrowRight}");
		await waitFor(() => expect(announced()).toMatch(/PUL-2/));
		await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
		await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
		await waitFor(() => expect(patches(db, "t2")).toHaveLength(1));
		expect(patches(db, "t2")[0]?.body).toEqual({
			startDate: day(1),
			dueDate: day(5),
		});
		await waitFor(() =>
			expect(db.tasks.find((t) => t.id === "t2")?.dueDate).toBe(day(5)),
		);
	});

	it("never puts the start after the end", async () => {
		const { db, user } = await renderApp(URL, {
			db: seed({
				tasks: [
					makeTask({
						number: 2,
						title: "One day",
						startDate: day(2),
						dueDate: day(2),
					}),
				],
			}),
		});
		const b = await barOf("t2");
		b.focus();
		await user.keyboard("{Shift>}{ArrowLeft}{/Shift}");
		await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
		await wait(900);
		expect(patches(db, "t2")).toHaveLength(0);
		expect(announced()).toMatch(/PUL-2/);
	});

	it("a guest sees the bars but cannot move them", async () => {
		const { db, user } = await renderApp(URL, {
			db: seed({ ...asGuest }),
		});
		const b = await barOf("t2");
		b.focus();
		await user.keyboard("{ArrowRight}");
		await wait(900);
		expect(patches(db, "t2")).toHaveLength(0);
		expect(b.querySelector("[data-edge]")).toBeNull();
	});
});

describe("dragging bars", () => {
	it("dragging the bar moves both dates", async () => {
		const { db } = await renderApp(URL, { db: seed() });
		const b = await barOf("t3");
		await drag(b, 100, 100 + 2 * WEEK_PX);
		await waitFor(() =>
			expect(patches(db, "t3")[0]?.body).toEqual({
				startDate: day(4),
				dueDate: day(8),
			}),
		);
		expect(bar("t3")?.style.left).toBe(
			`${daysBetween(winStart, day(4)) * WEEK_PX}px`,
		);
	});

	it("a short bar at the month or quarter zoom keeps a middle to move it by", async () => {
		const { user } = await renderApp(URL, {
			db: seed({
				tasks: [
					makeTask({
						number: 2,
						title: "One day",
						startDate: day(2),
						dueDate: day(2),
					}),
				],
			}),
		});
		await barOf("t2");
		for (const zoom of ["Mes", "Trimestre"]) {
			await user.click(screen.getByRole("button", { name: zoom }));
			const b = await barOf("t2");
			const width = Number.parseFloat(b.style.width);
			const ends = [...b.querySelectorAll<HTMLElement>("[data-edge]")].map(
				(e) => Number.parseFloat(e.style.width),
			);
			expect(ends).toHaveLength(2);
			for (const end of ends) expect(end).toBeGreaterThanOrEqual(4);
			expect(width - (ends[0] ?? 0) - (ends[1] ?? 0)).toBeGreaterThanOrEqual(
				12,
			);
		}
	});

	it("the click the browser sends after a drop does not open the task; the next one does, even if the drop ended elsewhere", async () => {
		const { db, path } = await renderApp(URL, { db: seed() });
		const b = await barOf("t3");
		await drag(b, 100, 100 + WEEK_PX);
		// A drop on the bar itself is followed at once by a click on it.
		fireEvent.click(b);
		await waitFor(() => expect(patches(db, "t3")).toHaveLength(1));
		expect(path()).not.toMatch(/peek=PUL-3/);
		// This drop ended somewhere else: no click followed it.
		await drag(await barOf("t3"), 100, 100 + WEEK_PX);
		await waitFor(() => expect(patches(db, "t3")).toHaveLength(2));
		fireEvent.click(await barOf("t3"));
		await waitFor(() => expect(path()).toMatch(/peek=PUL-3/));
	});

	it("dragging an edge changes that date only, and never past the other end", async () => {
		const { db } = await renderApp(URL, { db: seed() });
		const b = await barOf("t3");
		const end = b.querySelector("[data-edge='end']") as HTMLElement;
		await drag(end, 300, 300 + WEEK_PX);
		await waitFor(() =>
			expect(patches(db, "t3")[0]?.body).toEqual({
				startDate: day(2),
				dueDate: day(7),
			}),
		);
		const start = (await barOf("t3")).querySelector(
			"[data-edge='start']",
		) as HTMLElement;
		await drag(start, 300, 300 + 20 * WEEK_PX);
		await waitFor(() =>
			expect(patches(db, "t3")[1]?.body).toEqual({
				startDate: day(7),
				dueDate: day(7),
			}),
		);
	});

	it("a change by someone else while dragging does not move the bar; the drop wins and nothing jumps", async () => {
		const rt: FakeRealtime = installRealtime();
		const { db } = await renderApp(URL, { db: seed() });
		const b = await barOf("t3");
		await waitFor(() => expect(rt.open).toBeGreaterThan(0));
		const left = b.style.left;
		fireEvent.pointerDown(b, { button: 0, pointerId: 1, clientX: 100 });
		fireEvent.pointerMove(window, { pointerId: 1, clientX: 100 + WEEK_PX });
		const dragged = bar("t3")?.style.left;
		expect(dragged).not.toBe(left);
		// Beto moves the same task far away meanwhile.
		const t3 = db.tasks.find((t) => t.id === "t3") as TaskSummaryDTO;
		t3.startDate = day(30);
		t3.dueDate = day(31);
		await act(async () => {
			rt.event({
				type: "task",
				op: "updated",
				workspaceId: "w1",
				projectId: "p1",
				taskId: "t3",
				ref: "PUL-3",
				actorId: "u2",
				at: Date.now(),
			} satisfies LiveEvent);
			await wait(300);
		});
		expect(bar("t3")?.style.left).toBe(dragged);
		fireEvent.pointerUp(window, { pointerId: 1, clientX: 100 + WEEK_PX });
		await waitFor(() =>
			expect(patches(db, "t3")[0]?.body).toEqual({
				startDate: day(3),
				dueDate: day(7),
			}),
		);
		// From the drop on, the bar never shows Beto's dates.
		const seen: string[] = [];
		const observer = new MutationObserver(() =>
			seen.push(bar("t3")?.style.left ?? ""),
		);
		observer.observe(document.body, {
			subtree: true,
			attributes: true,
			attributeFilter: ["style"],
		});
		await wait(500);
		observer.disconnect();
		expect(new Set([dragged, ...seen.filter(Boolean)])).toEqual(
			new Set([dragged]),
		);
		expect(db.tasks.find((t) => t.id === "t3")?.startDate).toBe(day(3));
	});
});

describe("the tray", () => {
	it("Enter on a task, arrows to a day, Enter: starts that day and ends two days later", async () => {
		const { db, user } = await renderApp(URL, { db: seed() });
		await barOf("t2");
		const tray = screen.getByRole("region", { name: /Sin fechas/ });
		within(tray).getByRole("button", { name: /PUL-5/ }).focus();
		await user.keyboard("{Enter}");
		const cursor = await screen.findByRole("slider", { name: /PUL-5/ });
		expect(cursor).toHaveFocus();
		await user.keyboard("{ArrowRight}{ArrowRight}{Enter}");
		await waitFor(() =>
			expect(patches(db, "t5")[0]?.body).toEqual({
				startDate: day(2),
				dueDate: day(4),
			}),
		);
		await waitFor(() => expect(bar("t5")).not.toBeNull());
		expect(bar("t5")).toHaveFocus();
		expect(document.querySelector('[data-tray-task="t5"]')).toBeNull();
	});

	it("in a long project the focus follows the placed task to its row, drawn first if out of view", async () => {
		const dated: TaskSummaryDTO[] = Array.from({ length: 1000 }, (_, i) =>
			makeTask({
				number: i + 1,
				title: `Task ${i + 1}`,
				startDate: day(i % 60),
				dueDate: day((i % 60) + 3),
				rank: `r${String(i).padStart(5, "0")}`,
			}),
		);
		const last = makeTask({
			number: 1001,
			title: "At the end",
			rank: "r99999",
		});
		const { user } = await renderApp(URL, {
			db: seed({ tasks: [...dated, last] }),
		});
		await barOf("t1");
		const tray = screen.getByRole("region", { name: /Sin fechas/ });
		within(tray)
			.getByRole("button", { name: /PUL-1001/ })
			.focus();
		await user.keyboard("{Enter}");
		await screen.findByRole("slider", { name: /PUL-1001/ });
		await user.keyboard("{Enter}");
		// Its row is the last of a thousand: far below the rows drawn at the top.
		await waitFor(() => expect(bar(last.id)).toHaveFocus());
		expect(bar("t1")).toBeNull();
	});

	it("Escape puts the task back and the focus on it", async () => {
		const { db, user } = await renderApp(URL, { db: seed() });
		await barOf("t2");
		const item = within(
			screen.getByRole("region", { name: /Sin fechas/ }),
		).getByRole("button", { name: /PUL-5/ });
		item.focus();
		await user.keyboard("{Enter}");
		await screen.findByRole("slider", { name: /PUL-5/ });
		await user.keyboard("{Escape}");
		expect(screen.queryByRole("slider")).toBeNull();
		expect(item).toHaveFocus();
		expect(patches(db, "t5")).toHaveLength(0);
	});

	it("after dragging one task onto the lanes, another one is still picked with a click", async () => {
		await renderApp(URL, {
			db: seed({
				tasks: [
					...seed().tasks,
					makeTask({ number: 7, title: "Also with no date", rank: "r07" }),
				],
			}),
		});
		await barOf("t2");
		const tray = screen.getByRole("region", { name: /Sin fechas/ });
		const first = within(tray).getByRole("button", { name: /PUL-5/ });
		const lanes = document.querySelector("[data-lanes]") as HTMLElement;
		await drag(first, 5, 10 * WEEK_PX + 3, lanes);
		await waitFor(() => expect(bar("t5")).not.toBeNull());
		fireEvent.click(within(tray).getByRole("button", { name: /PUL-7/ }));
		expect(
			await screen.findByRole("slider", { name: /PUL-7/ }),
		).toBeInTheDocument();
	});

	it("dragging a task onto the lanes starts it on the day under the pointer", async () => {
		const { db } = await renderApp(URL, { db: seed() });
		await barOf("t2");
		const item = within(
			screen.getByRole("region", { name: /Sin fechas/ }),
		).getByRole("button", { name: /PUL-5/ });
		const lanes = document.querySelector("[data-lanes]") as HTMLElement;
		// Ten days after the window's first day.
		await drag(item, 5, 10 * WEEK_PX + 3, lanes);
		await waitFor(() =>
			expect(patches(db, "t5")[0]?.body).toEqual({
				startDate: addDays(winStart, 10),
				dueDate: addDays(winStart, 12),
			}),
		);
	});
});

const DEPS = [
	// PUL-2 ends day 3 and PUL-3 starts day 2: broken.
	{ id: "rel1", fromTaskId: "t2", toTaskId: "t3", type: "blocks" as const },
	// PUL-2 ends day 3, PUL-4 starts day 4: kept.
	{ id: "rel2", fromTaskId: "t2", toTaskId: "t4", type: "blocks" as const },
	// Not a dependency.
	{ id: "rel3", fromTaskId: "t3", toTaskId: "t4", type: "relates" as const },
];

describe("dependencies", () => {
	it("draws an arrow per blocks relation, the broken ones in danger, and says each one", async () => {
		await renderApp(URL, { db: seed({ relations: DEPS }) });
		await barOf("t2");
		await waitFor(() =>
			expect(document.querySelectorAll("[data-dependency]")).toHaveLength(2),
		);
		expect(document.querySelector("[data-dependency='rel1']")).toHaveAttribute(
			"data-broken",
			"true",
		);
		expect(document.querySelector("[data-dependency='rel2']")).toHaveAttribute(
			"data-broken",
			"false",
		);
		const list = screen.getByRole("list", { name: "Dependencias" });
		expect(
			within(list).getByText("PUL-2 bloquea a PUL-3; incumplida"),
		).toBeInTheDocument();
		expect(within(list).getByText("PUL-2 bloquea a PUL-4")).toBeInTheDocument();
	});

	it("a dependency with a task of another project is an icon with a name, never an arrow", async () => {
		await renderApp(URL, {
			db: seed({
				tasks: [
					...seed().tasks,
					makeTask({
						id: "o1",
						number: 1,
						ref: "OPS-1",
						projectId: "p2",
						statusId: "p2-s1",
						startDate: day(1),
						dueDate: day(2),
					}),
				],
				relations: [
					{ id: "x1", fromTaskId: "o1", toTaskId: "t4", type: "blocks" },
				],
			}),
		});
		await barOf("t4");
		expect(
			await screen.findByRole("img", {
				name: "PUL-4: bloqueada por 1 tarea de otro proyecto",
			}),
		).toBeInTheDocument();
		expect(document.querySelectorAll("[data-dependency]")).toHaveLength(0);
	});

	it("a task in a project the person cannot read is neither drawn nor counted", async () => {
		await renderApp(URL, {
			db: seed({
				session: "u2",
				projects: [
					makeProject(),
					makeProject({
						id: "p2",
						key: "SEC",
						name: "Secreto",
						visibility: "restricted",
					}),
				],
				tasks: [
					...seed().tasks,
					makeTask({
						id: "s1",
						number: 1,
						ref: "SEC-1",
						projectId: "p2",
						statusId: "p2-s1",
					}),
				],
				relations: [
					{ id: "x1", fromTaskId: "s1", toTaskId: "t4", type: "blocks" },
				],
			}),
		});
		await barOf("t4");
		await wait(200);
		expect(screen.queryByRole("img", { name: /otro proyecto/ })).toBeNull();
	});

	it("a task event of the project asks for the dependencies again (a relation added elsewhere)", async () => {
		const rt: FakeRealtime = installRealtime();
		const { db } = await renderApp(URL, { db: seed() });
		await barOf("t4");
		await waitFor(() => expect(rt.open).toBeGreaterThan(0));
		expect(document.querySelectorAll("[data-dependency]")).toHaveLength(0);
		db.relations.push({
			id: "rel9",
			fromTaskId: "t2",
			toTaskId: "t4",
			type: "blocks",
		});
		await act(async () => {
			rt.event({
				type: "task",
				op: "updated",
				workspaceId: "w1",
				projectId: "p1",
				taskId: "t2",
				ref: "PUL-2",
				actorId: "u2",
				at: Date.now(),
			} satisfies LiveEvent);
		});
		await waitFor(() =>
			expect(document.querySelectorAll("[data-dependency]")).toHaveLength(1),
		);
	});

	it("is added from the bar's menu with a task picker", async () => {
		const { db, user } = await renderApp(URL, { db: seed() });
		await barOf("t4");
		await user.click(screen.getByRole("button", { name: "Acciones de PUL-2" }));
		await user.click(
			await screen.findByRole("menuitem", { name: "Añadir dependencia…" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.type(within(dialog).getByRole("textbox"), "PUL-4{Enter}");
		await waitFor(() =>
			expect(relationPosts(db)[0]).toMatchObject({
				path: "/tasks/t2/relations",
				body: { type: "blocks", taskId: "t4" },
			}),
		);
		await waitFor(() =>
			expect(document.querySelectorAll("[data-dependency]")).toHaveLength(1),
		);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("is added by dragging the bar's handle onto another bar", async () => {
		const { db } = await renderApp(URL, { db: seed() });
		const target = await barOf("t4");
		const handle = (await barOf("t2")).parentElement?.querySelector(
			"[data-connect]",
		) as HTMLElement;
		await drag(handle, 200, 400, target);
		await waitFor(() =>
			expect(relationPosts(db)[0]).toMatchObject({
				path: "/tasks/t2/relations",
				body: { type: "blocks", taskId: "t4" },
			}),
		);
		expect(patches(db, "t2")).toHaveLength(0);
	});

	it("a cycle is refused with the server's path; hidden tasks are named as such", async () => {
		const { user } = await renderApp(URL, {
			db: seed({
				session: "u2",
				projects: [
					makeProject(),
					makeProject({
						id: "p2",
						key: "SEC",
						name: "Secreto",
						visibility: "restricted",
					}),
				],
				tasks: [
					...seed().tasks,
					makeTask({
						id: "s1",
						number: 1,
						ref: "SEC-1",
						projectId: "p2",
						statusId: "p2-s1",
					}),
				],
				// PUL-4 blocks SEC-1, which blocks PUL-2: PUL-2 blocking PUL-4 closes the loop.
				relations: [
					{ id: "x1", fromTaskId: "t4", toTaskId: "s1", type: "blocks" },
					{ id: "x2", fromTaskId: "s1", toTaskId: "t2", type: "blocks" },
				],
			}),
		});
		await barOf("t4");
		await user.click(screen.getByRole("button", { name: "Acciones de PUL-2" }));
		await user.click(
			await screen.findByRole("menuitem", { name: "Añadir dependencia…" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.type(within(dialog).getByRole("textbox"), "PUL-4{Enter}");
		expect(
			await within(dialog).findByText(
				/PUL-2 → PUL-4 → \(tareas ocultas\) → PUL-2/,
			),
		).toBeInTheDocument();
	});
});

describe("a long project", () => {
	it("opens 1,000 tasks and 500 dependencies fast and paints only the rows in view", async () => {
		const tasks: TaskSummaryDTO[] = Array.from({ length: 1000 }, (_, i) =>
			makeTask({
				number: i + 1,
				title: `Task ${i + 1}`,
				startDate: day(i % 60),
				dueDate: day((i % 60) + 3),
				rank: `r${String(i).padStart(5, "0")}`,
			}),
		);
		const relations = Array.from({ length: 500 }, (_, i) => ({
			id: `rel${i}`,
			fromTaskId: `t${i + 1}`,
			toTaskId: `t${i + 2}`,
			type: "blocks" as const,
		}));
		await renderApp(URL, { db: seed({ tasks, relations }) });
		await barOf("t1");
		// The time to open is measured in a real browser (see the task's report); here, what is painted.
		const rows = document.querySelectorAll("[data-row]").length;
		expect(rows).toBeLessThan(80);
		expect(bar("t900")).toBeNull();
		const box = screen.getByRole("region", { name: "Cronograma" });
		box.scrollTop = 36 * 880;
		fireEvent.scroll(box);
		await waitFor(() => expect(bar("t900")).not.toBeNull());
		expect(bar("t1")).toBeNull();
	});
});

describe("density", () => {
	const rowTops = () =>
		[...document.querySelectorAll<HTMLElement>("[data-row]")]
			.slice(0, 4)
			.map((r) => r.style.top);
	const rowPx = () =>
		document
			.querySelector<HTMLElement>("[data-zoom]")
			?.style.getPropertyValue("--row-px");

	it("comfortable rows are 36 px", async () => {
		await renderApp(URL, { db: seed() });
		await barOf("t2");
		expect(rowPx()).toBe("36px");
		expect(rowTops()).toEqual(["0px", "36px", "72px", "108px"]);
	});

	it("compact rows are 32 px, like the list, and the row window counts with them", async () => {
		const tasks: TaskSummaryDTO[] = Array.from({ length: 1000 }, (_, i) =>
			makeTask({
				number: i + 1,
				title: `Task ${i + 1}`,
				startDate: day(i % 60),
				dueDate: day((i % 60) + 3),
				rank: `r${String(i).padStart(5, "0")}`,
			}),
		);
		await renderApp(URL, {
			db: seed({
				tasks,
				users: [makeUser({ density: "compact" }), makeUser({ id: "u2" })],
			}),
		});
		await barOf("t1");
		await waitFor(() => expect(rowPx()).toBe("32px"));
		expect(rowTops()).toEqual(["0px", "32px", "64px", "96px"]);
		const body = document.querySelector<HTMLElement>(`[data-row="t1"]`)
			?.parentElement as HTMLElement;
		expect(body.style.height).toBe(`${1000 * 32}px`);
		// Scrolled to row 880 at 32 px a row: row 900 is drawn (at 36 px it would be ~782).
		const box = screen.getByRole("region", { name: "Cronograma" });
		box.scrollTop = 32 * 880;
		fireEvent.scroll(box);
		await waitFor(() => expect(bar("t900")).not.toBeNull());
		expect(
			document.querySelector<HTMLElement>(`[data-row="t900"]`)?.style.top,
		).toBe(`${899 * 32}px`);
	});
});

describe("accessibility and English", () => {
	it("has no axe violations", async () => {
		await renderApp(URL, { db: seed({ relations: DEPS }) });
		await barOf("t2");
		await expectNoA11yViolations();
	});

	it("names hidden tasks of a cycle in English", async () => {
		const { user } = await renderApp(URL, {
			locale: "en",
			db: seed({
				users: [makeUser({ locale: "en" }), makeUser({ id: "u2" })],
				failures: {
					"POST /tasks/t2/relations": {
						status: 409,
						code: "conflict",
						message: "Eso crearía un ciclo de bloqueos",
						details: {
							field: "taskId",
							path: ["PUL-2", "PUL-4", null, "PUL-2"],
						},
					},
				},
			}),
		});
		await barOf("t4");
		await user.click(screen.getByRole("button", { name: "Actions for PUL-2" }));
		await user.click(
			await screen.findByRole("menuitem", { name: "Add dependency…" }),
		);
		const dialog = await screen.findByRole("dialog");
		await user.type(within(dialog).getByRole("textbox"), "PUL-4{Enter}");
		expect(
			await within(dialog).findByText(
				/PUL-2 → PUL-4 → \(hidden tasks\) → PUL-2/,
			),
		).toBeInTheDocument();
	});
});
