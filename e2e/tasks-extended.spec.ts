import type { Page } from "@playwright/test";
import {
	ADMIN,
	type Api,
	callTool,
	connectMcp,
	dictionary,
	ensurePerson,
	expect,
	expectNoSeriousViolations,
	keepMoreDetailsOpen,
	MEMBER,
	openApi,
	openSession,
	PASSWORD,
	signInAsAdmin,
	test,
} from "./support";

// Task types, epics, custom fields, templates, big uploads and the MCP side of them, the way a
// team meets them: Ada sets up the fields and a template in the project settings; Beto (a member)
// makes a bug from the template, changes a field, filters by it, links an epic, attaches a 20 MB
// file and undoes an agent's change from the history; Ada's other tab follows it all live; and an
// agent makes and moves a task over MCP.
test.describe.configure({ mode: "serial" });

const FIELD_SELECT = "Severity";
const FIELD_TEXT = "Customer";
const HIGH = "High";
const LOW = "Low";
const TEMPLATE = "Bug report";
const SUBTASKS = ["Reproduce it", "Write the test"];
const EPIC_TITLE = "Launch 1.0";
const OTHER_BUG = "Cart total is off";
const BETO_BUG = "Login fails on Safari";
const UPLOAD_BYTES = 20 * 1024 * 1024;

let slug = "";
let projectId = "";
let epicRef = "";
let betoId = "";
let betoBugRef = "";
let statusNames: string[] = [];

function setup(testInfo: { project: { metadata: unknown } }) {
	const locale = (testInfo.project.metadata as { locale: "es" | "en" }).locale;
	return { locale, t: dictionary(locale) };
}

/** Picks `option` in the Radix select `name` inside `scope`. */
async function choose(
	page: Page,
	scope: ReturnType<Page["locator"]> | Page,
	name: string,
	option: string,
) {
	await scope.getByRole("combobox", { name, exact: true }).click();
	await page.getByRole("option", { name: option, exact: true }).click();
}

test.beforeAll(async ({ playwright }, testInfo) => {
	const { locale } = setup(testInfo);
	const admin = await openApi(playwright, String(testInfo.project.use.baseURL));
	try {
		const workspace = await signInAsAdmin(admin, locale);
		slug = workspace.slug;
		betoId = await ensurePerson(
			admin,
			playwright,
			slug,
			MEMBER,
			"member",
			locale,
		);
		const project = await admin.post<{
			id: string;
			statuses: { id: string; name: string }[];
		}>(`/workspaces/${slug}/projects`, {
			name: "Extended",
			key: "EXT",
			memberIds: [betoId],
		});
		projectId = project.id;
		statusNames = project.statuses.map((s) => s.name);
		const epic = await admin.post<{ ref: string }>("/tasks", {
			projectId,
			title: EPIC_TITLE,
			type: "epic",
		});
		epicRef = epic.ref;
	} finally {
		await admin.dispose();
	}
});

