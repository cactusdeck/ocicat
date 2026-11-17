import type { Locator, Page } from "@playwright/test";
import {
	ADMIN,
	type Api,
	callTool,
	connectMcp,
	dictionary,
	expect,
	expectNoSeriousViolations,
	openApi,
	openSession,
	signInAsAdmin,
	test,
} from "./support";

// Planning, the way a team meets it (plan 02): Ada turns cycles on, makes Cycle 1, plans it from
// the backlog (three tasks dragged, one with the keyboard), watches the progress climb, closes the
// cycle by hand and finds the unfinished tasks in Cycle 2 with their line in the history; then a
// milestone with tasks of two projects, the roadmap (timeline and table, at 360 px, with the
// keyboard) and an agent that reads and plans over MCP.
test.describe.configure({ mode: "serial" });

const PLAN = { name: "Planificación", key: "PLN" };
const OTHER = { name: "Planificación B", key: "PLO" };
const EPIC_TITLE = "Plataforma 2.0";
const MILESTONE = "Lanzamiento";
const TASKS = ["Tarea uno", "Tarea dos", "Tarea tres", "Tarea cuatro"];
const LEFT = ["Tarea cinco", "Tarea seis"];
const POINTS = 3;

let slug = "";
let planId = "";
let otherId = "";
let doneStatusId = "";
let epicRef = "";
const ids: Record<string, string> = {};
let milestoneTaskIds: string[] = [];
let admin: Api | undefined;

function setup(testInfo: { project: { metadata: unknown } }) {
	const locale = (testInfo.project.metadata as { locale: "es" | "en" }).locale;
	return { locale, t: dictionary(locale) };
}

/** A calendar day `offset` days from today, in this machine's time zone (the browser's too). */
function day(offset: number): string {
	const d = new Date();
	d.setDate(d.getDate() + offset);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const row = (page: Page, title: string) =>
	page.locator("li[data-task-id]").filter({ hasText: title });

/** Waits for the transitions to end, so a contrast check does not read a color halfway between two. */
const settled = (page: Page) =>
	page.evaluate(() =>
		Promise.allSettled(document.getAnimations().map((a) => a.finished)),
	);

/** Drags `source` onto the middle of `target` with the mouse, in small steps. */
async function drag(page: Page, source: Locator, target: Locator) {
	const from = await source.boundingBox();
	const to = await target.boundingBox();
	if (!from || !to) throw new Error("the elements are not on screen");
	await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
	await page.mouse.down();
	await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
		steps: 15,
	});
	await page.mouse.up();
}

test.beforeAll(async ({ playwright }, testInfo) => {
	const { locale } = setup(testInfo);
	admin = await openApi(playwright, String(testInfo.project.use.baseURL));
	const workspace = await signInAsAdmin(admin, locale);
	slug = workspace.slug;
	const plan = await admin.post<{
		id: string;
		statuses: { id: string; category: string }[];
	}>(`/workspaces/${slug}/projects`, PLAN);
	planId = plan.id;
	doneStatusId =
		plan.statuses.find((s) => s.category === "done")?.id ?? "missing";
	const other = await admin.post<{ id: string }>(
		`/workspaces/${slug}/projects`,
		OTHER,
	);
	otherId = other.id;
	// Created one after the other: the backlog follows the order of creation.
	for (const title of [...TASKS, ...LEFT]) {
		const made = await admin.post<{ id: string }>("/tasks", {
			projectId: planId,
			title,
			estimate: POINTS,
		});
		ids[title] = made.id;
	}
	const epic = await admin.post<{ id: string; ref: string }>("/tasks", {
		projectId: otherId,
		title: EPIC_TITLE,
		type: "epic",
		startDate: day(-10),
		dueDate: day(40),
	});
	epicRef = epic.ref;
	const epicTask = epic;
	for (const title of ["Pieza uno", "Pieza dos"]) {
		const made = await admin.post<{ id: string }>("/tasks", {
			projectId: otherId,
			title,
			epicId: epicTask.id,
			estimate: POINTS,
		});
		ids[title] = made.id;
	}
});

test.afterAll(async () => {
	await admin?.dispose();
});

