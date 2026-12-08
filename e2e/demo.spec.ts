import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { DEFAULT_STATUSES } from "../packages/shared/src/schemas/status";
import { dictionary, drag, expect, test } from "./support";

// The in-browser demo, built (`pnpm demo:build`) and served as plain files: the web app talks to
// the real server and core running in its Service Worker over SQLite WebAssembly. A first visit
// opens the seeded studio; what the visitor changes stays in the browser across reloads; a second
// tab and a browser that keeps nothing say so.

type Locale = "es" | "en";

const NOTICES = {
	otherTab: {
		es: "La demo está abierta en otra pestaña",
		en: "The demo is open in another tab",
	},
	inMemory: {
		es: "Tus cambios se perderán al cerrar",
		en: "Your changes will be lost when you close",
	},
	noWorker: {
		es: "Este navegador no permite la demo aquí",
		en: "This browser does not allow the demo here",
	},
};
/** The seed's first task of the Web project, by its ref (its title is in the seed's language). */
const SEEDED = /\bWEB-1(?!\d)/;

function setup(testInfo: { project: { metadata: unknown } }) {
	const locale = (testInfo.project.metadata as { locale: Locale }).locale;
	return {
		locale,
		t: dictionary(locale),
		statuses: DEFAULT_STATUSES[locale].map((s) => s.name),
	};
}

/** Console errors and uncaught exceptions of the page and of the demo's worker. */
function watchErrors(context: BrowserContext, page: Page): string[] {
	const errors: string[] = [];
	page.on("console", (m) => {
		if (m.type() === "error") errors.push(m.text());
	});
	page.on("pageerror", (e) => errors.push(e.message));
	context.on("weberror", (e) => errors.push(e.error().message));
	return errors;
}

const column = (page: Page, status: string) =>
	page.locator("section[id^=column-]").filter({
		has: page.getByRole("heading", { name: status, exact: false }),
	});

const card = (scope: Page | Locator, title: string | RegExp) =>
	scope
		.locator("li[data-task-id]:not([data-overlay])")
		.filter({ hasText: title });

/** From the home page to the Web project's board, through the sidebar. */
async function openWebBoard(page: Page) {
	await page.getByRole("link", { name: "Web", exact: true }).first().click();
	await expect(page).toHaveURL(/\/p\/WEB\/board$/);
}

test("a first visit opens the seeded studio's Web board within 3 s, with no errors", async ({
	context,
	page,
}, testInfo) => {
	const { statuses } = setup(testInfo);
	const errors = watchErrors(context, page);
	const started = Date.now();
	await page.goto("/");
	await openWebBoard(page);
	await expect(card(page, SEEDED)).toBeVisible();
	await expect(column(page, statuses[0] ?? "")).toBeVisible();
	expect(Date.now() - started).toBeLessThan(3000);
	// The session lives in the worker: the browser keeps no cookie for the demo.
	expect(await context.cookies()).toEqual([]);
	expect(errors).toEqual([]);
});

test("create, drag and filter; a reload keeps it all; live updates reach the board", async ({
	context,
	page,
}, testInfo) => {
	const { locale, t, statuses } = setup(testInfo);
	const errors = watchErrors(context, page);
	const title = `${locale === "es" ? "Probar la demo" : "Try the demo"} ${Date.now()}`;
	// Every card of the seeded board's first columns on screen: a drag needs both ends visible.
	await page.setViewportSize({ width: 1280, height: 2800 });
	await page.goto("/");
	await openWebBoard(page);

	await test.step("create a task", async () => {
		await page.getByRole("button", { name: t("tasks.new") }).click();
		const dialog = page.getByRole("dialog", { name: t("tasks.new") });
		await dialog.getByLabel(t("tasks.dialog.title")).fill(title);
		await dialog
			.getByRole("combobox", { name: t("tasks.dialog.priority") })
			.click();
		await page.getByRole("option", { name: t("priority.high") }).click();
		await dialog
			.getByRole("button", { name: t("tasks.dialog.create"), exact: true })
			.click();
		await expect(dialog).toBeHidden();
		await expect(card(column(page, statuses[0] ?? ""), title)).toBeVisible();
	});

	await test.step("drag it onto the first card in progress", async () => {
		const doing = column(page, statuses[1] ?? "");
		await drag(
			page,
			card(page, title),
			doing.locator("li[data-task-id]").first(),
		);
		await expect(card(doing, title)).toBeVisible();
	});

	await test.step("filter the board by priority", async () => {
		const bar = page.getByRole("group", { name: t("filter.bar") });
		await bar.getByRole("button", { name: t("filter.add") }).click();
		await page
			.getByRole("menuitem", { name: t("filter.field.priority"), exact: false })
			.click();
		const picker = page.getByRole("dialog", {
			name: t("filter.editing", { field: t("filter.field.priority") }),
		});
		await picker.getByRole("checkbox", { name: t("priority.urgent") }).click();
		await page.keyboard.press("Escape");
		await expect(page).toHaveURL(/[?&]f=/);
		await expect(card(page, title)).toBeHidden();
		await expect(
			page.locator("section[id^=column-] li[data-task-id]").first(),
		).toBeVisible();
	});

	await test.step("a reload keeps the task where it was dropped", async () => {
		await page.goto(page.url().replace(/\?.*$/, ""));
		await expect(card(column(page, statuses[1] ?? ""), title)).toBeVisible();
	});

	await test.step("a change made outside the board arrives live", async () => {
		const outside = `${title} (live)`;
		await page.evaluate(async (name) => {
			const projects = (await (await fetch("/api/v1/workspaces")).json()) as {
				slug: string;
			}[];
			const slug = projects[0]?.slug;
			const list = (await (
				await fetch(`/api/v1/workspaces/${slug}/projects`)
			).json()) as { id: string; key: string }[];
			const web = list.find((p) => p.key === "WEB");
			const res = await fetch("/api/v1/tasks", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ projectId: web?.id, title: name }),
			});
			if (res.status !== 201) throw new Error(`POST /tasks: ${res.status}`);
		}, outside);
		await expect(card(page, outside)).toBeVisible();
	});
	expect(errors).toEqual([]);
});