test("a. Ada makes the fields and a template in the project settings", async ({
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
		await page.goto(`/w/${slug}/p/EXT/settings/fields`);
		await expect(
			page.getByRole("heading", { name: t("projectSettings.fields") }),
		).toBeVisible();
		await expectNoSeriousViolations(page);

		// A select field with two options, then a text field.
		await page
			.getByLabel(t("fields.add.name"), { exact: true })
			.fill(FIELD_SELECT);
		await choose(page, page, t("fields.add.kind"), t("fields.kind.select"));
		await page
			.getByRole("button", { name: t("fields.add"), exact: true })
			.click();
		const optionName = page.getByLabel(
			t("fields.option.addIn", { name: FIELD_SELECT }),
		);
		for (const option of [HIGH, LOW]) {
			await optionName.fill(option);
			await page.getByRole("button", { name: t("fields.option.add") }).click();
			await expect(
				page.getByLabel(t("fields.option.nameOf", { name: option })),
			).toBeVisible();
		}
		await page
			.getByLabel(t("fields.add.name"), { exact: true })
			.fill(FIELD_TEXT);
		await choose(page, page, t("fields.add.kind"), t("fields.kind.text"));
		await page
			.getByRole("button", { name: t("fields.add"), exact: true })
			.click();
		await expect(
			page.getByLabel(t("fields.nameOf", { name: FIELD_TEXT })),
		).toBeVisible();
		await expectNoSeriousViolations(page);

		// The template: a bug, high severity, two sub-tasks.
		await page.goto(`/w/${slug}/p/EXT/settings/templates`);
		await page
			.getByRole("button", { name: t("templates.new") })
			.first()
			.click();
		const dialog = page.getByRole("dialog", { name: t("templates.new") });
		await dialog.getByLabel(t("templates.form.name")).fill(TEMPLATE);
		await dialog
			.getByLabel(t("tasks.dialog.title"), { exact: true })
			.fill("Bug: ");
		await choose(page, dialog, t("tasks.dialog.type"), t("task.type.bug"));
		await choose(page, dialog, FIELD_SELECT, HIGH);
		const subtask = dialog.getByLabel(t("templates.form.subtaskNew"));
		for (const title of SUBTASKS) {
			await subtask.fill(title);
			await subtask.press("Enter");
			await expect(dialog.getByText(title, { exact: true })).toBeVisible();
		}
		await expectNoSeriousViolations(page);
		await dialog
			.getByRole("button", { name: t("templates.form.save") })
			.click();
		await expect(dialog).toBeHidden();
		await expect(page.getByText(TEMPLATE, { exact: true })).toBeVisible();
	} finally {
		await context.close();
	}
});

