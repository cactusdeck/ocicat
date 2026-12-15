import {
	ADMIN,
	expect,
	openApi,
	openSession,
	seedMany,
	signInAsAdmin,
	test,
} from "./support";

// The backlog of a project with a thousand open tasks (plan 02, task 6). Run with `pnpm check:perf`.
//   - the list is visible in under 1 s after the click on the tab (median of 5 runs)
//   - no request returns more than 50 tasks
//   - no long task over 200 ms while all twenty pages load, and nothing jumps while scrolling
//   - with the thousand rows loaded, lifting a row with the keyboard and dropping it two places down show on
//     screen in under 100 ms each (spec 10) and the move is on the server. Only the rows near the screen are
//     drawn (`useRowWindow`), so a lift or a drop redraws some sixty rows, not a thousand.
const LIST_VISIBLE_MS = 1000;
const MAX_PAGE = 50;
const MAX_LONG_TASK_MS = 200;
const MAX_LAYOUT_SHIFT = 0.01;
const MOVE_MS = 100;
/** Rows drawn at once: those on screen and some ahead, never the whole list. */
const MAX_DRAWN = 120;
const RUNS = 5;
const TOTAL = 1000;
const PROJECT = { name: "Big backlog", key: "BKL" };

let slug = "";
let projectId = "";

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
		projectId = project.id;
		// A thousand open tasks: 800 to do and 200 in progress, none in a cycle.
		await seedMany(
			api,
			project.id,
			project.statuses[0]?.id ?? "",
			800,
			"Pend.",
		);
		await seedMany(
			api,
			project.id,
			project.statuses[1]?.id ?? "",
			200,
			"Active",
		);
	} finally {
		await api.dispose();
	}
});

