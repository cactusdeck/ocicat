import { resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { DEFAULT_STATUSES } from "../packages/shared/src/schemas/status";
import {
	ADMIN,
	type Api,
	day,
	dictionary,
	drag,
	ensurePerson,
	expect,
	expectNoSeriousViolations,
	MEMBER,
	openApi,
	openSession,
	PASSWORD,
	settled,
	signInAsAdmin,
	test,
} from "./support";

// The board and the timeline of plan 03 of E2, the way a team meets them: Ada sets a WIP limit of 2
// and is warned when the third card lands; she turns on lanes by person and moves a card to Beto's
// lane and another column in one gesture (mouse and keyboard); on the workspace's board a card
// dropped on a category takes that category's status; on the timeline she drags a bar, changes an
// end with the keyboard and adds a dependency that is drawn broken; the board gets an image
// behind it that a person without access cannot fetch; and the compact density. Every screen is
// checked with axe (the project matrix runs light and dark), the timeline and the board with a
// background at 360 px too.
// Each test walks a whole screen with several axe passes: more than the default 30 s under load.
test.describe.configure({ mode: "serial", timeout: 90_000 });

const FLOW = { name: "Flow", key: "FLJ" };
const DATES = { name: "Deadlines", key: "PLZ" };
const EPIC = "The flow epic";
const OUTSIDER = { name: "Olga Ortiz", email: "olga@example.com" };
const PICTURE = resolve(__dirname, "fixtures/logo.png");

let slug = "";
let betoId = "";
let flowId = "";
let datesId = "";
let flowStatusIds: string[] = [];
const ids: Record<string, string> = {};
const refs: Record<string, string> = {};
let admin: Api | undefined;

type Locale = "es" | "en";
function setup(testInfo: { project: { metadata: unknown } }) {
	const locale = (testInfo.project.metadata as { locale: Locale }).locale;
	return {
		locale,
		t: dictionary(locale),
		names: DEFAULT_STATUSES[locale].map((s) => s.name),
	};
}

/** The card of a task, never the copy that follows the pointer while dragging. */
const card = (scope: Page | Locator, title: string) =>
	scope
		.locator("li[data-task-id]:not([data-overlay])")
		.filter({ hasText: title });

/**
 * Every drawn row of the list measures `px` in the browser (the first one and those with a line
 * above alike), and they are an editor's rows: each carries its "Mover" button. Measured until
 * the list has settled: the first rows show before the rest of what they draw has loaded (a
 * loaded machine measured a row at 34 px before the list settled).
 */
async function expectRowsOf(page: Page, px: number) {
	const rows = page.locator("li[data-task-id]");
	await expect(rows.first()).toBeVisible();
	await expect(rows.first().locator("[data-move-trigger]")).toBeVisible();
	const heights = () =>
		rows.evaluateAll((els) =>
			els.slice(0, 6).map((el) => el.getBoundingClientRect().height),
		);
	expect((await heights()).length).toBeGreaterThan(1);
	await expect
		.poll(async () => (await heights()).filter((h) => h !== px))
		.toEqual([]);
}

/** The page does not scroll sideways at the current width. */
async function expectNoSidewaysScroll(page: Page) {
	// `main` is the app's scroller: the document alone never overflows, so it is checked too.
	const widths = await page.evaluate(() => {
		const main = document.getElementById("main");
		return {
			page: document.documentElement.scrollWidth,
			viewport: document.documentElement.clientWidth,
			main: main?.scrollWidth ?? 0,
			mainVisible: main?.clientWidth ?? 0,
		};
	});
	expect(widths.page, "the page scrolls sideways").toBeLessThanOrEqual(
		widths.viewport,
	);
	expect(widths.main, "the main area scrolls sideways").toBeLessThanOrEqual(
		widths.mainVisible,
	);
}

interface TaskState {
	statusId: string;
	primaryAssigneeId: string | null;
	startDate: string | null;
	dueDate: string | null;
}

/** The task as the server has it now. */
function task(id: string): Promise<TaskState> {
	if (!admin) throw new Error("the API is not open");
	return admin.get<TaskState>(`/tasks/${id}`);
}

test.beforeAll(async ({ playwright }, testInfo) => {
	const { locale } = setup(testInfo);
	admin = await openApi(playwright, String(testInfo.project.use.baseURL));
	const workspace = await signInAsAdmin(admin, locale);
	slug = workspace.slug;
	const me = await admin.get<{ user: { id: string } }>("/auth/me");
	const ada = me.user.id;
	betoId = await ensurePerson(
		admin,
		playwright,
		slug,
		MEMBER,
		"member",
		locale,
	);
	// A guest of the workspace that was given no project: an outsider to every board.
	await ensurePerson(admin, playwright, slug, OUTSIDER, "guest", locale);

	const flow = await admin.post<{ id: string; statuses: { id: string }[] }>(
		`/workspaces/${slug}/projects`,
		FLOW,
	);
	flowId = flow.id;
	flowStatusIds = flow.statuses.map((s) => s.id);
	const make = async (
		title: string,
		body: Record<string, unknown>,
		projectId = flowId,
	) => {
		const made = await admin?.post<{ id: string; ref: string }>("/tasks", {
			projectId,
			title,
			...body,
		});
		if (!made) throw new Error("no API");
		ids[title] = made.id;
		refs[title] = made.ref;
		return made;
	};
	// Statuses: 0 to do, 1 in progress, 2 in review, 3 done, 4 canceled.
	const epic = await make(EPIC, { type: "epic", statusId: flowStatusIds[0] });
	await make("Flow one", { statusId: flowStatusIds[1], assigneeIds: [ada] });
	await make("Flow two", { statusId: flowStatusIds[1], assigneeIds: [ada] });
	await make("Flow three", { statusId: flowStatusIds[0], assigneeIds: [ada] });
	await make("Flow four", {
		statusId: flowStatusIds[0],
		assigneeIds: [ada],
	});
	await make("Flow five", { statusId: flowStatusIds[0], assigneeIds: [ada] });
	await make("Flow six", {
		statusId: flowStatusIds[0],
		assigneeIds: [betoId],
		epicId: epic.id,
	});

	const dates = await admin.post<{ id: string }>(
		`/workspaces/${slug}/projects`,
		DATES,
	);
	datesId = dates.id;
	await make("Plazo base", { startDate: day(0), dueDate: day(5) }, datesId);
	await make("Deadline next", { startDate: day(2), dueDate: day(4) }, datesId);
	await make("Deadline free", { startDate: day(1), dueDate: day(3) }, datesId);
});

test.afterAll(async () => {
	await admin?.dispose();
});

test("a. a WIP limit of 2: the third card dropped in the column is let in, with a warning", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t, names } = setup(testInfo);
	const doing = names[1] ?? "";
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	try {
		await page.goto(`/w/${slug}/p/${FLOW.key}/settings/statuses`);
		const limit = page.getByLabel(t("statuses.wipOf", { name: doing }));
		await expect(limit).toHaveValue("");
		await expectNoSeriousViolations(page);
		await limit.fill("2");
		await limit.press("Enter");
		await expect
			.poll(async () => {
				const statuses = await admin?.get<
					{ id: string; wipLimit: number | null }[]
				>(`/projects/${flowId}/statuses`);
				return statuses?.find((s) => s.id === flowStatusIds[1])?.wipLimit;
			})
			.toBe(2);

		await page
			.getByRole("navigation", { name: t("project.tabs.label") })
			.getByRole("link", { name: t("project.tabs.board") })
			.click();
		const column = page.locator(`#column-${flowStatusIds[1]}`);
		await expect(
			column.getByRole("img", {
				name: t("board.wip.label", { count: 2, limit: 2 }),
			}),
		).toBeVisible();
		await expect(card(column, "Flow one")).toBeVisible();
		await expectNoSeriousViolations(page);

		await drag(page, card(page, "Flow three"), card(column, "Flow one"));
		await expect(card(column, "Flow three")).toBeVisible();
		await expect(
			page.getByText(
				t("board.wipExceeded", { status: doing, count: 3, limit: 2 }),
				{ exact: true },
			),
		).toBeVisible();
		await expect(
			column.getByRole("img", {
				name: t("board.wip.labelOver", { count: 3, limit: 2 }),
			}),
		).toBeVisible();
		await expect(column).toContainText(t("board.wip.over"));
		// Warned, never blocked: the server has it there.
		await expect
			.poll(async () => (await task(ids["Flow three"] ?? "")).statusId)
			.toBe(flowStatusIds[1]);
		await settled(page);
		await expectNoSeriousViolations(page);
	} finally {
		await context.close();
	}
});