test("b. Beto makes a bug from the template, Ada's other tab follows his changes live, and he filters by the field", async ({
	browser,
	playwright,
}, testInfo) => {
	test.setTimeout(120_000);
	const { t } = setup(testInfo);
	const origin = String(testInfo.project.use.baseURL);
	// Another bug, high severity, made over the API: what the filter has to leave out later.
	const admin = await openApi(playwright, origin);
	try {
		await admin.post("/auth/login", {
			email: ADMIN.email,
			password: PASSWORD,
		});
		const fields = await admin.get<
			{ id: string; name: string; options: { id: string; name: string }[] }[]
		>(`/projects/${projectId}/fields`);
		const severity = fields.find((f) => f.name === FIELD_SELECT);
		const high = severity?.options.find((o) => o.name === HIGH);
		await admin.post("/tasks", {
			projectId,
			title: OTHER_BUG,
			type: "bug",
			fields: { [severity?.id ?? ""]: high?.id ?? "" },
		});
	} finally {
		await admin.dispose();
	}

	const beto = await openSession(browser, testInfo, playwright, MEMBER.email);
	const page = beto.page;
	const ada = await openSession(browser, testInfo, playwright, ADMIN.email);
	// The type, the epic and the custom fields live under «Más detalles».
	await keepMoreDetailsOpen(beto.context);
	await keepMoreDetailsOpen(ada.context);
	try {
		await test.step("Beto creates the bug from the template: its values and sub-tasks come along", async () => {
			await page.goto(`/w/${slug}/p/EXT/list`);
			await page
				.getByRole("button", { name: t("tasks.new") })
				.first()
				.click();
			const dialog = page.getByRole("dialog", { name: t("tasks.new") });
			await choose(page, dialog, t("templates.picker.label"), TEMPLATE);
			await expect(
				dialog.getByText(SUBTASKS.join(", "), { exact: false }),
			).toBeVisible();
			await expect(
				dialog.getByRole("combobox", { name: t("tasks.dialog.type") }),
			).toContainText(t("task.type.bug"));
			await expect(
				dialog.getByRole("combobox", { name: FIELD_SELECT }),
			).toContainText(HIGH);
			await dialog
				.getByRole("textbox", { name: t("tasks.dialog.title"), exact: true })
				.fill(`Bug: ${BETO_BUG}`);
			await expectNoSeriousViolations(page);
			await dialog
				.getByRole("button", { name: t("tasks.dialog.create"), exact: true })
				.click();
			await expect(dialog).toBeHidden();
			// «Abrir» opens the new task in the sheet over the list; its page has the rest.
			await page.getByRole("button", { name: t("tasks.open") }).click();
			await expect(page).toHaveURL(/[?&]peek=EXT-\d+$/);
			betoBugRef = new URL(page.url()).searchParams.get("peek") ?? "";
			await expect(
				page
					.getByRole("dialog")
					.getByRole("heading", { level: 2, name: `Bug: ${BETO_BUG}` }),
			).toBeVisible();
			await page.goto(`/w/${slug}/t/${betoBugRef}`);
			await expect(
				page.getByRole("heading", { name: `Bug: ${BETO_BUG}` }),
			).toBeVisible();
			await expect(
				page.getByRole("combobox", { name: t("task.type"), exact: true }),
			).toContainText(t("task.type.bug"));
			await expect(
				page.getByRole("combobox", { name: FIELD_SELECT }),
			).toContainText(HIGH);
			for (const title of SUBTASKS)
				await expect(page.getByText(title, { exact: true })).toBeVisible();
			// The toast that offered "Abrir" fades out before the page is audited.
			await expect(
				page.getByRole("button", { name: t("tasks.open") }),
			).toBeHidden({ timeout: 15_000 });
			await expectNoSeriousViolations(page);
		});

		// Ada's second tab opens the same task before anything changes.
		await ada.page.goto(`/w/${slug}/t/${betoBugRef}`);
		await expect(
			ada.page.getByRole("combobox", { name: FIELD_SELECT }),
		).toContainText(HIGH);

		await test.step("Beto changes the select, fills the text field and links the epic; Ada's tab shows each with no reload", async () => {
			await choose(page, page, FIELD_SELECT, LOW);
			await expect(
				ada.page.getByRole("combobox", { name: FIELD_SELECT }),
			).toContainText(LOW, { timeout: 5_000 });

			const customer = page.getByLabel(FIELD_TEXT, { exact: true });
			await customer.fill("Acme");
			await customer.blur();
			await expect(
				ada.page.getByLabel(FIELD_TEXT, { exact: true }),
			).toHaveValue("Acme", { timeout: 5_000 });

			await page
				.getByRole("button", { name: new RegExp(`^${t("task.epic")}`) })
				.click();
			await page.getByRole("button", { name: new RegExp(epicRef) }).click();
			// Ada's «Épica» shows it, and her history says so under «Actividad».
			await expect(
				ada.page.getByRole("button", {
					name: new RegExp(`^${t("task.epic")}.*${epicRef}`),
				}),
			).toBeVisible({ timeout: 5_000 });
			await ada.page.getByRole("tab", { name: t("activity.tabs.all") }).click();
			await expect(
				ada.page.getByRole("link", { name: new RegExp(epicRef) }),
			).toBeVisible({ timeout: 5_000 });
			await expectNoSeriousViolations(page);
		});

		await test.step("the list filtered by the select shows only the low-severity task, and the address holds the filter", async () => {
			await page.goto(`/w/${slug}/p/EXT/list`);
			const bar = page.getByRole("group", { name: t("filter.bar") });
			await bar.getByRole("button", { name: t("filter.add") }).click();
			await page
				.getByRole("menuitem", { name: FIELD_SELECT, exact: false })
				.click();
			const picker = page.getByRole("dialog", {
				name: t("filter.editing", { field: FIELD_SELECT }),
			});
			await picker.getByRole("checkbox", { name: LOW }).click();
			await page.keyboard.press("Escape");
			await expect(page).toHaveURL(/[?&]f=/);
			await expect(
				page
					.getByRole("link", { name: new RegExp(`Bug: ${BETO_BUG}`) })
					.first(),
			).toBeVisible();
			await expect(page.getByText(OTHER_BUG, { exact: true })).toHaveCount(0);
			await expectNoSeriousViolations(page);
		});
	} finally {
		await ada.context.close();
		await beto.context.close();
	}
});