test("a. Ada turns cycles on and makes Cycle 1", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	try {
		await page.goto(`/w/${slug}/p/${PLAN.key}/cycles`);
		await expect(page.getByText(t("cycles.off"))).toBeVisible();
		await page.getByRole("link", { name: t("cycles.off.enable") }).click();
		const enable = page.getByRole("checkbox", {
			name: t("cycles.settings.enabled"),
		});
		await expect(enable).not.toBeChecked();
		await expectNoSeriousViolations(page);
		await enable.click();
		await expect(enable).toBeChecked();

		await page
			.getByRole("navigation", { name: t("project.tabs.label") })
			.getByRole("link", { name: t("project.tabs.cycles") })
			.click();
		await expect(page.getByText(t("cycles.empty"))).toBeVisible();
		await page.getByRole("button", { name: t("cycles.new") }).click();
		const dialog = page.getByRole("dialog", { name: t("cycles.new") });
		await dialog.getByLabel(t("cycles.form.start")).fill(day(-2));
		await dialog.getByLabel(t("cycles.form.end")).fill(day(12));
		await dialog.getByRole("button", { name: t("cycles.form.create") }).click();
		const cycle = page.getByRole("listitem", {
			name: t("cycles.default", { number: 1 }),
		});
		await expect(cycle).toBeVisible();
		await expect(
			page.getByRole("heading", { name: t("cycles.section.active") }),
		).toBeVisible();
		await expectNoSeriousViolations(page);
	} finally {
		await context.close();
	}
});

test("b. Ada plans Cycle 1 from the backlog: three tasks dragged, one with the keyboard", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	try {
		await page.goto(`/w/${slug}/p/${PLAN.key}/backlog`);
		const rows = page.locator("li[data-task-id]");
		await expect(rows).toHaveCount(TASKS.length + LEFT.length);
		await expectNoSeriousViolations(page);
		const destination = page.locator("li[data-cycle-id]");
		await expect(destination).toHaveCount(1);

		// Reorder first, with the keyboard: the first task goes down one place and stays there.
		const live = page.locator('[aria-live="assertive"]');
		await row(page, TASKS[0] ?? "").focus();
		await page.keyboard.press("Space");
		await expect(live).toContainText(`${PLAN.key}-1`);
		// The sensor may not be listening yet: press again until the announcement names the place.
		await expect(async () => {
			await page.keyboard.press("ArrowDown");
			await expect(live).toContainText(
				t("backlog.dnd.over", { ref: `${PLAN.key}-1`, position: 2, total: 6 }),
				{ timeout: 600 },
			);
		}).toPass({ timeout: 10_000 });
		await page.keyboard.press("Space");
		await expect(rows.nth(1)).toContainText(TASKS[0] ?? "");
		await page.reload();
		await expect(rows.nth(0)).toContainText(TASKS[1] ?? "");
		await expect(rows.nth(1)).toContainText(TASKS[0] ?? "");

		for (const title of TASKS.slice(0, 3)) {
			await drag(page, row(page, title), destination);
			await expect(row(page, title)).toHaveCount(0);
		}
		// The fourth with the keyboard: lift, arrow to the cycles, drop.
		const fourth = TASKS[3] ?? "";
		await row(page, fourth).focus();
		await page.keyboard.press("Space");
		await expect(async () => {
			await page.keyboard.press("ArrowRight");
			await expect(live).toContainText("1", { timeout: 600 });
			await expect(live).toContainText(t("cycles.default", { number: 1 }), {
				timeout: 600,
			});
		}).toPass({ timeout: 10_000 });
		await page.keyboard.press("Space");
		await expect(row(page, fourth)).toHaveCount(0);
		await expect(rows).toHaveCount(LEFT.length);

		// The cycle says so, and so does the server after a reload.
		await expect(destination).toContainText(
			`${t("backlog.cycle.tasks", { count: 4 })} · ${t("backlog.cycle.points", { count: 4 * POINTS })}`,
		);
		await page.reload();
		await expect(rows).toHaveCount(LEFT.length);
		await expect(destination).toContainText(
			t("backlog.cycle.tasks", { count: 4 }),
		);
	} finally {
		await context.close();
	}
});

test("c. the progress of Cycle 1 climbs when a task is done", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	try {
		await page.goto(`/w/${slug}/p/${PLAN.key}/cycles/1`);
		const progress = (done: number, percent: number) =>
			t("cycles.progress", {
				done,
				total: 4,
				pointsDone: done * POINTS,
				pointsTotal: 4 * POINTS,
				percent,
			});
		await expect(page.getByText(progress(0, 0))).toBeVisible();
		await expect(page.locator("li[data-task-id]")).toHaveCount(4);
		await expectNoSeriousViolations(page);
		// The work is done elsewhere. The page may follow it live; if the live channel was not up yet
		// when it happened, a reload shows the same figures.
		await admin?.patch(`/tasks/${ids[TASKS[0] ?? ""]}`, {
			statusId: doneStatusId,
		});
		await expect(async () => {
			await page.reload();
			await expect(page.getByText(progress(1, 25))).toBeVisible({
				timeout: 4000,
			});
		}).toPass({ timeout: 20_000 });
	} finally {
		await context.close();
	}
});