test("b. lanes by person: a card goes to Beto's lane and another column in one gesture, with the mouse and with the keyboard", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t, names } = setup(testInfo);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	try {
		// Wide enough for the five columns, so both ends of a drag are on screen.
		await page.setViewportSize({ width: 1700, height: 1000 });
		await page.goto(`/w/${slug}/p/${FLOW.key}/board`);
		await expect(card(page, "Flow four")).toBeVisible();
		await page.getByRole("button", { name: t("view.options") }).click();
		await page
			.getByRole("menuitemcheckbox", { name: t("view.lanes.assignee") })
			.click();
		await expect(page).toHaveURL(/[?&]lanes=assignee/);
		const lanes = page.locator("section[data-lanes] [data-lane] h3");
		await expect(lanes.first()).toContainText(ADMIN.name);
		await expect(lanes.nth(1)).toContainText(MEMBER.name);
		await expectNoSeriousViolations(page);

		const cell = (status: number, lane: string) =>
			page.getByRole("group", {
				name: t("board.lanes.cell", { status: names[status] ?? "", lane }),
			});
		await expect(card(cell(0, ADMIN.name), "Flow four")).toBeVisible();

		// The mouse: from Ada's "to do" to Beto's "in review".
		await drag(page, card(page, "Flow four"), cell(2, MEMBER.name));
		await expect(card(cell(2, MEMBER.name), "Flow four")).toBeVisible();
		await expect
			.poll(async () => {
				const now = await task(ids["Flow four"] ?? "");
				return [now.primaryAssigneeId, now.statusId];
			})
			.toEqual([betoId, flowStatusIds[2]]);

		// The keyboard: lift, ↓ to Beto's lane, → to the next column, drop.
		const live = page.locator("[aria-live=assertive]");
		const ref = refs["Flow five"] ?? "";
		await card(page, "Flow five").focus();
		await page.keyboard.press("Space");
		await expect(live).toContainText(ref);
		const below = t("board.lanes.cell", {
			status: names[0] ?? "",
			lane: MEMBER.name,
		});
		await expect(async () => {
			await page.keyboard.press("ArrowDown");
			await expect(live).toContainText(below, { timeout: 600 });
		}).toPass({ timeout: 10_000 });
		const target = t("board.lanes.cell", {
			status: names[1] ?? "",
			lane: MEMBER.name,
		});
		await expect(async () => {
			await page.keyboard.press("ArrowRight");
			await expect(live).toContainText(target, { timeout: 600 });
		}).toPass({ timeout: 10_000 });
		await page.keyboard.press("Space");
		await expect(card(cell(1, MEMBER.name), "Flow five")).toBeVisible();
		await expect
			.poll(async () => {
				const now = await task(ids["Flow five"] ?? "");
				return [now.primaryAssigneeId, now.statusId];
			})
			.toEqual([betoId, flowStatusIds[1]]);

		// After a reload the cards are where they were left.
		await page.reload();
		await expect(card(cell(2, MEMBER.name), "Flow four")).toBeVisible();
		await expect(card(cell(1, MEMBER.name), "Flow five")).toBeVisible();
		await settled(page);
		await expectNoSeriousViolations(page);
	} finally {
		await context.close();
	}
});