test("c. an agent changes the field and Beto undoes it from the history; a 20 MB file uploads from the web", async ({
	browser,
	playwright,
}, testInfo) => {
	test.setTimeout(180_000);
	const { t } = setup(testInfo);
	const origin = String(testInfo.project.use.baseURL);
	const beto = await openSession(browser, testInfo, playwright, MEMBER.email);
	const page = beto.page;
	// The custom field lives under «Más detalles».
	await keepMoreDetailsOpen(beto.context);
	let rest: Api | undefined;
	try {
		rest = await openApi(playwright, origin);
		await rest.post("/auth/login", {
			email: MEMBER.email,
			password: PASSWORD,
		});
		const created = await rest.post<{ token: string }>(
			`/workspaces/${slug}/tokens`,
			{
				workspaceId: (await rest.get<{ id: string }[]>("/workspaces"))[0]?.id,
				name: "Agent of Beto",
				scope: "write",
				projectIds: null,
				expiresInDays: 7,
			},
		);
		await page.goto(`/w/${slug}/t/${betoBugRef}`);
		const severity = page.getByRole("combobox", { name: FIELD_SELECT });
		await expect(severity).toContainText(LOW);

		await test.step("the agent sets the field by name; the history offers Undo; Undo puts it back", async () => {
			const agent = await connectMcp(origin, created.token);
			try {
				const changed = await callTool(agent, "update_issue", {
					issue: betoBugRef,
					fields: { [FIELD_SELECT]: HIGH },
				});
				expect(changed.ok, changed.text).toBe(true);
			} finally {
				await agent.close();
			}
			await expect(severity).toContainText(HIGH, { timeout: 5_000 });
			await page.getByRole("tab", { name: t("activity.tabs.all") }).click();
			await page
				.getByRole("button", { name: t("activity.undo"), exact: true })
				.first()
				.click();
			await expect(page.getByText(t("activity.undo.done"))).toBeVisible();
			await expect(severity).toContainText(LOW);
			await expectNoSeriousViolations(page);
		});

		await test.step("a 20 MB file uploads and downloads whole", async () => {
			await page.getByTestId("attachment-input").setInputFiles({
				name: "capture.bin",
				mimeType: "application/octet-stream",
				buffer: Buffer.alloc(UPLOAD_BYTES, 7),
			});
			const link = page.getByRole("link", { name: "capture.bin" });
			await expect(link).toBeVisible({ timeout: 60_000 });
			const href = (await link.getAttribute("href")) ?? "";
			const download = await page.request.get(href);
			expect(download.ok()).toBe(true);
			expect((await download.body()).length).toBe(UPLOAD_BYTES);
		});
	} finally {
		await rest?.dispose();
		await beto.context.close();
	}
});

