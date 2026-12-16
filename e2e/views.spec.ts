import type { Page } from "@playwright/test";
import { DEFAULT_STATUSES } from "../packages/shared/src/schemas/status";
import {
	ADMIN,
	dictionary,
	ensurePerson,
	expect,
	expectNoSeriousViolations,
	MEMBER,
	openApi,
	openSession,
	type SeededProject,
	seedProject,
	signInAsAdmin,
	test,
	VIEWER,
} from "./support";

// One project of its own (key VIS) with six tasks and its own people, so this file does not
// depend on what accounts.spec.ts left in the same instance. The tests run in order and each
// leaves the board as the next one expects (counts are noted at the start of each).
test.describe.configure({ mode: "serial" });

let slug = "";
let vis: SeededProject;
let other: SeededProject;

test.beforeAll(async ({ playwright }, testInfo) => {
	const locale = testInfo.project.metadata.locale as "es" | "en";
	const baseURL = String(testInfo.project.use.baseURL);
	const admin = await openApi(playwright, baseURL);
	try {
		const workspace = await signInAsAdmin(admin, locale);
		slug = workspace.slug;
		const me = await admin.get<{ user: { id: string } }>("/auth/me");
		const ada = me.user.id;
		const beto = await ensurePerson(
			admin,
			playwright,
			slug,
			MEMBER,
			"member",
			locale,
		);
		const gala = await ensurePerson(
			admin,
			playwright,
			slug,
			VIEWER,
			"guest",
			locale,
		);
		// Statuses: 0 to do, 1 in progress, 2 in review, 3 done, 4 canceled.
		vis = await seedProject(
			admin,
			slug,
			{ name: "Visual", key: "VIS", memberIds: [gala] },
			[
				{ title: "Design the board", status: 0 },
				{ title: "Review the filters", status: 0, assigneeIds: [ada] },
				{ title: "Adjust the palette", status: 0, priority: "high" },
				{
					title: "Prove the drag",
					status: 1,
					assigneeIds: [ada, beto],
				},
				{ title: "Put on a shine", status: 2, priority: "high" },
				{ title: "Publish the guide", status: 3 },
			],
		);
		other = await seedProject(
			admin,
			slug,
			{ name: "Another project", key: "OTR" },
			[{ title: "Outsider task" }],
		);
	} finally {
		await admin.dispose();
	}
});

type Locale = "es" | "en";

/** The board's n-th column (the section holding its heading and cards). */
function column(page: Page, index: number) {
	return page.locator("section[id^=column-]").nth(index);
}
/** The card of a task, never the copy that follows the pointer while dragging. */
function card(page: Page, ref: string) {
	return page
		.locator("section[id^=column-] li[data-task-id]:not([data-overlay])")
		.filter({ hasText: ref });
}
/** Heading of a column as the page reads it: "Por hacer 3". */
function headings(page: Page) {
	return (
		page
			// The heading, not the column's "⋯" menu next to it (an editor of the statuses has one).
			.locator("section[id^=column-] h2")
			.evaluateAll((nodes) => nodes.map((n) => n.textContent?.trim() ?? ""))
	);
}

function setup(testInfo: { project: { metadata: unknown } }) {
	const locale = (testInfo.project.metadata as { locale: Locale }).locale;
	return {
		locale,
		t: dictionary(locale),
		names: DEFAULT_STATUSES[locale].map((s) => s.name),
	};
}

test("a. the board shows the five columns with their counts", async ({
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
		await page.goto(`/w/${slug}/p/VIS`);
		await expect(page).toHaveURL(new RegExp(`/w/${slug}/p/VIS/board`));
		await expect(column(page, 0).locator("li[data-task-id]")).toHaveCount(3);
		expect(await headings(page)).toEqual(
			names.map((name, index) => `${name} ${[3, 1, 1, 1, 0][index]}`),
		);
		// Who can edit has a "Mover" menu on every card (the guest of the last test has none).
		await expect(
			page.getByRole("button", { name: /^(Mover|Move) / }),
		).toHaveCount(6);
		await expectNoSeriousViolations(page);
	} finally {
		await context.close();
	}
});

