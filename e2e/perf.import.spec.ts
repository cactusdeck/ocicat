import { importThroughApi, jiraCsv } from "../scripts/rss-import.mjs";
import {
	ADMIN,
	expect,
	openApi,
	openSession,
	signInAsAdmin,
	test,
} from "./support";

/** The byte-order mark a CSV export starts with (written as a code: it is invisible). */
const BOM = String.fromCharCode(0xfeff);

// Imported projects (plan 05 of E2, task 10). Run with `pnpm check:perf`.
//   - a Jira CSV of 1,000 tasks is imported through the API (upload, review as proposed, start)
//     and the board of the project it made is visible in under 1 s (median of 5 runs)
//   - a Jira CSV of 10,000 tasks with 30,000 comments is imported, and then the project is
//     exported as JSON and as CSV: the first byte of each in under 1 s (spec 10), and the whole
//     file arrives with every task
// The memory of the same import and exports is measured by `pnpm check:rss`.
const BOARD_VISIBLE_MS = 1000;
const FIRST_BYTE_MS = 1000;
const RUNS = 5;
const SMALL = 1000;
const BIG = 10_000;
const COMMENTS_PER_TASK = 3;
// Projects of their own each time this file loads (a worker restarted after a failure imports
// again instead of tripping on the names of the first run).
const RUN = Array.from({ length: 4 }, () =>
	String.fromCharCode(65 + Math.floor(Math.random() * 26)),
).join("");

let slug = "";
let small = { id: "", key: "", name: "" };
let big = { id: "", key: "", name: "" };
const results: Record<string, number | string> = {};

test.beforeAll(async ({ playwright }, testInfo) => {
	test.setTimeout(600_000);
	const origin = String(testInfo.project.use.baseURL);
	const api = await openApi(playwright, origin);
	try {
		const workspace = await signInAsAdmin(api, "es");
		slug = workspace.slug;
		const { cookies } = await api.request.storageState();
		const cookie = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
		const run = async (tasks: number, comments: number, name: string) => {
			const started = Date.now();
			const job = await importThroughApi({
				origin,
				cookie,
				workspaceId: workspace.id,
				source: "jira",
				fileName: `jira-${tasks}.csv`,
				body: jiraCsv({ tasks, commentsPerTask: comments, key: "IMP", name }),
			});
			results[`import of ${tasks} tasks, ${tasks * comments} comments (ms)`] =
				Date.now() - started;
			expect(job.result.created).toBe(tasks);
			expect(job.result.comments).toBe(tasks * comments);
			const project = job.result.projects[0];
			if (!project) throw new Error("the import made no project");
			return project as typeof small;
		};
		small = await run(SMALL, 0, `Importado ${RUN}`);
		big = await run(BIG, COMMENTS_PER_TASK, `Importado grande ${RUN}`);
	} finally {
		await api.dispose();
	}
});

function median(values: number[]) {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

test("the board of an imported project of a thousand tasks is visible in under a second", async ({
	browser,
	playwright,
}, testInfo) => {
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	try {
		const times: number[] = [];
		for (let run = 0; run < RUNS; run++) {
			await page.goto(`/w/${slug}`);
			const link = page
				.getByRole("main")
				.getByRole("link", { name: small.name });
			await expect(link.first()).toBeVisible();
			await page.evaluate(() => {
				const w = window as unknown as { __board?: number };
				w.__board = undefined;
				let start = 0;
				document.addEventListener("click", () => (start = performance.now()), {
					capture: true,
					once: true,
				});
				// Visible: a card in each of the three columns the file fills (To Do, In Progress, Done).
				const ready = () =>
					[
						...document.querySelectorAll<HTMLElement>("section[id^=column-]"),
					].filter((c) => {
						if (c.hasAttribute("data-folded")) return false;
						const box = c
							.querySelector<HTMLElement>(
								"li[data-task-id]:not([data-overlay])",
							)
							?.getBoundingClientRect();
						return box !== undefined && box.width > 0 && box.height > 0;
					}).length >= 3;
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
		results["imported board visible, median of 5 (ms)"] = Math.round(boardMs);
		results["imported board visible, all runs (ms)"] = times
			.map((t) => Math.round(t))
			.join(", ");
		expect(boardMs, "imported board visible (median)").toBeLessThan(
			BOARD_VISIBLE_MS,
		);
	} finally {
		await context.close();
	}
});

test("the imported project of ten thousand tasks exports as JSON and CSV, the first byte in under a second", async ({
	playwright,
}, testInfo) => {
	const origin = String(testInfo.project.use.baseURL);
	const api = await openApi(playwright, origin);
	try {
		await signInAsAdmin(api, "es");
		const { cookies } = await api.request.storageState();
		const cookie = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
		const timings: Record<string, number> = {};
		for (const format of ["json", "csv"] as const) {
			const started = performance.now();
			const res = await fetch(
				`${origin}/api/v1/projects/${big.id}/export.${format}`,
				{ headers: { cookie } },
			);
			expect(res.status).toBe(200);
			const reader = res.body?.getReader();
			if (!reader) throw new Error("no body");
			// The BOM is kept: the CSV must start with it.
			const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
			let text = "";
			for (let first = true; ; first = false) {
				const { done, value } = await reader.read();
				if (first)
					timings[`${format} first byte`] = performance.now() - started;
				if (done) break;
				text += decoder.decode(value, { stream: true });
			}
			text += decoder.decode();
			timings[`${format} whole file`] = performance.now() - started;
			results[`export ${format} of ${BIG} tasks (MB)`] = (
				text.length / 1e6
			).toFixed(1);
			if (format === "json") {
				const doc = JSON.parse(text) as {
					tasks: { comments: unknown[] }[];
				};
				expect(doc.tasks).toHaveLength(BIG);
				expect(doc.tasks.reduce((n, t) => n + t.comments.length, 0)).toBe(
					BIG * COMMENTS_PER_TASK,
				);
			} else {
				// One row per task: a line that starts with the project and the task's ref (a
				// description's second line, inside quotes, does not; a parent's ref is further on).
				expect(text.startsWith(BOM)).toBe(true);
				const rows = text.match(new RegExp(`^[^,\\n]*,${big.key}-\\d+,`, "gm"));
				expect(rows).toHaveLength(BIG);
			}
		}
		for (const [name, ms] of Object.entries(timings))
			results[`export ${name} (ms)`] = Math.round(ms);

		console.log(`perf results\n${JSON.stringify(results, null, 2)}`);
		for (const [name, value] of Object.entries(results))
			testInfo.annotations.push({ type: name, description: String(value) });
		expect(timings["json first byte"], "JSON first byte").toBeLessThan(
			FIRST_BYTE_MS,
		);
		expect(timings["csv first byte"], "CSV first byte").toBeLessThan(
			FIRST_BYTE_MS,
		);
	} finally {
		await api.dispose();
	}
});