test("c. the workspace's board: a card dropped on a category takes its project's first status there", async ({
	browser,
	playwright,
}, testInfo) => {
	const { names } = setup(testInfo);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	try {
		// Only this file's tasks, whatever the other specs left in the workspace.
		await page.goto(`/w/${slug}/tasks/board?q=Flow`);
		const unstarted = page.locator("#column-unstarted");
		const done = page.locator("#column-done");
		await expect(card(unstarted, "Flow six")).toBeVisible();
		await expect(card(page, "Flow one")).toBeVisible();
		// Each card names its project.
		await expect(card(unstarted, "Flow six")).toContainText(FLOW.name);
		await expectNoSeriousViolations(page);

		await drag(page, card(unstarted, "Flow six"), done);
		await expect(card(done, "Flow six")).toBeVisible();
		// The status its project has first in "done", by position.
		await expect(card(done, "Flow six")).toContainText(names[3] ?? "");
		await expect
			.poll(async () => (await task(ids["Flow six"] ?? "")).statusId)
			.toBe(flowStatusIds[3]);
		await page.reload();
		await expect(card(done, "Flow six")).toBeVisible();
		await settled(page);
		await expectNoSeriousViolations(page);
	} finally {
		await context.close();
	}
});

test("d. the timeline: a bar dragged, an end moved with the keyboard, a dependency drawn broken; at 360 px too", async ({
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
		await page.goto(`/w/${slug}/p/${DATES.key}/board`);
		await page
			.getByRole("navigation", { name: t("project.tabs.label") })
			.getByRole("link", { name: t("project.tabs.timeline") })
			.click();
		await expect(page).toHaveURL(new RegExp(`/p/${DATES.key}/timeline`));
		const bar = (title: string) =>
			page.locator(`[data-bar="${ids[title] ?? ""}"]`);
		await expect(bar("Deadline free")).toBeVisible();
		await expectNoSeriousViolations(page);

		// Dragged two days later with the mouse: both dates move (week zoom, 32 px a day).
		const box = await bar("Deadline free").boundingBox();
		if (!box) throw new Error("the bar is not on screen");
		const y = box.y + box.height / 2;
		const x = box.x + box.width / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x + 2 * 32, y, { steps: 10 });
		await page.mouse.up();
		await expect
			.poll(async () => {
				const now = await task(ids["Deadline free"] ?? "");
				return [now.startDate, now.dueDate];
			})
			.toEqual([day(3), day(5)]);

		// The end one day later with the keyboard; the change is said, then saved.
		const next = bar("Deadline next");
		await next.focus();
		await page.keyboard.press("Shift+ArrowRight");
		await expect(page.locator("#ocicat-live")).toContainText(
			refs["Deadline next"] ?? "",
		);
		await expect
			.poll(async () => {
				const now = await task(ids["Deadline next"] ?? "");
				return [now.startDate, now.dueDate];
			})
			.toEqual([day(2), day(5)]);

		// "Plazo base" blocks "Deadline next", which starts before it ends: a broken arrow.
		const from = refs["Plazo base"] ?? "";
		const to = refs["Deadline next"] ?? "";
		await page
			.getByRole("button", { name: t("timeline.actions", { ref: from }) })
			.click();
		await page
			.getByRole("menuitem", { name: t("timeline.addDependency") })
			.click();
		const dialog = page.getByRole("dialog", {
			name: t("timeline.dependency.title", { ref: from }),
		});
		const picker = dialog.getByRole("textbox", {
			name: t("timeline.dependency.pick"),
		});
		await picker.fill(to);
		await picker.press("Enter");
		await expect(dialog).toHaveCount(0);
		const arrow = page.locator("[data-dependency]");
		await expect(arrow).toHaveCount(1);
		await expect(arrow).toHaveAttribute("data-broken", "true");
		await expect(
			page.getByRole("list", { name: t("timeline.dependencies") }),
		).toContainText(t("timeline.dependency.broken", { from, to }));
		await settled(page);
		await expectNoSeriousViolations(page);

		// At 360 px the page does not scroll sideways; the timeline scrolls inside its box.
		await page.setViewportSize({ width: 360, height: 800 });
		await expect(bar("Plazo base")).toBeAttached();
		await expectNoSidewaysScroll(page);
		const region = page.getByRole("region", { name: t("timeline.title") });
		const inner = await region.evaluate((el) => ({
			scroll: el.scrollWidth,
			visible: el.clientWidth,
		}));
		expect(inner.scroll, "the timeline scrolls in its box").toBeGreaterThan(
			inner.visible,
		);
		await settled(page);
		await expectNoSeriousViolations(page);
	} finally {
		await context.close();
	}
});

