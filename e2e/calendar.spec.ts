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
	PASSWORD,
	signInAsAdmin,
	test,
} from "./support";

// The project calendar against the real server: a card dragged with the mouse to another day,
// a due date changed from the card's menu with the keyboard (the start follows), the months
// around, the week's first day from the appearance, and the history's Undo bringing a date back.
// Its own project (key CAL) in a fixed month far from today (March 2031), so the dates never
// depend on the day the run happens; the appearance it changes is put back.
test.describe.configure({ mode: "serial" });
// No trace: a failed run would keep the agent's token (its Authorization header and the answer
// that created it) in test-results/, like the license key in license.spec.ts. Playwright takes
// the option per file only, so the whole file goes without.
test.use({ trace: "off" });

const MONTH = "2031-03";
// March 2031 starts on a Saturday: the six weeks shown depend on the week's first day.
const FIRST_DAY = {
	monday: "2031-02-24",
	sunday: "2031-02-23",
	saturday: "2031-03-01",
};

let slug = "";
let projectId = "";
/** A: due on the 10th, no start. B: from the 11th to the 12th. C: due on 2 April. */
const refs = { a: "", b: "", c: "" };
const ids = { a: "", b: "", c: "" };
const TITLES = {
	a: "Review the contract",
	b: "Prepare the delivery",
	c: "Close the quarter",
};

function setup(testInfo: { project: { metadata: unknown } }) {
	const { locale } = testInfo.project.metadata as { locale: "es" | "en" };
	const t = dictionary(locale);
	const utc = (day: string, options: Intl.DateTimeFormatOptions) =>
		new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(
			new Date(`${day}T00:00:00Z`),
		);
	return {
		locale,
		t,
		/** "marzo de 2031", as the page's heading reads. */
		monthName: (month: string) =>
			utc(`${month}-01`, { month: "long", year: "numeric" }),
		/** "7 de marzo", as the page names a day. */
		dayName: (day: string) => utc(day, { day: "numeric", month: "long" }),
	};
}

/** Errors the page writes to its console, and what it throws. */
function watchConsole(page: Page): string[] {
	const errors: string[] = [];
	page.on("console", (message) => {
		if (message.type() === "error") errors.push(message.text());
	});
	page.on("pageerror", (error) => errors.push(error.message));
	return errors;
}

const cell = (page: Page, day: string) => page.locator(`td[data-day="${day}"]`);
const card = (page: Page, day: string, id: string) =>
	cell(page, day).locator(`li[data-card="${id}"]`);

async function dueOf(api: Api, id: string) {
	const task = await api.get<{
		dueDate: string | null;
		startDate: string | null;
	}>(`/tasks/${id}`);
	return { due: task.dueDate, start: task.startDate };
}

/** Drags the card `source` (pressed on its middle) onto the middle of `target`, in small steps. */
async function dragCard(page: Page, source: Locator, target: Locator) {
	const from = await source.boundingBox();
	const to = await target.boundingBox();
	if (!from || !to) throw new Error("the card or the day is not on screen");
	await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
	await page.mouse.down();
	await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
		steps: 15,
	});
	await page.mouse.up();
}

/** Sets the installation's first day of the week (0 Sunday, 1 Monday, 6 Saturday). */
async function weekStartsOn(api: Api, value: 0 | 1 | 6) {
	await api.patch("/admin/appearance", { weekStartsOn: value });
}

test.beforeAll(async ({ playwright }, testInfo) => {
	const { locale } = setup(testInfo);
	const admin = await openApi(playwright, String(testInfo.project.use.baseURL));
	try {
		const workspace = await signInAsAdmin(admin, locale);
		slug = workspace.slug;
		const project = await admin.post<{
			id: string;
			statuses: { id: string }[];
		}>(`/workspaces/${slug}/projects`, {
			name: "Delivery agenda",
			key: "CAL",
		});
		projectId = project.id;
		const make = (title: string, dates: Record<string, string>) =>
			admin.post<{ id: string; ref: string }>("/tasks", {
				projectId,
				title,
				statusId: project.statuses[0]?.id,
				...dates,
			});
		const a = await make(TITLES.a, { dueDate: `${MONTH}-10` });
		const b = await make(TITLES.b, {
			startDate: `${MONTH}-11`,
			dueDate: `${MONTH}-12`,
		});
		const c = await make(TITLES.c, { dueDate: "2031-04-02" });
		Object.assign(refs, { a: a.ref, b: b.ref, c: c.ref });
		Object.assign(ids, { a: a.id, b: b.id, c: c.id });
	} finally {
		await admin.dispose();
	}
});