test("a second tab says the demo is open in another one", async ({
	context,
	page,
}, testInfo) => {
	const { locale } = setup(testInfo);
	await page.goto("/");
	await openWebBoard(page);
	const second = await context.newPage();
	await second.goto("/");
	await expect(second.getByRole("alert")).toContainText(
		NOTICES.otherTab[locale],
	);
	await expect(second.locator("#root")).toBeEmpty();
	// The first tab goes on working.
	await page.reload();
	await expect(card(page, SEEDED)).toBeVisible();
});

test("a browser without IndexedDB runs the demo in memory and says so", async ({
	browserName,
	context,
	page,
}, testInfo) => {
	// The worker is made to lack IndexedDB by rewriting its script on the way, and Playwright
	// does not route a Firefox service worker's own requests. The fallback is the engine's,
	// the same in every browser (unit tests: "without storage everything stays in memory").
	test.skip(
		browserName === "firefox",
		"Playwright cannot rewrite a Firefox service worker's script",
	);
	const { locale } = setup(testInfo);
	// The worker and the page of a browser that has no IndexedDB.
	const withoutIndexedDb = `Object.defineProperty(self, "indexedDB", { value: undefined });\n`;
	await context.route("**/sw.js", async (route) => {
		const response = await route.fetch();
		await route.fulfill({
			response,
			body: withoutIndexedDb + (await response.text()),
		});
	});
	await context.addInitScript(withoutIndexedDb);
	await page.goto("/");
	await expect(
		page.getByRole("status").filter({ hasText: NOTICES.inMemory[locale] }),
	).toBeVisible();
	await openWebBoard(page);
	await expect(card(page, SEEDED)).toBeVisible();
});

test("nothing private is in the built demo", () => {
	const root = join(__dirname, "..");
	execFileSync(
		process.execPath,
		["scripts/check-no-private.mjs", "--dir", "apps/demo/dist"],
		{
			cwd: root,
			stdio: "pipe",
		},
	);
});

test("Download JSON in a project's menu downloads the project, not the page", async ({
	page,
}, testInfo) => {
	const { t } = setup(testInfo);
	await page.goto("/");
	await openWebBoard(page);
	await page.getByRole("button", { name: t("project.export") }).click();
	const [download] = await Promise.all([
		page.waitForEvent("download"),
		page.getByRole("menuitem", { name: t("export.json") }).click(),
	]);
	const path = await download.path();
	const text = readFileSync(path, "utf8");
	expect(text.startsWith("<")).toBe(false);
	expect(JSON.stringify(JSON.parse(text))).toContain("WEB-1");
});

test("a browser that never runs the demo's worker is told so, with a way out", async ({
	browser,
}, testInfo) => {
	const { locale } = setup(testInfo);
	const context = await browser.newContext({
		...testInfo.project.use,
		serviceWorkers: "block",
	});
	try {
		const page = await context.newPage();
		await page.goto("/");
		const alert = page.getByRole("alert");
		await expect(alert).toContainText(NOTICES.noWorker[locale], {
			timeout: 15_000,
		});
		await expect(alert.getByRole("link")).toHaveAttribute(
			"href",
			"https://cactusdeck.com/pulso/",
		);
	} finally {
		await context.close();
	}
});