test("d. Ada closes Cycle 1 by hand: the open tasks go to Cycle 2 and the history says so", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	try {
		const one = t("cycles.default", { number: 1 });
		const two = t("cycles.default", { number: 2 });
		await page.goto(`/w/${slug}/p/${PLAN.key}/cycles`);
		await page
			.getByRole("button", { name: t("cycles.closeOf", { name: one }) })
			.click();
		const dialog = page.getByRole("dialog", {
			name: t("cycles.close.title", { name: one }),
		});
		// Cycle 1 started two days ago and was planned for two weeks: it closes early, so the new
		// cycle starts today instead of when Cycle 1 would have ended.
		await expect(dialog).toContainText(
			t("cycles.close.toNewToday", {
				what: t("cycles.close.openTasks", { count: 3 }),
			}),
		);
		await dialog
			.getByRole("button", { name: t("cycles.close.confirm") })
			.click();

		// Cycle 2 was made by the close and is running now; Cycle 1 is closed with its summary line.
		await expect(page.getByRole("listitem", { name: two })).toBeVisible();
		await expect(
			page
				.locator("section")
				.filter({
					has: page.getByRole("heading", {
						name: t("cycles.section.active"),
					}),
				})
				.getByRole("listitem", { name: two }),
		).toBeVisible();
		const closed = page.getByRole("listitem", { name: one });
		await expect(closed).toContainText(
			t("cycles.summary", {
				done: 1,
				canceled: 0,
				carried: 3,
				pointsDone: POINTS,
				pointsTotal: 4 * POINTS,
			}),
		);
		await expect(
			page.getByRole("button", { name: t("cycles.closeOf", { name: one }) }),
		).toHaveCount(0);

		await page.getByRole("link", { name: two }).click();
		await expect(page.locator("li[data-task-id]")).toHaveCount(3);
		await expect(page.getByText(TASKS[1] ?? "").first()).toBeVisible();
		await expect(page.getByText(TASKS[0] ?? "")).toHaveCount(0);

		// The history of a carried task.
		await page.getByRole("link", { name: TASKS[1] ?? "" }).click();
		await expect(
			page.getByText(t("activity.cycleCarried", { actor: "", to: two }).trim()),
		).toBeVisible();
		await expectNoSeriousViolations(page);
	} finally {
		await context.close();
	}
});

test("e. a milestone with two tasks of two projects shows its progress", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	try {
		await page.goto(`/w/${slug}/milestones`);
		await expect(page.getByText(t("milestones.empty"))).toBeVisible();
		await page.getByRole("button", { name: t("milestones.new") }).click();
		const dialog = page.getByRole("dialog", { name: t("milestones.new") });
		await dialog.getByLabel(t("milestones.form.name")).fill(MILESTONE);
		await dialog.getByLabel(t("milestones.form.target")).fill(day(20));
		await dialog
			.getByRole("button", { name: t("milestones.form.create") })
			.click();
		const item = page.getByRole("listitem", { name: MILESTONE });
		await expect(item).toBeVisible();

		// One task of each project; the one of the first is done.
		const milestone = (
			await admin?.get<{ id: string; name: string }[]>(
				`/workspaces/${slug}/milestones`,
			)
		)?.find((m) => m.name === MILESTONE);
		if (!milestone) throw new Error("the milestone was not created");
		milestoneTaskIds = [ids[TASKS[0] ?? ""] ?? "", ids["Pieza uno"] ?? ""];
		for (const id of milestoneTaskIds)
			await admin?.patch(`/tasks/${id}`, { milestoneId: milestone.id });
		await page.reload();
		await expect(item).toContainText(
			t("cycles.progress", {
				done: 1,
				total: 2,
				pointsDone: POINTS,
				pointsTotal: 2 * POINTS,
				percent: 50,
			}),
		);
		await expectNoSeriousViolations(page);

		// One click on the name: the workspace's tasks narrowed to the milestone.
		await item.getByRole("link", { name: MILESTONE }).click();
		await expect(page).toHaveURL(/\/tasks\?.*f=milestone/);
		await expect(page.locator("li[data-task-id]")).toHaveCount(2);
		await expect(page.getByText("Pieza uno")).toBeVisible();
		await expect(page.getByText(TASKS[0] ?? "")).toBeVisible();
	} finally {
		await context.close();
	}
});