const median = (values: number[]) =>
	[...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

test("a backlog of a thousand tasks: list in under a second, pages of 50, no long tasks, lift and drop under 100 ms", async ({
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
		const sizes: number[] = [];
		/** The backlog's pages (open tasks by rank, not a board column), by cursor: each page once. */
		const backlogPages = new Map<string, number>();
		page.on("response", async (response) => {
			if (!/\/tasks\/search$/.test(response.url())) return;
			const body = (await response.json().catch(() => null)) as {
				items?: unknown[];
			} | null;
			if (!body?.items) return;
			sizes.push(body.items.length);
			const sent = JSON.parse(response.request().postData() ?? "{}") as {
				filter?: unknown;
				within?: unknown;
				cursor?: string;
			};
			if (
				sent.within === undefined &&
				JSON.stringify(sent.filter).includes("statusCategory")
			)
				backlogPages.set(sent.cursor ?? "", body.items.length);
		});

		// 1. From the click on the tab to a visible row.
		const times: number[] = [];
		for (let run = 0; run < RUNS; run++) {
			await page.goto(`/w/${slug}/p/${PROJECT.key}/board`);
			const tab = page.getByRole("link", { name: "Backlog", exact: true });
			await expect(tab).toBeVisible();
			await page.evaluate(() => {
				const w = window as unknown as { __list?: number };
				w.__list = undefined;
				let start = 0;
				document.addEventListener("click", () => (start = performance.now()), {
					capture: true,
					once: true,
				});
				new MutationObserver((_, observer) => {
					const row = document.querySelector<HTMLElement>(
						"ul[aria-label] li[data-task-id]",
					);
					const box = row?.getBoundingClientRect();
					if (start > 0 && box && box.width > 0 && box.height > 0) {
						w.__list = performance.now() - start;
						observer.disconnect();
					}
				}).observe(document.body, { childList: true, subtree: true });
			});
			await tab.click();
			await page.waitForFunction(
				() => (window as unknown as { __list?: number }).__list !== undefined,
			);
			times.push(
				await page.evaluate(
					() => (window as unknown as { __list: number }).__list,
				),
			);
		}
		const listMs = median(times);
		results["list visible, median of 5 (ms)"] = Math.round(listMs);
		results["list visible, all runs (ms)"] = times
			.map((t) => Math.round(t))
			.join(", ");
		const rows = page.locator("li[data-task-id]");
		results["rows in the page at first"] = await rows.count();

		// 2. Scroll until the thousand tasks are loaded (no "Cargar más" left): no long task, nothing jumps.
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
		const pagesBefore = sizes.length;
		const more = page.getByRole("button", { name: "Cargar más" });
		await page.mouse.move(400, 400);
		for (let step = 0; step < 600 && (await more.count()) > 0; step++) {
			await page.mouse.wheel(0, 2000);
			await page.waitForTimeout(30);
		}
		await page.waitForLoadState("networkidle");
		expect(await more.count()).toBe(0);
		// No "Cargar más" left: the list holds every page; together they are the thousand tasks.
		const loaded = [...backlogPages.values()].reduce((sum, n) => sum + n, 0);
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
		results["tasks loaded"] = loaded;
		results["rows drawn at the end of the list"] = await rows.count();
		results["largest page of tasks"] = Math.max(...sizes);
		results["longest long task while scrolling (ms)"] = Math.round(
			Math.max(0, ...long),
		);
		results["long tasks while scrolling"] = long.length;
		results["layout shift while scrolling"] = Number(shift.toFixed(4));

		// 3. With the thousand rows in the page: lift a row (Space) and put it two places down.
		await page.evaluate(() => {
			window.scrollTo(0, 0);
			document.getElementById("main")?.scrollTo(0, 0);
		});
		// The drawn rows follow the scroll on the next frame: wait for the top of the list.
		await page.waitForFunction(() => {
			const list = document.querySelector("li[data-task-id]")?.parentElement;
			return !!list && (list.style.paddingTop || "0px") === "0px";
		});
		const first = rows.first();
		const secondTitle = await rows
			.nth(1)
			.locator("a[data-task-link]")
			.textContent();
		const firstId = (await first.getAttribute("data-task-id")) ?? "";
		await first.focus();
		const liftMs = await page.evaluate(
			() =>
				new Promise<number>((resolve) => {
					const start = performance.now();
					const live = () => document.querySelector('[aria-live="assertive"]');
					new MutationObserver((_, observer) => {
						if (/^Levantaste/.test(live()?.textContent ?? "")) {
							resolve(performance.now() - start);
							observer.disconnect();
						}
					}).observe(document.body, {
						childList: true,
						subtree: true,
						characterData: true,
					});
					document.dispatchEvent(new Event("ocicat:perf-start"));
					(document.activeElement as HTMLElement).dispatchEvent(
						new KeyboardEvent("keydown", {
							code: "Space",
							key: " ",
							bubbles: true,
						}),
					);
				}),
		);
		results["lift with Space (ms)"] = Math.round(liftMs);
		// The sensor may not be listening yet right after the lift: press until the place is announced.
		const live = page.locator('[aria-live="assertive"]');
		for (const position of [2, 3])
			await expect(async () => {
				await page.keyboard.press("ArrowDown");
				await expect(live).toContainText(`posición ${position} de ${TOTAL}`, {
					timeout: 600,
				});
			}).toPass({ timeout: 10_000 });
		const moveRequest = page.waitForResponse(
			(r) =>
				/\/tasks\/[^/]+\/move$/.test(r.url()) &&
				r.request().method() === "POST",
		);
		// Shown in its new place: the lifted task is the third row on screen.
		await page.evaluate((lifted) => {
			const w = window as unknown as { __drop?: number };
			w.__drop = undefined;
			const start = performance.now();
			new MutationObserver((_, observer) => {
				const ids = [...document.querySelectorAll("li[data-task-id]")]
					.slice(0, 3)
					.map((li) => li.getAttribute("data-task-id"));
				if (ids[2] === lifted) {
					w.__drop = performance.now() - start;
					observer.disconnect();
				}
			}).observe(document.body, { childList: true, subtree: true });
		}, firstId);
		await page.keyboard.press("Space");
		await page.waitForFunction(
			() => (window as unknown as { __drop?: number }).__drop !== undefined,
		);
		const dropMs = await page.evaluate(
			() => (window as unknown as { __drop: number }).__drop,
		);
		results["drop shown in its new place (ms)"] = Math.round(dropMs);
		const response = await moveRequest;
		expect(response.status()).toBe(200);
		expect(await rows.nth(0).locator("a[data-task-link]").textContent()).toBe(
			secondTitle,
		);
		await expect
			.poll(async () => {
				const read = await page.request.get(`/api/v1/tasks/${firstId}`);
				return ((await read.json()) as { statusId: string }).statusId;
			})
			.toBeTruthy();
		void projectId;

		console.log(`perf results (backlog)\n${JSON.stringify(results, null, 2)}`);
		for (const [name, value] of Object.entries(results))
			testInfo.annotations.push({ type: name, description: String(value) });

		expect(listMs, "list visible (median)").toBeLessThan(LIST_VISIBLE_MS);
		expect(Math.max(...sizes)).toBeLessThanOrEqual(MAX_PAGE);
		expect(Math.max(0, ...long), "longest long task").toBeLessThanOrEqual(
			MAX_LONG_TASK_MS,
		);
		expect(shift, "layout shift while scrolling").toBeLessThan(
			MAX_LAYOUT_SHIFT,
		);
		expect(loaded, "tasks loaded").toBe(TOTAL);
		expect(results["rows drawn at the end of the list"]).toBeLessThanOrEqual(
			MAX_DRAWN,
		);
		expect(liftMs, "lift").toBeLessThan(MOVE_MS);
		expect(dropMs, "drop").toBeLessThan(MOVE_MS);
	} finally {
		await context.close();
	}
});
