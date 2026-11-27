import type { Page } from "@playwright/test";
import { DEFAULT_STATUSES } from "../packages/shared/src/schemas/status";
import {
	ADMIN,
	day,
	ensurePerson,
	expect,
	openApi,
	openSession,
	seedMany,
	signInAsAdmin,
	test,
} from "./support";

// The budget of a project with a thousand tasks (plan 03, task 14). Run with `pnpm check:perf`.
//   - the board is visible in under 1 s (median of 5 runs)
//   - a move shows in its destination in under 100 ms
//   - no request returns more than 50 tasks, and fewer than 400 cards are in the page
//   - no long task over 200 ms while 5 pages of a column load, and nothing jumps while scrolling
//   - with swimlanes by person (plan 03 of E2, task 6) the board is visible in under 1 s too, and a
//     card moved to another lane shows there in under 100 ms, with fewer than 400 cards in the page
//   - the timeline (plan 03 of E2, task 10) of the same thousand tasks, every one with dates, and 500
//     dependencies between them: visible with its arrows in under 1 s (median of 5), only the rows
//     near the view are in the page, no long task over 200 ms and nothing jumps while scrolling,
//     and a day moved with the keyboard shows in under 100 ms
//   - the calendar (plan 04 of E3, task 3) of another thousand tasks, all due in one month: visible
//     in under 1 s (median of 5), a card dragged to another day drawn there in under 100 ms, no long
//     task over 200 ms (the last test of this file)
const BOARD_VISIBLE_MS = 1000;
const MOVE_VISIBLE_MS = 100;
const MAX_PAGE = 50;
const MAX_CARDS = 400;
const MAX_LONG_TASK_MS = 200;
const MAX_LAYOUT_SHIFT = 0.01;
const RUNS = 5;
// To do 300, in progress 250, in review 200, done 150, canceled 100. The first five of the
// to-do column are epics, so the project still holds exactly a thousand tasks.
const SPREAD = [300, 250, 200, 150, 100];
const EPICS = 5;
const TYPES = ["task", "story", "bug"] as const;
const DEPENDENCIES = 500;
/** Rows a timeline may hold in the page while it shows a thousand (the ones near the view). */
const MAX_TIMELINE_ROWS = 120;
// Six people share the tasks (one in seven has nobody): seven lanes by person. They sort after
// the admin ("Ada Admin"), so the lanes read Ada, Perf A, Perf B, … and "Sin asignar" last.
const PEOPLE = ["A", "B", "C", "D", "E"].map((letter) => ({
	name: `Perf ${letter}`,
	email: `perf-${letter.toLowerCase()}@example.com`,
}));

let slug = "";
let statusIds: string[] = [];
/** The id of "Perf A", the second lane by name. */
let perfA = "";
// A project of its own each time this file loads: a worker that restarts after a failure seeds
// another one instead of failing on the key the first run took (which would hide the real error).
const RUN = Array.from({ length: 4 }, () =>
	String.fromCharCode(65 + Math.floor(Math.random() * 26)),
).join("");
const PROJECT = { name: `Rendimiento ${RUN}`, key: `PRF${RUN}` };

