import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { TEXTS } from "../apps/demo/src/ui/texts";
import { DEFAULT_STATUSES } from "../packages/shared/src/schemas/status";
import { PRODUCT } from "../scripts/product.mjs";
import {
	dictionary,
	drag,
	expect,
	expectNoSeriousViolations,
	test,
} from "./support";

// The in-browser demo, built (`pnpm demo:build`) and served as plain files: the web app talks to
// the real server and core running in its Service Worker over SQLite WebAssembly. A first visit
// opens the seeded studio; what the visitor changes stays in the browser across reloads; a second
// tab and a browser that keeps nothing say so.

type Locale = "es" | "en";

const PRODUCT_PAGE = PRODUCT.page;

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
		await dialog
			.getByRole("textbox", { name: t("tasks.dialog.title"), exact: true })
			.fill(title);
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
		await expect(alert.getByRole("link")).toHaveAttribute("href", PRODUCT_PAGE);
	} finally {
		await context.close();
	}
});

// ---- the simulations, the scripted agent and the bar --------------------

/** The page's own call to the demo's API, as the app makes them. */
function api<T>(page: Page, method: string, path: string, body?: unknown) {
	return page.evaluate(
		async ({ method, path, body }) => {
			const res = await fetch(`/api/v1${path}`, {
				method,
				headers: { "content-type": "application/json" },
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			});
			return { status: res.status, body: await res.json() };
		},
		{ method, path, body },
	) as Promise<{ status: number; body: T }>;
}

type Task = {
	id: string;
	ref: string;
	title: string;
	statusId: string;
	assigneeIds: string[];
};

async function web(page: Page) {
	const me = await api<{
		workspaces: { workspace: { id: string; slug: string } }[];
	}>(page, "GET", "/auth/me");
	const workspace = me.body.workspaces[0]?.workspace;
	if (!workspace) throw new Error("no workspace");
	const project = (
		await api<{ id: string; statuses: { id: string; name: string }[] }>(
			page,
			"GET",
			`/workspaces/${workspace.slug}/projects/WEB`,
		)
	).body;
	const tasks = async () =>
		(
			await api<{ items: Task[] }>(
				page,
				"GET",
				`/projects/${project.id}/tasks?limit=200`,
			)
		).body.items;
	return { workspace, project, tasks };
}

const bar = (page: Page, locale: Locale) =>
	page.getByRole("region", { name: TEXTS.region[locale] });

const open = (page: Page, locale: Locale, name: { es: string; en: string }) =>
	bar(page, locale)
		.getByRole("button", { name: name[locale], exact: true })
		.click();

const panel = (page: Page) => page.locator("aside.demo-panel");

/**
 * axe in Playwright's Firefox crashes the page on this app (also with the
 * demo's controls removed, and without the CSP): Chromium and WebKit run it.
 */
async function axe(page: Page, browserName: string) {
	if (browserName !== "firefox") await expectNoSeriousViolations(page);
}

/** For the controller's eyes and the product page; one engine is enough. */
async function shot(page: Page, browserName: string, name: string) {
	if (browserName !== "chromium") return;
	await page.screenshot({
		path: join(__dirname, "../test-results/demo-shots", `${name}.png`),
	});
}

async function visit(page: Page) {
	await page.goto("/");
	await openWebBoard(page);
	await expect(card(page, SEEDED)).toBeVisible();
}

test("the bar says what this is and where to get it, under the host's headers", async ({
	browserName,
	context,
	page,
	request,
}, testInfo) => {
	const { locale } = setup(testInfo);
	const errors = watchErrors(context, page);
	await page.setViewportSize({ width: 1440, height: 900 });
	await visit(page);
	await expect(bar(page, locale)).toContainText(TEXTS.lives[locale]);
	await expect(
		bar(page, locale).getByRole("link", { name: TEXTS.install[locale] }),
	).toHaveAttribute("href", PRODUCT_PAGE);
	await axe(page, browserName);
	await shot(page, browserName, `${locale}-board`);

	const html = await request.get("/");
	expect(html.headers()["content-security-policy"]).toContain(
		"script-src 'self' 'wasm-unsafe-eval';",
	);
	expect(html.headers()["service-worker-allowed"]).toBe("/");
	expect((await request.get("/assets/gone-123.js")).status()).toBe(404);
	expect(await (await request.get("/robots.txt")).text()).toContain(
		"Disallow: /",
	);
	expect(errors).toEqual([]);
});