test("e. an image behind the board: it loads with the session, an outsider gets 404; at 360 px too", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const baseURL = String(testInfo.project.use.baseURL);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	try {
		await page.goto(`/w/${slug}/p/${FLOW.key}/settings`);
		await expect(page.locator("[data-board-preview]")).toHaveAttribute(
			"data-board-preview",
			"none",
		);
		await page.getByLabel(t("boardBackground.image")).setInputFiles(PICTURE);
		await expect(
			page.getByText(t("boardBackground.saved"), { exact: true }),
		).toBeVisible();
		await expect(page.locator("[data-board-preview]")).toHaveAttribute(
			"data-board-preview",
			"image",
		);
		await settled(page);
		await expectNoSeriousViolations(page);

		await page
			.getByRole("navigation", { name: t("project.tabs.label") })
			.getByRole("link", { name: t("project.tabs.board") })
			.click();
		const backdrop = page.locator("[data-board-background='image']");
		await expect(backdrop).toBeVisible();
		await expect(card(page, "Flow one")).toBeVisible();
		// The board points at the private address, and the browser loads it with the cookie.
		const image = await backdrop.evaluate(
			(el) => getComputedStyle(el).backgroundImage,
		);
		const path = /url\("?([^")]+)"?\)/.exec(image)?.[1] ?? "";
		expect(path).toContain(`/api/v1/projects/${flowId}/background`);
		const decoded = await page.evaluate(
			(src) =>
				new Promise<number>((done) => {
					const img = new Image();
					img.onload = () => done(img.naturalWidth);
					img.onerror = () => done(0);
					img.src = src;
				}),
			path,
		);
		expect(decoded, "the picture loads in the page").toBeGreaterThan(0);
		const own = await page.request.get(path);
		expect(own.status()).toBe(200);
		expect(own.headers()["content-type"]).toBe("image/png");
		expect(own.headers()["cache-control"]).toBe("private, max-age=86400");
		await settled(page);
		await expectNoSeriousViolations(page);

		// Someone signed in who cannot read the project: the same 404 as a project that does not exist.
		const outsider = await openApi(playwright, baseURL);
		try {
			await outsider.post("/auth/login", {
				email: OUTSIDER.email,
				password: PASSWORD,
			});
			const theirs = await outsider.request.get(path);
			expect(theirs.status()).toBe(404);
			const missing = await outsider.request.get(
				"/api/v1/projects/no-such-project/background",
			);
			expect(missing.status()).toBe(404);
			expect(
				((await theirs.json()) as { error: { code: string } }).error.code,
			).toBe(
				((await missing.json()) as { error: { code: string } }).error.code,
			);
		} finally {
			await outsider.dispose();
		}
		// And nobody signed in gets nothing either.
		const anonymous = await playwright.request.newContext({ baseURL });
		try {
			expect((await anonymous.get(path)).status()).toBe(401);
		} finally {
			await anonymous.dispose();
		}

		// At 360 px: the page does not scroll sideways, the board scrolls in its own box.
		await page.setViewportSize({ width: 360, height: 800 });
		await expect(backdrop).toBeVisible();
		await expectNoSidewaysScroll(page);
		await settled(page);
		await expectNoSeriousViolations(page);
	} finally {
		await context.close();
	}
});