test("b. a card moves to the next column with the keyboard and stays there after a reload", async ({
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
		await page.goto(`/w/${slug}/p/VIS/board`);
		const ref = vis.refs[0] ?? "";
		const target = names[1] ?? "";
		const first = card(page, ref);
		await expect(column(page, 0)).toContainText(ref);
		await first.focus();
		const live = page.locator("[aria-live=assertive]");
		await page.keyboard.press("Space");
		await expect(live).toContainText(ref);
		// The board may scroll before the card crosses to the next column: press the arrow
		// until the announcement names the target, as a person would.
		await expect(async () => {
			await page.keyboard.press("ArrowRight");
			await expect(live).toContainText(target, { timeout: 600 });
		}).toPass({ timeout: 10_000 });
		await page.keyboard.press("Space");
		await expect(column(page, 1).locator("li[data-task-id]")).toHaveCount(2);
		await expect(column(page, 1)).toContainText(ref);
		await page.reload();
		await expect(column(page, 1).locator("li[data-task-id]")).toHaveCount(2);
		await expect(column(page, 1)).toContainText(ref);
		await expect(column(page, 0).locator("li[data-task-id]")).toHaveCount(2);
		expect(await headings(page)).toEqual(
			names.map((name, index) => `${name} ${[2, 2, 1, 1, 0][index]}`),
		);
	} finally {
		await context.close();
	}
});

test("c. a card dragged with the mouse lands in the third column and the counts follow", async ({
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
		await page.goto(`/w/${slug}/p/VIS/board`);
		const ref = vis.refs[1] ?? "";
		await expect(column(page, 0).locator("li[data-task-id]")).toHaveCount(2);
		const source = await card(page, ref).boundingBox();
		const targetCard = await column(page, 2)
			.locator("li[data-task-id]")
			.first()
			.boundingBox();
		if (!source || !targetCard) throw new Error("the cards are not on screen");
		await page.mouse.move(
			source.x + source.width / 2,
			source.y + source.height / 2,
		);
		await page.mouse.down();
		// Onto the card's left quarter, not its middle: the third column's middle is in the band
		// along the board's right edge where the board scrolls by itself while a card is held
		// there, by as much as the pointer waits before letting go (a loaded machine: a whole
		// column), and the card would land in another one.
		await page.mouse.move(
			targetCard.x + targetCard.width / 4,
			targetCard.y + targetCard.height / 2,
			{ steps: 12 },
		);
		await page.mouse.up();
		await expect(column(page, 2)).toContainText(ref);
		await expect
			.poll(() => headings(page))
			.toEqual(names.map((name, index) => `${name} ${[1, 2, 2, 1, 0][index]}`));
		await page.reload();
		await expect(column(page, 2)).toContainText(ref);
	} finally {
		await context.close();
	}
});

test("d. a filter reads as a sentence, shows its count, lives in the address and Back removes it", async ({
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
		await page.goto(`/w/${slug}/p/VIS/board`);
		const bar = page.getByRole("group", { name: t("filter.bar") });
		await expect(bar).toContainText(t("filter.all"));
		await bar.getByRole("button", { name: t("filter.add") }).click();
		await page
			.getByRole("menuitem", { name: t("filter.field.priority"), exact: false })
			.click();
		const picker = page.getByRole("dialog", {
			name: t("filter.editing", { field: t("filter.field.priority") }),
		});
		const high = picker.getByRole("checkbox", { name: t("priority.high") });
		await high.click();
		await expect(high).toBeChecked();
		await page.keyboard.press("Escape");
		await expect(bar).toContainText(
			`${t("filter.intro")} ${t("filter.field.priority")} ${t("filter.is")} ${t("priority.high")}`,
		);
		await expect(page.getByRole("status").filter({ hasText: "6" })).toHaveText(
			t("filter.showing", { shown: 2, total: 6 }),
		);
		await expect(page).toHaveURL(/[?&]f=/);
		await expect(
			page.locator("section[id^=column-] li[data-task-id]"),
		).toHaveCount(2);
		await expectNoSeriousViolations(page);

		await page.goBack();
		await expect(page).not.toHaveURL(/[?&]f=/);
		await expect(bar).toContainText(t("filter.all"));
		await expect(
			page.locator("section[id^=column-] li[data-task-id]"),
		).toHaveCount(6);
	} finally {
		await context.close();
	}
});