test("the scripted agent creates three tasks with their owners, live", async ({
	browserName,
	context,
	page,
}, testInfo) => {
	const { locale } = setup(testInfo);
	const errors = watchErrors(context, page);
	await page.setViewportSize({ width: 1440, height: 900 });
	await visit(page);
	const { tasks } = await web(page);
	const before = (await tasks()).map((t) => t.id);

	await open(page, locale, TEXTS.agent);
	await panel(page)
		.getByRole("button", { name: TEXTS.agentRun[locale] })
		.click();
	await expect(panel(page).getByRole("status")).toHaveText(
		TEXTS.agentDone[locale],
		{ timeout: 40_000 },
	);
	for (const tool of [
		"search_issues",
		"create_issue",
		"update_issue",
		"move_issue",
		"add_comment",
	])
		await expect(
			panel(page).locator("code", { hasText: tool }).first(),
		).toBeVisible();
	await expect(panel(page).locator('li[data-ok="false"]')).toHaveCount(0);

	const made = (await tasks()).filter((t) => !before.includes(t.id));
	expect(made).toHaveLength(3);
	expect(made.map((t) => t.assigneeIds.length)).toEqual([1, 1, 1]);
	// The board showed them as they were made: no reload.
	for (const task of made)
		await expect(card(page, task.title).first()).toBeVisible();
	await axe(page, browserName);
	await shot(page, browserName, `${locale}-agent`);
	expect(errors).toEqual([]);
});

test("a simulated teammate shows up, moves a card and comments", async ({
	browserName,
	context,
	page,
}, testInfo) => {
	const { locale, t } = setup(testInfo);
	const errors = watchErrors(context, page);
	await page.setViewportSize({ width: 1440, height: 900 });
	await visit(page);
	const { project, tasks } = await web(page);
	const before = new Map((await tasks()).map((x) => [x.id, x.statusId]));

	await open(page, locale, TEXTS.teammate);
	await expect(
		page.getByRole("button", {
			name: t("presence.label", { names: "Bruno Costa" }),
		}),
	).toBeVisible();
	await expect(bar(page, locale).locator(".demo-said")).toContainText(
		/Bruno Costa .* WEB-\d+/,
	);
	const moved = (await tasks()).filter((x) => before.get(x.id) !== x.statusId);
	expect(moved).toHaveLength(1);
	const status = project.statuses.find((s) => s.id === moved[0]?.statusId);
	await expect(
		card(column(page, status?.name ?? ""), moved[0]?.title ?? ""),
	).toBeVisible();
	await shot(page, browserName, `${locale}-teammate`);
	expect(errors).toEqual([]);
});

test("mentioning Bruno puts the mail in the simulated outbox", async ({
	browserName,
	page,
}, testInfo) => {
	const { locale } = setup(testInfo);
	await page.setViewportSize({ width: 1440, height: 900 });
	await visit(page);
	const { workspace, tasks } = await web(page);
	const people = await api<{ user: { id: string; name: string } }[]>(
		page,
		"GET",
		`/workspaces/${workspace.id}/members`,
	);
	const bruno = people.body.find((p) => p.user.name === "Bruno Costa");
	const [task] = await tasks();
	const comment = await api(page, "POST", `/tasks/${task?.id}/comments`, {
		body: `<@${bruno?.user.id}> ?`,
	});
	expect(comment.status).toBe(201);

	await open(page, locale, TEXTS.mail);
	await expect(panel(page)).toContainText(TEXTS.mailSimulated[locale]);
	const mail = panel(page).getByRole("listitem").first();
	await expect(mail).toContainText("bruno@example.com");
	await expect(mail).toContainText(`${task?.ref}: ${task?.title}`);
	await axe(page, browserName);
	await shot(page, browserName, `${locale}-mail`);
	await page.keyboard.press("Escape");
	await expect(panel(page)).toHaveCount(0);
});