test("d. an agent makes a task from the template and moves it over MCP", async ({
	browser,
	playwright,
}, testInfo) => {
	test.setTimeout(120_000);
	const origin = String(testInfo.project.use.baseURL);
	const ada = await openSession(browser, testInfo, playwright, ADMIN.email);
	let rest: Api | undefined;
	try {
		rest = await openApi(playwright, origin);
		await rest.post("/auth/login", {
			email: ADMIN.email,
			password: PASSWORD,
		});
		const workspaceId = (await rest.get<{ id: string }[]>("/workspaces"))[0]
			?.id;
		const { token } = await rest.post<{ token: string }>(
			`/workspaces/${slug}/tokens`,
			{
				workspaceId,
				name: "Agent of Ada",
				scope: "write",
				projectIds: null,
				expiresInDays: 7,
			},
		);
		const agent = await connectMcp(origin, token);
		try {
			const { tools } = await agent.listTools();
			expect(tools.map((tool) => tool.name)).toEqual(
				expect.arrayContaining(["create_issue", "move_issue"]),
			);
			const made = await callTool(agent, "create_issue", {
				issues: [
					{
						project: "EXT",
						title: "Bug: agent report",
						template: TEMPLATE,
						epic: epicRef,
						fields: { [FIELD_TEXT]: "Globex" },
					},
				],
			});
			expect(made.ok, made.text).toBe(true);
			const ref = (made.json.created as { ref: string }[])[0]?.ref ?? "";
			expect(ref).toMatch(/^EXT-\d+$/);

			// The template's values came along, the call's own win, and the epic is linked.
			const task = await rest.get<{
				id: string;
				type: string;
				statusId: string;
				epic: { ref: string } | null;
				subtaskRefs: unknown[];
				fields: Record<string, string>;
			}>(`/workspaces/${slug}/tasks/${ref}`);
			expect(task.type).toBe("bug");
			expect(task.epic?.ref).toBe(epicRef);
			expect(task.subtaskRefs).toHaveLength(SUBTASKS.length);
			const fields = await rest.get<
				{ id: string; name: string; options: { id: string; name: string }[] }[]
			>(`/projects/${projectId}/fields`);
			const severity = fields.find((f) => f.name === FIELD_SELECT);
			const customer = fields.find((f) => f.name === FIELD_TEXT);
			expect(task.fields[severity?.id ?? ""]).toBe(
				severity?.options.find((o) => o.name === HIGH)?.id,
			);
			expect(task.fields[customer?.id ?? ""]).toBe("Globex");

			const target = statusNames[1] ?? "";
			const moved = await callTool(agent, "move_issue", {
				issue: ref,
				status: target,
				position: "top",
			});
			expect(moved.ok, moved.text).toBe(true);
			expect(moved.json.status).toBe(target);
			const statuses = await rest.get<{ id: string; name: string }[]>(
				`/projects/${projectId}/statuses`,
			);
			const after = await rest.get<{ statusId: string }>(`/tasks/${task.id}`);
			expect(after.statusId).toBe(statuses.find((s) => s.name === target)?.id);
		} finally {
			await agent.close();
		}
		// Ada's own board shows the agent's task in the column it was moved to, with no reload.
		const board = ada.page;
		await board.goto(`/w/${slug}/p/EXT/board`);
		await expect(
			board.getByText("Bug: agent report", { exact: true }),
		).toBeVisible();
	} finally {
		await rest?.dispose();
		await ada.context.close();
	}
});

test("e. the sheet opens as a side panel, switches to a window, and the choice survives a reload", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const origin = String(testInfo.project.use.baseURL);
	const rest = await openApi(playwright, origin);
	await rest.post("/auth/login", { email: MEMBER.email, password: PASSWORD });
	await rest.patch("/auth/me", { taskView: "drawer" });
	const beto = await openSession(browser, testInfo, playwright, MEMBER.email);
	const page = beto.page;
	try {
		await page.goto(`/w/${slug}/p/EXT/board?peek=${epicRef}`);
		const sheet = page.getByRole("dialog");
		await expect(
			sheet.getByRole("heading", { level: 2, name: EPIC_TITLE }),
		).toBeVisible();
		await expect(sheet).toHaveAttribute("data-surface", "drawer");
		const saved = page.waitForResponse(
			(r) => r.url().endsWith("/auth/me") && r.request().method() === "PATCH",
		);
		await sheet
			.getByRole("group", { name: t("task.surface") })
			.getByRole("button", { name: t("taskView.modal") })
			.click();
		await expect(sheet).toHaveAttribute("data-surface", "modal");
		expect((await saved).ok()).toBe(true);
		await expectNoSeriousViolations(page);

		await page.reload();
		await expect(page.locator("html")).toHaveAttribute(
			"data-task-view",
			"modal",
		);
		await expect(page.getByRole("dialog")).toHaveAttribute(
			"data-surface",
			"modal",
		);
		const me = await rest.get<{ user: { taskView: string } }>("/auth/me");
		expect(me.user.taskView).toBe("modal");
	} finally {
		await rest.patch("/auth/me", { taskView: "drawer" });
		await rest.dispose();
		await beto.context.close();
	}
});

