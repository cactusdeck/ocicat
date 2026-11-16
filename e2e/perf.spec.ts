import type { Page } from "@playwright/test";
import { DEFAULT_STATUSES } from "../packages/shared/src/schemas/status";
import {
	ADMIN,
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

let slug = "";
let statusIds: string[] = [];
const PROJECT = { name: "Rendimiento", key: "PRF" };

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
			});
			epicIds.push(epic.id);
		}
		const extra = (n: number) => ({
			type: TYPES[n % TYPES.length],
			epicId: epicIds[n % EPICS],
			fields: {
				[stage.id]: stage.options[n % 4]?.id,
				[area.id]: area.options[(n + 1) % 4]?.id,
				[owner.id]: me.user.id,
				[customer.id]: `Cliente ${n % 50}`,
				[hours.id]: (n % 40) + 1,
			},
		});
		const started = Date.now();
		for (const [index, statusId] of project.statuses
			.map((s) => s.id)
			.entries()) {
			await seedMany(
				api,
				project.id,
				statusId,
				(SPREAD[index] ?? 0) - (index === 0 ? EPICS : 0),
				`Tarea ${index + 1}.`,
				20,
				extra,
			);
		}
		console.log(`seeded 1000 tasks in ${Date.now() - started} ms`);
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