test("a webhook is saved, its delivery is shown, and nothing leaves the demo", async ({
	baseURL,
	context,
	page,
}, testInfo) => {
	const { locale } = setup(testInfo);
	const outside: string[] = [];
	context.on("request", (r) => {
		if (!r.url().startsWith(`${baseURL}/`) && !r.url().startsWith("blob:"))
			outside.push(r.url());
	});
	await visit(page);
	const { workspace, project, tasks } = await web(page);
	const made = await api<{ webhook: { id: string } }>(
		page,
		"POST",
		`/workspaces/${workspace.id}/webhooks`,
		{
			url: "https://hooks.example.com/demo",
			events: ["task.status_changed"],
		},
	);
	expect(made.status).toBe(201);
	const [task] = await tasks();
	const next = project.statuses.find((s) => s.id !== task?.statusId);
	await api(page, "POST", `/tasks/${task?.id}/move`, { statusId: next?.id });

	await open(page, locale, TEXTS.webhooks);
	await expect(panel(page)).toContainText("https://hooks.example.com/demo");
	await expect(panel(page).getByRole("listitem")).toContainText(
		"task.status_changed",
	);
	await expect(panel(page)).toContainText(TEXTS.hooksSimulated[locale]);
	const ping = await api<{ error: { message: string } }>(
		page,
		"POST",
		`/webhooks/${made.body.webhook.id}/ping`,
		{},
	);
	expect(ping.status).toBe(422);
	expect(outside).toEqual([]);
});

test("the mail and GitHub settings say they are not available", async ({
	page,
}, testInfo) => {
	const { locale } = setup(testInfo);
	await visit(page);
	const { workspace } = await web(page);
	await page.goto("/admin/mail");
	await expect(page.getByRole("note")).toHaveText(TEXTS.mailPage[locale]);
	await page.goto(`/w/${workspace.slug}/settings/integrations/github`);
	await expect(page.getByRole("note")).toHaveText(TEXTS.githubPage[locale]);
});