test.beforeAll(async ({ playwright }, testInfo) => {
	test.setTimeout(150_000);
	const api = await openApi(playwright, String(testInfo.project.use.baseURL));
	try {
		const workspace = await signInAsAdmin(api, "es");
		slug = workspace.slug;
		const project = await api.post<{ id: string; statuses: { id: string }[] }>(
			`/workspaces/${slug}/projects`,
			PROJECT,
		);
		statusIds = project.statuses.map((s) => s.id);
		const me = await api.get<{ user: { id: string } }>("/auth/me");
		const people = [me.user.id];
		for (const person of PEOPLE)
			people.push(
				await ensurePerson(api, playwright, slug, person, "member", "es"),
			);
		perfA = people[1] ?? "";
		// Five custom fields with a value on every task: two selects, a person, a text, a number.
		const select = (name: string) =>
			api.post<{ id: string; options: { id: string }[] }>(
				`/projects/${project.id}/fields`,
				{
					name,
					kind: "select",
					options: ["A", "B", "C", "D"].map((o) => ({ name: `${name} ${o}` })),
				},
			);
		const [stage, area] = [await select("Etapa"), await select("Área")];
		const owner = await api.post<{ id: string }>(
			`/projects/${project.id}/fields`,
			{ name: "Responsable", kind: "person" },
		);
		const customer = await api.post<{ id: string }>(
			`/projects/${project.id}/fields`,
			{ name: "Cliente", kind: "text" },
		);
		const hours = await api.post<{ id: string }>(
			`/projects/${project.id}/fields`,
			{ name: "Horas", kind: "number" },
		);
		const epicIds: string[] = [];
		for (let e = 0; e < EPICS; e++) {
			const epic = await api.post<{ id: string }>("/tasks", {
				projectId: project.id,
				title: `Épica ${e + 1}`,
				statusId: statusIds[0],
				type: "epic",
				startDate: day(-7),
				dueDate: day(70),
			});
			epicIds.push(epic.id);
		}
		// Every task has dates: a start in the twelve weeks the timeline opens on, one to four days long.
		const extra = (n: number) => ({
			startDate: day(-7 + (n % 63)),
			dueDate: day(-7 + (n % 63) + 1 + (n % 4)),
			type: TYPES[n % TYPES.length],
			epicId: epicIds[n % EPICS],
			assigneeIds: n % 7 === 6 ? [] : [people[n % 7]],
			fields: {
				[stage.id]: stage.options[n % 4]?.id,
				[area.id]: area.options[(n + 1) % 4]?.id,
				[owner.id]: me.user.id,
				[customer.id]: `Cliente ${n % 50}`,
				[hours.id]: (n % 40) + 1,
			},
		});
		const started = Date.now();
		const taskIds: string[] = [];
		for (const [index, statusId] of project.statuses
			.map((s) => s.id)
			.entries()) {
			taskIds.push(
				...(await seedMany(
					api,
					project.id,
					statusId,
					(SPREAD[index] ?? 0) - (index === 0 ? EPICS : 0),
					`Tarea ${index + 1}.`,
					20,
					extra,
				)),
			);
		}
		console.log(`seeded 1000 tasks in ${Date.now() - started} ms`);
		// 500 dependencies: task i blocks task i + 5 (mostly of the same epic, so many arrows sit
		// between rows that are drawn together). Every one points forward: no cycle.
		const linked = Date.now();
		for (let from = 0; from < DEPENDENCIES; from += 20) {
			await Promise.all(
				Array.from({ length: Math.min(20, DEPENDENCIES - from) }, (_, i) =>
					api.post(`/tasks/${taskIds[from + i]}/relations`, {
						type: "blocks",
						taskId: taskIds[from + i + 5],
					}),
				),
			);
		}
		console.log(
			`added ${DEPENDENCIES} dependencies in ${Date.now() - linked} ms`,
		);
	} finally {
		await api.dispose();
	}
});