test("f. the compact density: shorter cards without the epic's name, 32 px rows (40 px comfortable), kept in the profile", async ({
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
		await page.goto(`/w/${slug}/p/${FLOW.key}/board`);
		const withEpic = card(page, "Flow six");
		await expect(withEpic).toContainText(EPIC);
		const comfortable = (await card(page, "Flow one").boundingBox())?.height;
		expect(comfortable).toBeGreaterThan(0);

		// Comfortable list rows are 40 px, the ones with the "Mover" button of an editor included.
		await page.goto(`/w/${slug}/p/${FLOW.key}/list`);
		await expectRowsOf(page, 40);

		await page.goto("/settings/profile");
		await page.getByRole("combobox", { name: t("profile.density") }).click();
		await page
			.getByRole("option", { name: t("density.compact"), exact: true })
			.click();
		await expect(page.locator("html")).toHaveAttribute(
			"data-density",
			"compact",
		);
		await expectNoSeriousViolations(page);

		await page.goto(`/w/${slug}/p/${FLOW.key}/board`);
		await expect(card(page, "Flow one")).toBeVisible();
		await expect(withEpic).toBeVisible();
		await expect(withEpic).not.toContainText(EPIC);
		const compact = (await card(page, "Flow one").boundingBox())?.height;
		expect(compact).toBeLessThan(comfortable ?? 0);
		await settled(page);
		await expectNoSeriousViolations(page);

		// The list's rows are 32 px high; a reload keeps the choice (it lives in the profile).
		await page.goto(`/w/${slug}/p/${FLOW.key}/list`);
		await page.reload();
		await expect(page.locator("html")).toHaveAttribute(
			"data-density",
			"compact",
		);
		await expectRowsOf(page, 32);
		await expectNoSeriousViolations(page);
	} finally {
		await context.close();
		// Ada's profile is left as it was found: comfortable.
		await admin?.patch("/auth/me", { density: "comfortable" });
	}
});