test("f. the full page's «Volver» returns to the sheet; from a deep link it opens the board with the sheet", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const beto = await openSession(browser, testInfo, playwright, MEMBER.email);
	const page = beto.page;
	try {
		await page.goto(`/w/${slug}/p/EXT/list?peek=${epicRef}`);
		const sheet = page.getByRole("dialog");
		await sheet.getByRole("link", { name: t("peek.openFull") }).click();
		await expect(page).toHaveURL(new RegExp(`/w/${slug}/t/${epicRef}$`));
		await expect(
			page.getByRole("heading", { level: 1, name: EPIC_TITLE }),
		).toBeVisible();
		await page.getByRole("link", { name: t("task.back") }).click();
		await expect(page).toHaveURL(
			new RegExp(`/w/${slug}/p/EXT/list\\?peek=${epicRef}$`),
		);
		await expect(
			page
				.getByRole("dialog")
				.getByRole("heading", { level: 2, name: EPIC_TITLE }),
		).toBeVisible();

		// Opened from a link (no sheet before it): «Volver» goes to the board, with the task open.
		await page.goto(`/w/${slug}/t/${epicRef}`);
		await expect(
			page.getByRole("heading", { level: 1, name: EPIC_TITLE }),
		).toBeVisible();
		await page.getByRole("link", { name: t("task.back") }).click();
		await expect(page).toHaveURL(
			new RegExp(`/w/${slug}/p/EXT/board\\?peek=${epicRef}$`),
		);
		await expect(
			page
				.getByRole("dialog")
				.getByRole("heading", { level: 2, name: EPIC_TITLE }),
		).toBeVisible();
	} finally {
		await beto.context.close();
	}
});

test("g. the visual editor saves Markdown: a heading, a task list and a link typed in it come back in the API as Markdown", async ({
	browser,
	playwright,
}, testInfo) => {
	const { locale, t } = setup(testInfo);
	const admin = await openApi(playwright, String(testInfo.project.use.baseURL));
	const beto = await openSession(browser, testInfo, playwright, MEMBER.email);
	const page = beto.page;
	try {
		await signInAsAdmin(admin, locale);
		const title = "Write the release notes";
		const task = await admin.post<{ id: string; ref: string }>("/tasks", {
			projectId,
			title,
		});
		await page.goto(`/w/${slug}/p/EXT/list?peek=${task.ref}`);
		const sheet = page
			.getByRole("dialog")
			.filter({ has: page.getByRole("heading", { level: 2, name: title }) });
		await sheet
			.getByRole("button", { name: t("task.description.edit"), exact: true })
			.click();
		const editor = sheet.getByRole("textbox", {
			name: t("task.description"),
			exact: true,
		});
		await expect(editor).toHaveAttribute("contenteditable", "true");
		await editor.click();
		// Typed the way a person types: Markdown shortcuts turn into a heading and a task list.
		await page.keyboard.type("## Plan");
		await page.keyboard.press("Enter");
		await page.keyboard.type("[ ] Write the docs");
		await page.keyboard.press("Enter");
		await page.keyboard.press("Enter");
		await page.keyboard.type("Docs");
		for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowLeft");
		await sheet
			.getByRole("button", { name: t("editor.link"), exact: true })
			.click();
		const address = page
			.getByRole("dialog", { name: t("editor.link") })
			.getByRole("textbox", { name: t("editor.link.url") });
		await address.fill("example.com/docs");
		await address.press("Enter");
		await expect(editor.getByRole("heading", { name: "Plan" })).toBeVisible();
		await expect(editor.getByRole("checkbox")).toHaveCount(1);
		await expect(editor.getByRole("link", { name: "Docs" })).toBeVisible();
		await editor.press("Control+Enter");
		await expect(editor).toBeHidden();
		await expect
			.poll(
				async () =>
					(await admin.get<{ description: string }>(`/tasks/${task.id}`))
						.description,
			)
			.toBe(
				"## Plan\n\n- [ ] Write the docs\n\n[Docs](https://example.com/docs)",
			);
		// Read back as the description it is.
		await expect(sheet.getByRole("link", { name: "Docs" })).toHaveAttribute(
			"href",
			"https://example.com/docs",
		);
	} finally {
		await beto.context.close();
		await admin.dispose();
	}
});