test("f. the roadmap shows the epic and the milestone, as a table too, at 360 px and with the keyboard", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	try {
		await page.goto(`/w/${slug}/roadmap`);
		await expect(
			page.getByRole("heading", { name: t("roadmap.title"), level: 1 }),
		).toBeVisible();
		const timeline = page.getByRole("button", {
			name: t("roadmap.view.timeline"),
		});
		await expect(timeline).toHaveAttribute("aria-pressed", "true");
		const bar = page.locator('a[data-kind="epic"]');
		const diamond = page.locator('a[data-kind="milestone"]');
		await expect(bar).toHaveCount(1);
		await expect(bar).toHaveAttribute("aria-label", new RegExp(epicRef));
		await expect(diamond).toHaveCount(1);
		await expect(diamond).toHaveAttribute(
			"aria-label",
			new RegExp(`${MILESTONE}.*50\\s?%`),
		);
		await expectNoSeriousViolations(page);

		// The table says the same.
		await page.getByRole("button", { name: t("roadmap.view.table") }).click();
		const table = page.getByRole("table", { name: t("roadmap.title") });
		await expect(
			table.getByRole("row", { name: new RegExp(MILESTONE) }),
		).toContainText(t("roadmap.percent", { percent: 50 }));
		const epicRow = table.getByRole("row", { name: new RegExp(EPIC_TITLE) });
		await expect(epicRow).toContainText(t("roadmap.type.epic"));
		await expect(epicRow).toContainText(OTHER.name);
		await settled(page);
		await expectNoSeriousViolations(page);
		await page
			.getByRole("button", { name: t("roadmap.view.timeline") })
			.click();
		await expect(bar).toBeVisible();

		// At 360 px the page does not scroll sideways; the timeline scrolls inside its box.
		await page.setViewportSize({ width: 360, height: 800 });
		await expect(bar).toBeAttached();
		const widths = await page.evaluate(() => {
			const box = document.querySelector<HTMLElement>(
				'[role="region"][tabindex="0"]',
			);
			return {
				page: document.documentElement.scrollWidth,
				viewport: document.documentElement.clientWidth,
				box: box?.scrollWidth ?? 0,
				boxVisible: box?.clientWidth ?? 0,
			};
		});
		expect(widths.page, "the page scrolls sideways").toBeLessThanOrEqual(
			widths.viewport,
		);
		expect(widths.box, "the timeline scrolls in its box").toBeGreaterThan(
			widths.boxVisible,
		);
		await settled(page);
		await expectNoSeriousViolations(page);

		// Keyboard: Tab reaches the bar and the diamond; Enter on the diamond opens the filtered list.
		const kinds = new Set<string>();
		await page
			.getByRole("region", { name: t("roadmap.view.timeline") })
			.focus();
		for (let i = 0; i < 25 && kinds.size < 2; i++) {
			await page.keyboard.press("Tab");
			const kind = await page.evaluate(
				() => document.activeElement?.getAttribute("data-kind") ?? "",
			);
			if (kind) kinds.add(kind);
		}
		expect([...kinds].sort()).toEqual(["epic", "milestone"]);
		await diamond.focus();
		await expect(diamond).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(/\/tasks\?.*f=milestone/);
		await expect(page.locator("li[data-task-id]")).toHaveCount(2);
	} finally {
		await context.close();
	}
});

test("g. an agent reads and plans the cycle over MCP", async ({
	playwright,
}, testInfo) => {
	const origin = String(testInfo.project.use.baseURL);
	const rest = await openApi(playwright, origin);
	try {
		await signInAsAdmin(rest, setup(testInfo).locale);
		const [{ id: workspaceId } = { id: "" }] =
			await rest.get<{ id: string }[]>("/workspaces");
		const created = await rest.post<{ token: string }>(
			`/workspaces/${slug}/tokens`,
			{
				workspaceId,
				name: "Agente de planificación",
				scope: "write",
				projectIds: null,
				expiresInDays: 7,
			},
		);
		const agent = await connectMcp(origin, created.token);
		try {
			const { tools } = await agent.listTools();
			const names = tools.map((tool) => tool.name);
			expect(names).toEqual(
				expect.arrayContaining([
					"get_cycle",
					"create_cycle",
					"update_cycle",
					"create_milestone",
					"update_milestone",
				]),
			);
			const { prompts } = await agent.listPrompts();
			expect(prompts.map((p) => p.name)).toContain("plan-cycle");
			const prompt = await agent.getPrompt({
				name: "plan-cycle",
				arguments: { project: PLAN.key },
			});
			expect(JSON.stringify(prompt.messages)).toContain(PLAN.key);

			const read = await callTool(agent, "get_cycle", {
				project: PLAN.key,
				cycle: "2",
			});
			expect(read.ok, read.text).toBe(true);
			for (const title of TASKS.slice(1)) expect(read.text).toContain(title);
			expect(read.text).not.toContain(TASKS[0] ?? "");

			// The agent plans: a third cycle after the second, seen by Ada on the Cycles tab.
			const made = await callTool(agent, "create_cycle", {
				project: PLAN.key,
				name: "Sprint del agente",
			});
			expect(made.ok, made.text).toBe(true);
		} finally {
			await agent.close();
		}
	} finally {
		await rest.dispose();
	}
});