test("g. the full content width: a project page grows past 960 px, kept in the profile", async ({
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
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/w/${slug}/p/${FLOW.key}/board`);
		const column = page.locator('#main [data-page="project"]');
		await expect(card(page, "Flow one")).toBeVisible();
		// Contained is today's look: a column of 960 px (its padding included).
		expect((await column.boundingBox())?.width).toBeLessThanOrEqual(960);

		await page.goto("/settings/profile");
		await page
			.getByRole("combobox", { name: t("profile.contentWidth") })
			.click();
		await page
			.getByRole("option", { name: t("contentWidth.full"), exact: true })
			.click();
		await expect(page.locator("html")).toHaveAttribute(
			"data-content-width",
			"full",
		);
		await expectNoSeriousViolations(page);

		await page.goto(`/w/${slug}/p/${FLOW.key}/board`);
		await expect(card(page, "Flow one")).toBeVisible();
		// A reload keeps the choice (it lives in the profile); the column now fills the space
		// to the right of the 240 px sidebar.
		await page.reload();
		await expect(page.locator("html")).toHaveAttribute(
			"data-content-width",
			"full",
		);
		await expect(card(page, "Flow one")).toBeVisible();
		expect((await column.boundingBox())?.width).toBeGreaterThan(960);
		await expectNoSidewaysScroll(page);
		await settled(page);
		await expectNoSeriousViolations(page);
	} finally {
		await context.close();
		// Ada's profile is left as it was found: contained.
		await admin?.patch("/auth/me", { contentWidth: "contained" });
	}
});