test("e. the list groups by assignee: a task with two people shows in both groups", async ({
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
		await page.goto(`/w/${slug}/p/VIS/list`);
		await page
			.getByRole("button", { name: t("view.options"), exact: true })
			.click();
		await page
			.getByRole("menuitemcheckbox", { name: t("view.group.assignee") })
			.click();
		await expect(page).toHaveURL(/group=assignee/);
		const shared = vis.refs[3] ?? "";
		for (const person of [ADMIN.name, MEMBER.name]) {
			const group = page.getByRole("list", {
				name: t("tasks.group.list", { group: person }),
			});
			await expect(group).toContainText(shared);
		}
		await expect(
			page.getByRole("list", {
				name: t("tasks.group.list", { group: t("tasks.group.unassigned") }),
			}),
		).not.toContainText(shared);
		await expectNoSeriousViolations(page);
	} finally {
		await context.close();
	}
});

test("f. a shared saved view opens from the sidebar for others; a guest cannot overwrite it", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const ada = await openSession(browser, testInfo, playwright, ADMIN.email);
	try {
		const { page } = ada;
		await page.goto(`/w/${slug}/p/VIS/list?f=priority:high`);
		await page.getByRole("button", { name: t("views.untitled") }).click();
		await page.getByRole("menuitem", { name: t("views.saveAs") }).click();
		const dialog = page.getByRole("dialog", {
			name: t("views.dialog.saveTitle"),
		});
		await dialog
			.getByRole("textbox", { name: t("views.dialog.name") })
			.fill("Urgent ones");
		await dialog
			.getByRole("checkbox", { name: new RegExp(t("views.share.project")) })
			.check();
		await dialog.getByRole("button", { name: t("views.save") }).click();
		await expect(
			page.getByRole("button", { name: "Urgent ones" }),
		).toBeVisible();
		await expect(page).toHaveURL(/view=/);
	} finally {
		await ada.context.close();
	}

	// Opening it from the sidebar applies it and it starts clean: nothing to save.
	const beto = await openSession(browser, testInfo, playwright, MEMBER.email);
	try {
		const { page } = beto;
		await openFromSidebar(page);
		await expect(
			page.getByRole("group", { name: t("filter.bar") }),
		).toContainText(t("priority.high"));
		await expect(page.getByText(t("views.dirty"))).toHaveCount(0);
		await expect(
			page.getByRole("button", { name: t("views.save"), exact: true }),
		).toHaveCount(0);
		// Positive control for the guest below: a member who can edit the project, after the same
		// change, does get "Guardar".
		await page
			.getByRole("button", { name: t("view.options"), exact: true })
			.click();
		await page
			.getByRole("menuitemcheckbox", { name: t("view.sort.title") })
			.click();
		await expect(page.getByText(t("views.dirty"))).toBeVisible();
		await expect(
			page.getByRole("button", { name: t("views.save"), exact: true }),
		).toBeVisible();
	} finally {
		await beto.context.close();
	}

	// A guest can read a shared view but not overwrite it: after changing it she can only
	// save a copy. (A member who can edit the project may update it: decision 3 of the plan.)
	const gala = await openSession(browser, testInfo, playwright, VIEWER.email);
	try {
		const { page } = gala;
		await openFromSidebar(page);
		await page
			.getByRole("button", { name: t("view.options"), exact: true })
			.click();
		await page
			.getByRole("menuitemcheckbox", { name: t("view.sort.title") })
			.click();
		await expect(page.getByText(t("views.dirty"))).toBeVisible();
		await expect(
			page.getByRole("button", { name: t("views.saveAs") }),
		).toBeVisible();
		await expect(
			page.getByRole("button", { name: t("views.save"), exact: true }),
		).toHaveCount(0);
		await expectNoSeriousViolations(page);
	} finally {
		await gala.context.close();
	}

	async function openFromSidebar(page: Page) {
		await page.goto(`/w/${slug}/p/VIS/board`);
		await page
			.getByRole("list", {
				name: t("views.nav.label", { project: "Visual" }),
			})
			.getByRole("link", { name: "Urgent ones" })
			.click();
		await expect(page).toHaveURL(/view=/);
		await expect(
			page.getByRole("button", { name: "Urgent ones" }),
		).toBeVisible();
	}
});