function median(values: number[]) {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** Sizes of every page of tasks the server sent while the page runs. */
function watchPages(page: Page) {
	const sizes: number[] = [];
	page.on("response", async (response) => {
		if (!/\/tasks\/search$/.test(response.url())) return;
		const body = (await response.json().catch(() => null)) as {
			items?: unknown[];
		} | null;
		if (body?.items) sizes.push(body.items.length);
	});
	return sizes;
}

const cards = (page: Page) =>
	page.locator("li[data-task-id]:not([data-overlay])");

test("a project with a thousand tasks: board in under a second, moves under 100 ms, pages of 50, no long tasks", async ({
	browser,
	playwright,
}, testInfo) => {
	const statuses = DEFAULT_STATUSES.es.map((s) => s.name);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	const results: Record<string, number | string> = {};
	try {
		const sizes = watchPages(page);

		// 1. From the click on the project to a visible card in every open column.
		const times: number[] = [];
		for (let run = 0; run < RUNS; run++) {
			await page.goto(`/w/${slug}`);
			const link = page.getByRole("main").getByRole("link", {
				// The link also reads the key; the name is unique to this run.
				name: PROJECT.name,
			});
			await expect(link.first()).toBeVisible();
			await page.evaluate(() => {
				const w = window as unknown as { __board?: number };
				w.__board = undefined;
				let start = 0;
				document.addEventListener("click", () => (start = performance.now()), {
					capture: true,
					once: true,
				});
				const ready = () => {
					const columns = [
						...document.querySelectorAll<HTMLElement>("section[id^=column-]"),
					].filter((c) => !c.hasAttribute("data-folded"));
					return (
						columns.length === 4 &&
						columns.every((c) => {
							const card = c.querySelector<HTMLElement>(
								"li[data-task-id]:not([data-overlay])",
							);
							const box = card?.getBoundingClientRect();
							return box !== undefined && box.width > 0 && box.height > 0;
						})
					);
				};
				new MutationObserver((_, observer) => {
					if (start > 0 && ready()) {
						w.__board = performance.now() - start;
						observer.disconnect();
					}
				}).observe(document.body, { childList: true, subtree: true });
			});
			await link.first().click();
			await page.waitForFunction(
				() => (window as unknown as { __board?: number }).__board !== undefined,
			);
			times.push(
				await page.evaluate(
					() => (window as unknown as { __board: number }).__board,
				),
			);
		}
		const boardMs = median(times);
		results["board visible, median of 5 (ms)"] = Math.round(boardMs);
		results["board visible, all runs (ms)"] = times
			.map((t) => Math.round(t))
			.join(", ");

		// 2. Pages of 50 at most, and few cards in the page.
		await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
		expect(sizes.length).toBeGreaterThan(0);
		results["largest page of tasks"] = Math.max(...sizes);
		const cardCount = await cards(page).count();
		results["cards in the page after loading"] = cardCount;
		expect(Math.max(...sizes)).toBeLessThanOrEqual(MAX_PAGE);
		expect(cardCount).toBeLessThan(MAX_CARDS);

		// 3. A move shows in its destination in under 100 ms.
		const first = page
			.locator("section[id^=column-]")
			.first()
			.locator("li[data-task-id]")
			.first();
		const taskId = (await first.getAttribute("data-task-id")) ?? "";
		const target = statuses[1] ?? "";
		const targetStatusId = statusIds[1] ?? "";
		const moves: number[] = [];
		const trigger = first.locator("[data-move-trigger]");
		await trigger.click();
		await page.evaluate(
			({ id }) => {
				const w = window as unknown as { __move?: number };
				w.__move = undefined;
				let start = 0;
				document.addEventListener("click", () => (start = performance.now()), {
					capture: true,
					once: true,
				});
				const destination = document.querySelectorAll(
					"section[id^=column-]",
				)[1];
				const seen = () =>
					destination?.querySelector(`li[data-task-id="${id}"]`) != null;
				new MutationObserver((_, observer) => {
					if (start > 0 && seen()) {
						w.__move = performance.now() - start;
						observer.disconnect();
					}
				}).observe(document.body, { childList: true, subtree: true });
			},
			{ id: taskId },
		);
		await page
			.getByRole("menuitem", { name: `${target} · Al principio`, exact: true })
			.click();
		await page.waitForFunction(
			() => (window as unknown as { __move?: number }).__move !== undefined,
		);
		moves.push(
			await page.evaluate(
				() => (window as unknown as { __move: number }).__move,
			),
		);
		const moveMs = moves[0] ?? 0;
		results["move visible (ms)"] = Math.round(moveMs);
		// And it really happened on the server.
		await expect
			.poll(async () => {
				const reload = await page.request.get(`/api/v1/tasks/${taskId}`);
				return ((await reload.json()) as { statusId: string }).statusId;
			})
			.toBe(targetStatusId);

		// 4. Scroll the first column until five pages are in: no long task, nothing jumps.
		await page.evaluate(() => {
			const w = window as unknown as {
				__long: number[];
				__shift: number;
			};
			w.__long = [];
			w.__shift = 0;
			new PerformanceObserver((list) => {
				for (const entry of list.getEntries()) w.__long.push(entry.duration);
			}).observe({ type: "longtask" });
			new PerformanceObserver((list) => {
				for (const entry of list.getEntries() as unknown as {
					value: number;
					hadRecentInput: boolean;
				}[])
					if (!entry.hadRecentInput) w.__shift += entry.value;
			}).observe({ type: "layout-shift" });
		});
		const firstColumn = page.locator("section[id^=column-]").first();
		const body = firstColumn.locator("> div").first();
		const inColumn = () => firstColumn.locator("li[data-task-id]").count();
		const pagesBefore = sizes.length;
		// Scroll with the wheel as a person does (the next page is asked for while its end is
		// still 200 px away), until five pages are in.
		const box = await body.boundingBox();
		if (!box) throw new Error("the column is not on screen");
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		for (
			let step = 0;
			step < 300 && (await inColumn()) < 5 * MAX_PAGE;
			step++
		) {
			await page.mouse.wheel(0, 300);
			await page.waitForTimeout(30);
		}
		expect(await inColumn()).toBe(5 * MAX_PAGE);
		// Let the last page paint and the observers report (no fixed wait): the network is quiet
		// and two frames have passed.
		await page.waitForLoadState("networkidle");
		await page.evaluate(
			() =>
				new Promise<void>((done) =>
					requestAnimationFrame(() => requestAnimationFrame(() => done())),
				),
		);
		const { long, shift } = await page.evaluate(() => {
			const w = window as unknown as { __long: number[]; __shift: number };
			return { long: w.__long, shift: w.__shift };
		});
		results["pages loaded while scrolling"] = sizes.length - pagesBefore;
		results["longest long task while scrolling (ms)"] = Math.round(
			Math.max(0, ...long),
		);
		results["long tasks while scrolling"] = long.length;
		results["layout shift while scrolling"] = Number(shift.toFixed(4));
		results["cards in the page after 5 pages"] = await cards(page).count();
		expect(Math.max(...sizes)).toBeLessThanOrEqual(MAX_PAGE);

		console.log(`perf results\n${JSON.stringify(results, null, 2)}`);
		for (const [name, value] of Object.entries(results))
			testInfo.annotations.push({ type: name, description: String(value) });

		expect(boardMs, "board visible (median)").toBeLessThan(BOARD_VISIBLE_MS);
		expect(moveMs, "move visible").toBeLessThan(MOVE_VISIBLE_MS);
		expect(Math.max(0, ...long), "longest long task").toBeLessThanOrEqual(
			MAX_LONG_TASK_MS,
		);
		expect(shift, "layout shift while scrolling").toBeLessThan(
			MAX_LAYOUT_SHIFT,
		);
	} finally {
		await context.close();
	}
});

test("a thousand tasks in lanes by person: board in under a second, a move to another lane under 100 ms", async ({
	browser,
	playwright,
}, testInfo) => {
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	const results: Record<string, number | string> = {};
	try {
		const sizes = watchPages(page);
		// 1. From the click on the "Tablero" tab (the list keeps `lanes=assignee` in the address) to a
		//    card in every open column of the first lane. Each run starts from a fresh page: nothing
		//    of the board is cached.
		const times: number[] = [];
		for (let run = 0; run < RUNS; run++) {
			await page.goto(`/w/${slug}/p/${PROJECT.key}/list?lanes=assignee`);
			await expect(cards(page).first()).toBeVisible();
			const tab = page.getByRole("link", { name: "Tablero", exact: true });
			await page.evaluate(() => {
				const w = window as unknown as { __lanes?: number };
				w.__lanes = undefined;
				let start = 0;
				document.addEventListener("click", () => (start = performance.now()), {
					capture: true,
					once: true,
				});
				const ready = () => {
					const lane = document.querySelector(
						"section[data-lanes] [data-lane]",
					);
					const cells = [
						...(lane?.querySelectorAll<HTMLElement>("[data-cell]") ?? []),
					].filter((c) => !c.hasAttribute("data-folded"));
					return (
						cells.length === 4 &&
						cells.every((c) => {
							const box = c
								.querySelector("li[data-task-id]:not([data-overlay])")
								?.getBoundingClientRect();
							return box !== undefined && box.width > 0 && box.height > 0;
						})
					);
				};
				new MutationObserver((_, observer) => {
					if (start > 0 && ready()) {
						w.__lanes = performance.now() - start;
						observer.disconnect();
					}
				}).observe(document.body, { childList: true, subtree: true });
			});
			await tab.click();
			await page.waitForFunction(
				() => (window as unknown as { __lanes?: number }).__lanes !== undefined,
			);
			times.push(
				await page.evaluate(
					() => (window as unknown as { __lanes: number }).__lanes,
				),
			);
		}
		const boardMs = median(times);
		results["lanes board visible, median of 5 (ms)"] = Math.round(boardMs);
		results["lanes board visible, all runs (ms)"] = times
			.map((t) => Math.round(t))
			.join(", ");
		const lanes = page.locator("section[data-lanes] h3");
		results["lanes on the board"] = await lanes.count();
		await expect(lanes.first()).toContainText("Ada Admin");
		await expect(lanes.nth(1)).toContainText("Perf A");
		await expect(lanes.last()).toContainText("Sin asignar");
		results["largest page of tasks (lanes)"] = Math.max(...sizes);
		const laneCards = await cards(page).count();
		results["cards in the page (lanes)"] = laneCards;
		expect(Math.max(...sizes)).toBeLessThanOrEqual(MAX_PAGE);
		// Only the lanes near the view have their cards: the ones further down wait until they come near.
		expect(laneCards, "cards in the page (lanes)").toBeLessThan(MAX_CARDS);

		// 2. "Mover a carril…" from Ada's lane to Perf A's, five times (a new card each time): each
		//    shows in the second lane in under 100 ms (median), and Perf A is its person in charge on
		//    the server before the next one goes.
		const laneMoves: number[] = [];
		for (let run = 0; run < RUNS; run++) {
			const first = page
				.locator("section[data-lanes] [data-lane]")
				.first()
				.locator("li[data-task-id]")
				.first();
			const taskId = (await first.getAttribute("data-task-id")) ?? "";
			await first.locator("[data-move-trigger]").click();
			await page.getByRole("menuitem", { name: "Mover a carril…" }).click();
			const choice = page
				.getByRole("dialog")
				.getByRole("button", { name: "Perf A", exact: true });
			await expect(choice).toBeVisible();
			await page.evaluate(
				({ id }) => {
					const w = window as unknown as { __laneMove?: number };
					w.__laneMove = undefined;
					let start = 0;
					document.addEventListener(
						"click",
						() => (start = performance.now()),
						{ capture: true, once: true },
					);
					const seen = () =>
						document
							.querySelectorAll("section[data-lanes] [data-lane]")[1]
							?.querySelector(`li[data-task-id="${id}"]`) != null;
					new MutationObserver((_, observer) => {
						if (start > 0 && seen()) {
							w.__laneMove = performance.now() - start;
							observer.disconnect();
						}
					}).observe(document.body, { childList: true, subtree: true });
				},
				{ id: taskId },
			);
			await choice.click();
			await page.waitForFunction(
				() =>
					(window as unknown as { __laneMove?: number }).__laneMove !==
					undefined,
			);
			laneMoves.push(
				await page.evaluate(
					() => (window as unknown as { __laneMove: number }).__laneMove,
				),
			);
			await expect
				.poll(async () => {
					const reload = await page.request.get(`/api/v1/tasks/${taskId}`);
					return ((await reload.json()) as { primaryAssigneeId: string | null })
						.primaryAssigneeId;
				})
				.toBe(perfA);
			// The refresh after the answer settles before the next card is taken.
			await page.waitForLoadState("networkidle");
		}
		const moveMs = median(laneMoves);
		results["move to another lane visible, median of 5 (ms)"] =
			Math.round(moveMs);
		results["move to another lane visible, all runs (ms)"] = laneMoves
			.map((t) => Math.round(t))
			.join(", ");

		console.log(`perf results (lanes)\n${JSON.stringify(results, null, 2)}`);
		for (const [name, value] of Object.entries(results))
			testInfo.annotations.push({ type: name, description: String(value) });

		expect(boardMs, "lanes board visible (median)").toBeLessThan(
			BOARD_VISIBLE_MS,
		);
		expect(moveMs, "move to another lane visible (median)").toBeLessThan(
			MOVE_VISIBLE_MS,
		);
	} finally {
		await context.close();
	}
});

test("a thousand dated tasks and 500 dependencies on the timeline: visible in under a second, only the rows in view, no long tasks, a day moved under 100 ms", async ({
	browser,
	playwright,
}, testInfo) => {
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	const results: Record<string, number | string> = {};
	try {
		// 1. From the click on the "Cronograma" tab to a bar on screen and an arrow drawn. Each run
		//    starts from a fresh page (the list): nothing of the timeline is cached.
		const times: number[] = [];
		for (let run = 0; run < RUNS; run++) {
			await page.goto(`/w/${slug}/p/${PROJECT.key}/list`);
			await expect(cards(page).first()).toBeVisible();
			const tab = page.getByRole("link", { name: "Cronograma", exact: true });
			await page.evaluate(() => {
				const w = window as unknown as { __timeline?: number };
				w.__timeline = undefined;
				let start = 0;
				document.addEventListener("click", () => (start = performance.now()), {
					capture: true,
					once: true,
				});
				const ready = () => {
					const box = document
						.querySelector("[data-bar]")
						?.getBoundingClientRect();
					return (
						box !== undefined &&
						box.width > 0 &&
						box.height > 0 &&
						document.querySelector("[data-dependency]") !== null
					);
				};
				new MutationObserver((_, observer) => {
					if (start > 0 && ready()) {
						w.__timeline = performance.now() - start;
						observer.disconnect();
					}
				}).observe(document.body, { childList: true, subtree: true });
			});
			await tab.click();
			await page.waitForFunction(
				() =>
					(window as unknown as { __timeline?: number }).__timeline !==
					undefined,
			);
			times.push(
				await page.evaluate(
					() => (window as unknown as { __timeline: number }).__timeline,
				),
			);
		}
		const timelineMs = median(times);
		results["timeline visible with arrows, median of 5 (ms)"] =
			Math.round(timelineMs);
		results["timeline visible with arrows, all runs (ms)"] = times
			.map((t) => Math.round(t))
			.join(", ");

		// 2. All the tasks are there (the box is as tall as a thousand rows, and no "Sin fechas" tray),
		//    but only the rows near the view are in the page, and only the arrows that touch them.
		const region = page.getByRole("region", { name: "Cronograma" });
		await expect(region).toBeVisible();
		await expect(
			page.getByRole("heading", { name: /^Sin fechas/ }),
		).toHaveCount(0);
		const tall = await region.evaluate((el) => el.scrollHeight);
		results["timeline height (px)"] = tall;
		expect(tall).toBeGreaterThan(1000 * 32);
		const rows = page.locator("[data-row]");
		const arrows = page.locator("[data-dependency]");
		results["rows in the page"] = await rows.count();
		results["arrows in the page"] = await arrows.count();
		expect(await rows.count()).toBeLessThan(MAX_TIMELINE_ROWS);
		expect(await arrows.count()).toBeLessThan(DEPENDENCIES);

		// 3. Scroll down the box with the wheel, 20 steps of 600 px: no long task, nothing jumps,
		//    and still only the rows near the view.
		await page.evaluate(() => {
			const w = window as unknown as { __long: number[]; __shift: number };
			w.__long = [];
			w.__shift = 0;
			new PerformanceObserver((list) => {
				for (const entry of list.getEntries()) w.__long.push(entry.duration);
			}).observe({ type: "longtask" });
			new PerformanceObserver((list) => {
				for (const entry of list.getEntries() as unknown as {
					value: number;
					hadRecentInput: boolean;
				}[])
					if (!entry.hadRecentInput) w.__shift += entry.value;
			}).observe({ type: "layout-shift" });
		});
		const box = await region.boundingBox();
		if (!box) throw new Error("the timeline is not on screen");
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		for (let step = 0; step < 20; step++) {
			await page.mouse.wheel(0, 600);
			await page.waitForTimeout(30);
		}
		await page.evaluate(
			() =>
				new Promise<void>((done) =>
					requestAnimationFrame(() => requestAnimationFrame(() => done())),
				),
		);
		const scrolled = await region.evaluate((el) => el.scrollTop);
		const { long, shift } = await page.evaluate(() => {
			const w = window as unknown as { __long: number[]; __shift: number };
			return { long: w.__long, shift: w.__shift };
		});
		results["scrolled (px)"] = scrolled;
		results["rows in the page after scrolling"] = await rows.count();
		results["longest long task while scrolling (ms)"] = Math.round(
			Math.max(0, ...long),
		);
		results["long tasks while scrolling"] = long.length;
		results["layout shift while scrolling"] = Number(shift.toFixed(4));
		expect(scrolled).toBeGreaterThan(10_000);
		expect(await rows.count()).toBeLessThan(MAX_TIMELINE_ROWS);

		// 4. A day later with the keyboard, five times (a bar each time): the bar is drawn there in
		//    under 100 ms (median). Each change is saved half a second after the key.
		const keyMoves: number[] = [];
		const bars = page.locator("[data-bar][data-edit][data-kind='task']");
		for (let run = 0; run < RUNS; run++) {
			const bar = bars.nth(run);
			const id = (await bar.getAttribute("data-bar")) ?? "";
			await bar.focus();
			await page.evaluate(
				({ id }) => {
					const w = window as unknown as { __key?: number };
					w.__key = undefined;
					const el = document.querySelector<HTMLElement>(`[data-bar="${id}"]`);
					if (!el) return;
					const before = el.style.left;
					let start = 0;
					document.addEventListener(
						"keydown",
						() => (start = performance.now()),
						{ capture: true, once: true },
					);
					new MutationObserver((_, observer) => {
						if (start > 0 && el.style.left !== before) {
							w.__key = performance.now() - start;
							observer.disconnect();
						}
					}).observe(el, { attributes: true, attributeFilter: ["style"] });
				},
				{ id },
			);
			await page.keyboard.press("ArrowRight");
			await page.waitForFunction(
				() => (window as unknown as { __key?: number }).__key !== undefined,
			);
			keyMoves.push(
				await page.evaluate(
					() => (window as unknown as { __key: number }).__key,
				),
			);
			// Saved once the keys stop; the refresh after it settles before the next bar.
			await page.waitForResponse(
				(r) =>
					r.request().method() === "PATCH" && r.url().endsWith(`/tasks/${id}`),
			);
			await page.waitForLoadState("networkidle");
		}
		const keyMs = median(keyMoves);
		results["day moved with the keyboard visible, median of 5 (ms)"] =
			Math.round(keyMs);
		results["day moved with the keyboard visible, all runs (ms)"] = keyMoves
			.map((t) => Math.round(t))
			.join(", ");

		console.log(`perf results (timeline)\n${JSON.stringify(results, null, 2)}`);
		for (const [name, value] of Object.entries(results))
			testInfo.annotations.push({ type: name, description: String(value) });

		expect(timelineMs, "timeline visible (median)").toBeLessThan(
			BOARD_VISIBLE_MS,
		);
		expect(Math.max(0, ...long), "longest long task").toBeLessThanOrEqual(
			MAX_LONG_TASK_MS,
		);
		expect(shift, "layout shift while scrolling").toBeLessThan(
			MAX_LAYOUT_SHIFT,
		);
		expect(keyMs, "day moved with the keyboard (median)").toBeLessThan(
			MOVE_VISIBLE_MS,
		);
	} finally {
		await context.close();
	}
});

// The calendar (plan 04 of E3, task 3) of a project of its own with a thousand tasks due in a fixed
// month (CALENDAR_MONTH, carried by the tabs from the list's address, so the run never depends on
// today's date or on the length of the current month): days 1 to 23 hold 43 or 44 each (three cards and "+N más" per day), days 24 to 28 are
// empty, so a card dragged there is the one drawn. The month is on screen in under 1 s (median
// of 5), with no long task over 200 ms; a card dragged to another day is drawn there in under
// 100 ms (median of 5), also without long tasks.
const CALENDAR_TASKS = 1000;
const CALENDAR_FULL_DAYS = 23;
const CALENDAR_MONTH = "2031-05";

test("a thousand tasks due in the month on the calendar: visible in under a second, a day moved with the mouse under 100 ms, no long tasks", async ({
	browser,
	playwright,
}, testInfo) => {
	test.setTimeout(300_000);
	const month = CALENDAR_MONTH;
	const date = (d: number) => `${month}-${String(d).padStart(2, "0")}`;
	const key = `CAL${RUN}`;
	const api = await openApi(playwright, String(testInfo.project.use.baseURL));
	try {
		await signInAsAdmin(api, "es");
		const project = await api.post<{ id: string; statuses: { id: string }[] }>(
			`/workspaces/${slug}/projects`,
			{ name: `Calendario ${RUN}`, key },
		);
		const seeded = Date.now();
		await seedMany(
			api,
			project.id,
			project.statuses[0]?.id ?? "",
			CALENDAR_TASKS,
			"Entrega",
			20,
			(n) => ({ dueDate: date((n % CALENDAR_FULL_DAYS) + 1) }),
		);
		console.log(
			`seeded ${CALENDAR_TASKS} tasks due in ${month} in ${Date.now() - seeded} ms`,
		);
	} finally {
		await api.dispose();
	}

	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	const results: Record<string, number | string> = {};
	try {
		// The whole month on screen: a drag near the window's edge would scroll the page instead.
		await page.setViewportSize({ width: 1280, height: 1400 });
		// 1. From the click on the "Calendario" tab to three cards in each of the 23 full days. Each
		//    run starts from a fresh page (the list): nothing of the calendar is cached.
		const times: number[] = [];
		const loadLong: number[] = [];
		for (let run = 0; run < RUNS; run++) {
			// The tabs carry the address's query over: the tab opens CALENDAR_MONTH.
			await page.goto(`/w/${slug}/p/${key}/list?month=${month}`);
			await expect(cards(page).first()).toBeVisible();
			const tab = page.getByRole("link", { name: "Calendario", exact: true });
			await page.evaluate(
				({ expected }) => {
					const w = window as unknown as {
						__calendar?: number;
						__long: number[];
					};
					w.__calendar = undefined;
					w.__long = [];
					new PerformanceObserver((list) => {
						for (const entry of list.getEntries())
							w.__long.push(entry.duration);
					}).observe({ type: "longtask" });
					let start = 0;
					document.addEventListener(
						"click",
						() => (start = performance.now()),
						{
							capture: true,
							once: true,
						},
					);
					const ready = () => {
						const shown = [
							...document.querySelectorAll<HTMLElement>(
								"td[data-day] li[data-card]",
							),
						].filter((card) => {
							const box = card.getBoundingClientRect();
							return box.width > 0 && box.height > 0;
						});
						return shown.length >= expected;
					};
					new MutationObserver((_, observer) => {
						if (start > 0 && ready()) {
							w.__calendar = performance.now() - start;
							observer.disconnect();
						}
					}).observe(document.body, { childList: true, subtree: true });
				},
				{ expected: CALENDAR_FULL_DAYS * 3 },
			);
			await tab.click();
			await page.waitForFunction(
				() =>
					(window as unknown as { __calendar?: number }).__calendar !==
					undefined,
			);
			times.push(
				await page.evaluate(
					() => (window as unknown as { __calendar: number }).__calendar,
				),
			);
			// Let the observer report what the load left (two frames, the network quiet).
			await page.waitForLoadState("networkidle");
			loadLong.push(
				...(await page.evaluate(
					() => (window as unknown as { __long: number[] }).__long,
				)),
			);
		}
		const calendarMs = median(times);
		results["calendar visible, median of 5 (ms)"] = Math.round(calendarMs);
		results["calendar visible, all runs (ms)"] = times
			.map((t) => Math.round(t))
			.join(", ");
		results["longest long task while loading (ms)"] = Math.round(
			Math.max(0, ...loadLong),
		);
		results["long tasks while loading"] = loadLong.length;
		results["cards in the page"] = await page
			.locator("td[data-day] li[data-card]")
			.count();
		await expect(page.locator("td[data-day]")).toHaveCount(42);
		await expect(
			page.locator(`td[data-day="${date(1)}"] [data-more]`),
		).toBeVisible();

		// 2. A card of day d dragged to the empty day 23 + d, five times: drawn there in under 100 ms
		//    (median), measured from the mouse's release; saved on the server before the next one.
		const moves: number[] = [];
		await page.evaluate(() => {
			const w = window as unknown as { __moveLong: number[] };
			w.__moveLong = [];
			new PerformanceObserver((list) => {
				for (const entry of list.getEntries())
					w.__moveLong.push(entry.duration);
			}).observe({ type: "longtask" });
		});
		for (let run = 0; run < RUNS; run++) {
			const from = date(run + 1);
			const to = date(CALENDAR_FULL_DAYS + 1 + run);
			const source = page
				.locator(`td[data-day="${from}"] li[data-card]`)
				.first();
			const id = (await source.getAttribute("data-card")) ?? "";
			await page.evaluate(
				({ id, to }) => {
					const w = window as unknown as { __move?: number };
					w.__move = undefined;
					let start = 0;
					document.addEventListener(
						"mouseup",
						() => (start = performance.now()),
						{
							capture: true,
							once: true,
						},
					);
					const seen = () =>
						document.querySelector(
							`td[data-day="${to}"] li[data-card="${id}"]`,
						) != null;
					new MutationObserver((_, observer) => {
						if (start > 0 && seen()) {
							w.__move = performance.now() - start;
							observer.disconnect();
						}
					}).observe(document.body, { childList: true, subtree: true });
				},
				{ id, to },
			);
			const saved = page.waitForResponse(
				(r) =>
					r.request().method() === "PATCH" && r.url().endsWith(`/tasks/${id}`),
			);
			const box = await source.boundingBox();
			const target = await page.locator(`td[data-day="${to}"]`).boundingBox();
			if (!box || !target)
				throw new Error("the card or the day is not on screen");
			await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
			await page.mouse.down();
			await page.mouse.move(
				target.x + target.width / 2,
				target.y + target.height / 2,
				{ steps: 15 },
			);
			await page.mouse.up();
			await page.waitForFunction(
				() => (window as unknown as { __move?: number }).__move !== undefined,
			);
			moves.push(
				await page.evaluate(
					() => (window as unknown as { __move: number }).__move,
				),
			);
			expect((await saved).status()).toBe(200);
			// The refresh after the answer settles before the next card is taken.
			await page.waitForLoadState("networkidle");
		}
		const moveLong = await page.evaluate(
			() => (window as unknown as { __moveLong: number[] }).__moveLong,
		);
		const moveMs = median(moves);
		results["day moved with the mouse visible, median of 5 (ms)"] =
			Math.round(moveMs);
		results["day moved with the mouse visible, all runs (ms)"] = moves
			.map((t) => Math.round(t))
			.join(", ");
		results["longest long task while moving (ms)"] = Math.round(
			Math.max(0, ...moveLong),
		);
		results["long tasks while moving"] = moveLong.length;

		console.log(`perf results (calendar)\n${JSON.stringify(results, null, 2)}`);
		for (const [name, value] of Object.entries(results))
			testInfo.annotations.push({ type: name, description: String(value) });

		expect(calendarMs, "calendar visible (median)").toBeLessThan(
			BOARD_VISIBLE_MS,
		);
		expect(moveMs, "day moved with the mouse (median)").toBeLessThan(
			MOVE_VISIBLE_MS,
		);
		expect(
			Math.max(0, ...loadLong, ...moveLong),
			"longest long task",
		).toBeLessThanOrEqual(MAX_LONG_TASK_MS);
	} finally {
		await context.close();
	}
});