test("the month by due date: the weeks around, the months before and after, and today", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t, monthName } = setup(testInfo);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	const errors = watchConsole(page);
	try {
		await page.goto(`/w/${slug}/p/CAL/list`);
		await page
			.getByRole("link", { name: t("project.tabs.calendar"), exact: true })
			.click();
		await expect(page).toHaveURL(/\/p\/CAL\/calendar/);
		await page.goto(`/w/${slug}/p/CAL/calendar?month=${MONTH}`);
		const heading = page.locator("[data-calendar-month]");
		await expect(heading).toHaveText(monthName(MONTH));
		await expect(page.locator("td[data-day]")).toHaveCount(42);
		await expect(card(page, `${MONTH}-10`, ids.a)).toBeVisible();
		await expect(card(page, `${MONTH}-12`, ids.b)).toBeVisible();
		// 2 April is in the last week drawn: a day of the next month, with its card.
		await expect(cell(page, "2031-04-02")).toHaveAttribute(
			"data-outside",
			"true",
		);
		await expect(card(page, "2031-04-02", ids.c)).toBeVisible();
		await expectNoSeriousViolations(page);

		await page.getByRole("button", { name: t("calendar.next.label") }).click();
		await expect(page).toHaveURL(/[?&]month=2031-04(&|$)/);
		await expect(heading).toHaveText(monthName("2031-04"));
		await expect(card(page, "2031-04-02", ids.c)).toBeVisible();
		await expect(cell(page, "2031-04-02")).not.toHaveAttribute("data-outside");

		await page.getByRole("button", { name: t("calendar.prev.label") }).click();
		await page.getByRole("button", { name: t("calendar.prev.label") }).click();
		await expect(page).toHaveURL(/[?&]month=2031-02(&|$)/);
		await expect(heading).toHaveText(monthName("2031-02"));

		// "Hoy": this month, with today marked.
		const now = new Date();
		const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
		await page
			.getByRole("button", { name: t("calendar.today"), exact: true })
			.click();
		await expect(page).toHaveURL(new RegExp(`[?&]month=${thisMonth}(&|$)`));
		await expect(heading).toHaveText(monthName(thisMonth));
		await expect(page.locator('td[aria-current="date"]')).toHaveCount(1);
		expect(errors).toEqual([]);
	} finally {
		await context.close();
	}
});

test("the week starts on the day the appearance says: Monday, Sunday or Saturday", async ({
	browser,
	playwright,
}, testInfo) => {
	const origin = String(testInfo.project.use.baseURL);
	const admin = await openApi(playwright, origin);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	const errors = watchConsole(page);
	await admin.post("/auth/login", { email: ADMIN.email, password: PASSWORD });
	const before = (
		await admin.get<{ appearance: { weekStartsOn: 0 | 1 | 6 } }>(
			"/admin/appearance",
		)
	).appearance.weekStartsOn;
	const firstCell = page.locator("td[data-day]").first();
	try {
		for (const [value, first] of [
			[1, FIRST_DAY.monday],
			[0, FIRST_DAY.sunday],
			[6, FIRST_DAY.saturday],
		] as const) {
			await weekStartsOn(admin, value);
			await page.goto(`/w/${slug}/p/CAL/calendar?month=${MONTH}`);
			await expect(firstCell).toHaveAttribute("data-day", first);
			// Still six weeks, and the 10th keeps its card whatever the first day.
			await expect(page.locator("td[data-day]")).toHaveCount(42);
			await expect(card(page, `${MONTH}-10`, ids.a)).toBeVisible();
		}
		expect(errors).toEqual([]);
	} finally {
		try {
			await weekStartsOn(admin, before);
		} finally {
			await admin.dispose();
			await context.close();
		}
	}
});