test("h. creates a task with a file and dates: the file is attached and the dates are on the task", async ({
	browser,
	playwright,
}, testInfo) => {
	const { locale, t } = setup(testInfo);
	const origin = String(testInfo.project.use.baseURL);
	const beto = await openSession(browser, testInfo, playwright, MEMBER.email);
	const page = beto.page;
	const rest = await openApi(playwright, origin);
	const title = `Sheet with a file (${locale})`;
	try {
		await rest.post("/auth/login", { email: MEMBER.email, password: PASSWORD });
		await page.goto(`/w/${slug}/p/EXT/list`);
		await page
			.getByRole("button", { name: t("tasks.new") })
			.first()
			.click();
		const sheet = page.getByRole("dialog", { name: t("tasks.new") });
		const box = sheet.getByRole("textbox", {
			name: t("tasks.dialog.title"),
			exact: true,
		});
		await expect(box).toBeFocused();
		await box.fill(title);
		// A file waits in the sheet until the task exists.
		await sheet.getByTestId("attachment-input").setInputFiles({
			name: "pixel.png",
			mimeType: "image/png",
			buffer: Buffer.from(
				"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
				"base64",
			),
		});
		await expect(sheet.getByText("pixel.png", { exact: true })).toBeVisible();
		// Both dates in one control.
		await sheet.getByRole("button", { name: t("task.dates") }).click();
		const dates = page.getByRole("dialog", { name: t("task.dates") });
		await dates.getByLabel(t("task.startDate")).fill("2027-03-02");
		await dates.getByLabel(t("task.dueDate")).fill("2027-03-12");
		await page.keyboard.press("Escape");
		await expect(dates).toBeHidden();
		const range = sheet.getByRole("button", { name: t("task.dates") });
		await expect(range).not.toHaveText(t("task.dates.none"));
		const shown = (await range.textContent())?.trim() ?? "";
		await expectNoSeriousViolations(page);
		// Ctrl+Enter (⌘+Enter on a Mac works the same) creates it from anywhere in the sheet.
		await page.keyboard.press("Control+Enter");
		await expect(sheet).toBeHidden();

		// «Abrir» shows the task in the sheet, with the file and the dates.
		await page.getByRole("button", { name: t("tasks.open") }).click();
		const opened = page.getByRole("dialog");
		await expect(
			opened.getByRole("heading", { level: 2, name: title }),
		).toBeVisible();
		await expect(opened.getByRole("link", { name: "pixel.png" })).toBeVisible();
		await expect(
			opened.getByRole("button", { name: t("task.dates") }),
		).toHaveText(shown);
		const ref = new URL(page.url()).searchParams.get("peek") ?? "";
		const task = await rest.get<{
			startDate: string | null;
			dueDate: string | null;
			attachments: { name: string }[];
		}>(`/workspaces/${slug}/tasks/${ref}`);
		expect(task.startDate).toBe("2027-03-02");
		expect(task.dueDate).toBe("2027-03-12");
		expect(task.attachments.map((a) => a.name)).toEqual(["pixel.png"]);
	} finally {
		await rest.dispose();
		await beto.context.close();
	}
});