test("g. a click on a card opens the panel; changing the status there moves the card, and Escape gives the focus back", async ({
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
		await page.goto(`/w/${slug}/p/VIS/board`);
		const ref = vis.refs[2] ?? "";
		await expect(column(page, 0)).toContainText(ref);
		await card(page, ref).getByRole("link").click();
		await expect(page).toHaveURL(new RegExp(`peek=${ref}`));
		const panel = page.locator("[role=dialog][data-shortcut-scope=task]");
		await expect(panel).toBeVisible();
		const status = panel.getByRole("combobox", { name: t("task.status") });
		await expect(status).toBeEnabled();
		await status.click();
		await page.getByRole("option", { name: names[1] ?? "" }).click();
		await expect(status).toContainText(names[1] ?? "");
		await expectNoSeriousViolations(page);

		await page.keyboard.press("Escape");
		await expect(panel).toBeHidden();
		await expect(page).not.toHaveURL(/peek=/);
		await expect(column(page, 1)).toContainText(ref);
		await expect(column(page, 0)).not.toContainText(ref);
		await expect(page.locator("li[data-task-id]:focus-within")).toContainText(
			ref,
		);
		await page.reload();
		await expect(column(page, 1)).toContainText(ref);
	} finally {
		await context.close();
	}
});

test("h. the palette finds a task by its reference; the help lists the shortcuts and the one-key ones can be turned off", async ({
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
		await page.goto(`/w/${slug}/p/VIS/board`);
		await expect(column(page, 0)).toBeVisible();
		const ref = vis.refs[2] ?? "";

		// With the one-key shortcuts on, `c` opens the new-task form of the open project.
		await page.keyboard.press("c");
		const newTask = page.getByRole("dialog", { name: t("tasks.new") });
		await expect(newTask).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(newTask).toBeHidden();

		await page.keyboard.press("ControlOrMeta+k");
		const palette = page.getByRole("dialog", { name: t("palette.title") });
		await expect(palette).toBeVisible();
		await palette.getByRole("combobox", { name: t("palette.input") }).fill(ref);
		await expect(palette.getByRole("option").first()).toContainText(ref);
		await expectNoSeriousViolations(page);
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(new RegExp(`/w/${slug}/t/${ref}$`));

		await page.keyboard.press("Shift+?");
		const help = page.getByRole("dialog", { name: t("shortcuts.title") });
		await expect(help).toBeVisible();
		await expectNoSeriousViolations(page);
		await help.getByRole("switch", { name: t("shortcuts.switch") }).click();
		await expect(
			help.getByRole("switch", { name: t("shortcuts.switch") }),
		).not.toBeChecked();
		await page.keyboard.press("Escape");
		await expect(help).toBeHidden();

		await page.goto(`/w/${slug}/p/VIS/board`);
		await expect(column(page, 0)).toBeVisible();
		await page.keyboard.press("c");
		// Nothing is left to load or paint: if `c` still did something, its dialog would be here.
		await page.waitForLoadState("networkidle");
		await page.evaluate(
			() =>
				new Promise<void>((done) =>
					requestAnimationFrame(() => requestAnimationFrame(() => done())),
				),
		);
		await expect(page.getByRole("dialog")).toHaveCount(0);
		// The palette still opens: it is not a one-key shortcut.
		await page.keyboard.press("ControlOrMeta+k");
		await expect(
			page.getByRole("dialog", { name: t("palette.title") }),
		).toBeVisible();
	} finally {
		await context.close();
	}
});

test("i. a guest sees only their project in Todas las tareas and has no Mover", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		VIEWER.email,
	);
	try {
		await page.goto(`/w/${slug}/tasks`);
		await expect(
			page.getByRole("heading", { level: 1, name: t("shell.nav.allTasks") }),
		).toBeVisible();
		await expect(
			page.getByRole("link", { name: "Design the board" }),
		).toBeVisible();
		await expect(page.locator("a[data-task-link]")).toHaveCount(6);
		await expect(page.getByText(other.refs[0] ?? "")).toHaveCount(0);
		await expect(page.getByText("Outsider task")).toHaveCount(0);
		await expect(
			page.getByRole("button", { name: /^Mover |^Move / }),
		).toHaveCount(0);
		await expectNoSeriousViolations(page);

		await page.goto(`/w/${slug}/p/VIS/board`);
		await expect(card(page, vis.refs[0] ?? "")).toBeVisible();
		await expect(
			page.getByRole("button", { name: /^Mover |^Move / }),
		).toHaveCount(0);
	} finally {
		await context.close();
	}
});