test("a card dragged to another day stays there after a reload; the menu moves one with the keyboard, start included", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t, dayName } = setup(testInfo);
	const origin = String(testInfo.project.use.baseURL);
	const admin = await openApi(playwright, origin);
	await admin.post("/auth/login", { email: ADMIN.email, password: PASSWORD });
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	const errors = watchConsole(page);
	try {
		// The whole month on screen: a drag near the window's edge would scroll the page instead.
		await page.setViewportSize({ width: 1280, height: 1100 });
		await page.goto(`/w/${slug}/p/CAL/calendar?month=${MONTH}`);
		const a = card(page, `${MONTH}-10`, ids.a);
		await expect(a).toBeVisible();

		await test.step("the mouse: A from the 10th to the 17th, one PATCH, and a reload finds it there", async () => {
			const saved = page.waitForResponse(
				(r) =>
					r.request().method() === "PATCH" &&
					r.url().endsWith(`/tasks/${ids.a}`),
			);
			await dragCard(page, a, cell(page, `${MONTH}-17`));
			// Optimistic: in its new day before the answer.
			await expect(card(page, `${MONTH}-17`, ids.a)).toBeVisible();
			expect((await saved).status()).toBe(200);
			await expect(card(page, `${MONTH}-10`, ids.a)).toHaveCount(0);
			await page.reload();
			await expect(card(page, `${MONTH}-17`, ids.a)).toBeVisible();
			await expect(card(page, `${MONTH}-10`, ids.a)).toHaveCount(0);
			expect(await dueOf(admin, ids.a)).toEqual({
				due: `${MONTH}-17`,
				start: null,
			});
		});

		await test.step("the keyboard: B (11th to 12th) to the 8th from its menu; its start goes to the 7th", async () => {
			const menu = card(page, `${MONTH}-12`, ids.b).getByRole("button", {
				name: t("calendar.actions", { ref: refs.b }),
			});
			await menu.focus();
			await page.keyboard.press("Enter");
			const item = page.getByRole("menuitem", {
				name: t("calendar.changeDue"),
			});
			await expect(page.getByRole("menuitem").first()).toBeFocused();
			await page.keyboard.press("ArrowDown");
			await expect(item).toBeFocused();
			await page.keyboard.press("Enter");
			const dialog = page.getByRole("dialog", {
				name: t("calendar.changeDue.title", { ref: refs.b }),
			});
			await expect(dialog).toBeVisible();
			const field = dialog.getByLabel(t("calendar.changeDue.field"));
			await expect(field).toHaveValue(`${MONTH}-12`);
			await field.fill(`${MONTH}-08`);
			await expect(
				dialog.getByText(
					t("calendar.changeDue.startMoves", { start: dayName(`${MONTH}-07`) }),
					{ exact: true },
				),
			).toBeVisible();
			await expectNoSeriousViolations(page);
			const saved = page.waitForResponse(
				(r) =>
					r.request().method() === "PATCH" &&
					r.url().endsWith(`/tasks/${ids.b}`),
			);
			await page.keyboard.press("Enter");
			await expect(dialog).toHaveCount(0);
			// The focus follows the card to its new day.
			await expect(
				card(page, `${MONTH}-08`, ids.b).getByRole("button", {
					name: t("calendar.actions", { ref: refs.b }),
				}),
			).toBeFocused();
			expect((await saved).status()).toBe(200);
			await page.reload();
			await expect(card(page, `${MONTH}-08`, ids.b)).toBeVisible();
			await expect(card(page, `${MONTH}-12`, ids.b)).toHaveCount(0);
			expect(await dueOf(admin, ids.b)).toEqual({
				due: `${MONTH}-08`,
				start: `${MONTH}-07`,
			});
		});
		expect(errors).toEqual([]);
	} finally {
		await admin.dispose();
		await context.close();
	}
});

test("an agent moves a task's dates; Undo in its history brings start and due back together", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const origin = String(testInfo.project.use.baseURL);
	const admin = await openApi(playwright, origin);
	await admin.post("/auth/login", { email: ADMIN.email, password: PASSWORD });
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	const errors = watchConsole(page);
	try {
		const before = await dueOf(admin, ids.b);
		const workspaceId = (await admin.get<{ id: string }[]>("/workspaces"))[0]
			?.id;
		const { id: tokenId, token } = await admin.post<{
			id: string;
			token: string;
		}>(`/workspaces/${slug}/tokens`, {
			workspaceId,
			name: "Calendar agent",
			scope: "write",
			projectIds: null,
			expiresInDays: 7,
		});
		const agent = await connectMcp(origin, token);
		try {
			const changed = await callTool(agent, "update_issue", {
				issue: refs.b,
				startDate: `${MONTH}-24`,
				dueDate: `${MONTH}-25`,
			});
			expect(changed.ok, "update_issue").toBe(true);
		} finally {
			await agent.close();
			// The write token dies with the test: no live credential outlives the run.
			const revoked = await admin.request.delete(`/api/v1/tokens/${tokenId}`);
			expect(revoked.status(), "the token is revoked").toBe(204);
		}
		await page.goto(`/w/${slug}/p/CAL/calendar?month=${MONTH}`);
		await expect(card(page, `${MONTH}-25`, ids.b)).toBeVisible();

		await page.goto(`/w/${slug}/t/${refs.b}`);
		await page.getByRole("tab", { name: t("activity.tabs.all") }).click();
		await page
			.getByRole("button", { name: t("activity.undo"), exact: true })
			.first()
			.click();
		await expect(page.getByText(t("activity.undo.done")).first()).toBeVisible();
		expect(await dueOf(admin, ids.b)).toEqual(before);

		await page.goto(`/w/${slug}/p/CAL/calendar?month=${MONTH}`);
		await expect(card(page, `${MONTH}-08`, ids.b)).toBeVisible();
		await expect(card(page, `${MONTH}-25`, ids.b)).toHaveCount(0);
		expect(errors).toEqual([]);
	} finally {
		await admin.dispose();
		await context.close();
	}
});