test("Reset goes back to the sample data", async ({ page }, testInfo) => {
	const { locale } = setup(testInfo);
	await visit(page);
	const { project, tasks } = await web(page);
	const seeded = (await tasks()).length;
	await api(page, "POST", "/tasks", {
		projectId: project.id,
		title: "Not in the sample",
	});
	await expect(card(page, "Not in the sample")).toBeVisible();
	page.once("dialog", (dialog) => void dialog.accept());
	await open(page, locale, TEXTS.reset);
	await expect(page).not.toHaveURL(/\/p\/WEB\//);
	await openWebBoard(page);
	await expect(card(page, SEEDED)).toBeVisible();
	await expect(card(page, "Not in the sample")).toHaveCount(0);
	expect((await (await web(page)).tasks()).length).toBe(seeded);
});

test("the selector changes the language, and Reset brings that language's sample", async ({
	page,
}, testInfo) => {
	const { locale } = setup(testInfo);
	const other: Locale = locale === "es" ? "en" : "es";
	await visit(page);
	await bar(page, locale)
		.getByRole("combobox", { name: TEXTS.language[locale] })
		.selectOption(other);
	await expect(bar(page, other)).toContainText(TEXTS.lives[other]);
	await expect(
		page.getByRole("button", { name: dictionary(other)("tasks.new") }),
	).toBeVisible();
	page.once("dialog", (dialog) => void dialog.accept());
	await open(page, other, TEXTS.reset);
	await expect(page).not.toHaveURL(/\/p\/WEB\//);
	await openWebBoard(page);
	await expect(
		column(page, DEFAULT_STATUSES[other][0]?.name ?? ""),
	).toBeVisible();
});

test("at 390 px nothing scrolls sideways, with every panel open", async ({
	browserName,
	page,
}, testInfo) => {
	const { locale } = setup(testInfo);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/");
	await expect(bar(page, locale)).toBeVisible();
	const { workspace } = await web(page);
	await page.goto(`/w/${workspace.slug}/p/WEB/board`);
	await expect(card(page, SEEDED)).toBeVisible();
	// The document and `main` (the app's scroller) must both fit.
	const sideways = () =>
		page.evaluate(() => {
			const main = document.getElementById("main");
			return Math.max(
				document.documentElement.scrollWidth - window.innerWidth,
				main ? main.scrollWidth - main.clientWidth : 0,
			);
		});
	expect(await sideways()).toBeLessThanOrEqual(0);
	await shot(page, browserName, `${locale}-390-board`);
	for (const [name, texts, shown] of [
		["agent", TEXTS.agent, TEXTS.agentIntro],
		["mail", TEXTS.mail, TEXTS.mailEmpty],
		["webhooks", TEXTS.webhooks, TEXTS.hooksNone],
	] as const) {
		await open(page, locale, texts);
		await expect(panel(page)).toContainText(shown[locale]);
		expect(await sideways()).toBeLessThanOrEqual(0);
		await shot(page, browserName, `${locale}-390-${name}`);
		await open(page, locale, texts);
	}
});

test("the webhooks settings page says nothing is sent", async ({
	page,
}, testInfo) => {
	const { locale } = setup(testInfo);
	await visit(page);
	const { workspace } = await web(page);
	await page.goto(`/w/${workspace.slug}/settings/integrations/webhooks`);
	const note = page.getByRole("note").filter({
		hasText: TEXTS.hooksPage[locale],
	});
	await expect(note).toBeVisible();
	// It follows the app's own navigation: gone on the next page.
	await page
		.getByRole("link", { name: dictionary(locale)("integrations.export") })
		.click();
	await expect(note).toHaveCount(0);
});

test("the script runs once per copy, and says it is a script", async ({
	page,
}, testInfo) => {
	const { locale } = setup(testInfo);
	await page.setViewportSize({ width: 1440, height: 900 });
	await visit(page);
	const { tasks } = await web(page);
	await open(page, locale, TEXTS.agent);
	await expect(panel(page).getByRole("heading")).toHaveText(
		TEXTS.agentTitle[locale],
	);
	const run = panel(page).getByRole("button", {
		name: TEXTS.agentRun[locale],
	});
	await run.click();
	await expect(panel(page).getByRole("status")).toHaveText(
		TEXTS.agentDone[locale],
		{ timeout: 40_000 },
	);
	await expect(run).toHaveCount(0);
	await expect(panel(page)).toContainText(TEXTS.agentRan[locale]);
	await expect(
		panel(page).locator('li[data-from="assistant"] strong').first(),
	).toHaveText(TEXTS.assistant[locale]);
	const made = (await tasks()).length;

	await page.reload();
	await open(page, locale, TEXTS.agent);
	await run.click();
	await expect(panel(page).getByRole("status")).toHaveText(
		TEXTS.agentRan[locale],
	);
	await expect(panel(page).locator("li")).toHaveCount(0);
	expect((await tasks()).length).toBe(made);
});

test("a copy with no current cycle asks for Reset before calling anything", async ({
	page,
}, testInfo) => {
	const { locale } = setup(testInfo);
	await visit(page);
	const { project, tasks } = await web(page);
	const cycles = await api<{ id: string; state: string }[]>(
		page,
		"GET",
		`/projects/${project.id}/cycles`,
	);
	const current = cycles.body.find((c) => c.state === "active");
	await page.evaluate(
		async (id) =>
			void (await fetch(`/api/v1/cycles/${id}`, { method: "DELETE" })),
		current?.id,
	);
	const before = (await tasks()).length;
	await open(page, locale, TEXTS.agent);
	await panel(page)
		.getByRole("button", { name: TEXTS.agentRun[locale] })
		.click();
	await expect(panel(page).getByRole("status")).toHaveText(
		TEXTS.agentOld[locale],
	);
	await expect(panel(page).locator("li")).toHaveCount(0);
	expect((await tasks()).length).toBe(before);
});

test("at 390 px a card stays in sight while the script runs", async ({
	browserName,
	page,
}, testInfo) => {
	const { locale } = setup(testInfo);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/");
	await expect(bar(page, locale)).toBeVisible();
	await open(page, locale, TEXTS.agent);
	await panel(page)
		.getByRole("button", { name: TEXTS.agentRun[locale] })
		.click();
	await expect(panel(page).locator('li[data-from="person"]')).toBeVisible();
	const firstCard = page
		.locator("section[id^=column-] li[data-task-id]")
		.first();
	await expect
		.poll(async () => {
			const card = await firstCard.boundingBox();
			const sheet = await panel(page).boundingBox();
			return card && sheet ? card.y >= 0 && card.y + 60 < sheet.y : false;
		})
		.toBe(true);
	await shot(page, browserName, `${locale}-390-agent-running`);
});

test("Escape closes the panel from anywhere on the page", async ({
	page,
}, testInfo) => {
	const { locale } = setup(testInfo);
	await visit(page);
	await open(page, locale, TEXTS.mail);
	await page.getByRole("heading", { name: "Web", exact: true }).click();
	await page.keyboard.press("Escape");
	await expect(panel(page)).toHaveCount(0);
});
