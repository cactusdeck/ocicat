import { DEFAULT_STATUSES } from "../packages/shared/src/schemas/status";
import {
	ADMIN,
	dictionary,
	expect,
	expectNoSeriousViolations,
	GUEST,
	newContext,
	PASSWORD,
	test,
} from "./support";

test.describe.configure({ mode: "serial" });
// No trace: a failed run would keep the invitation link (its one-time token) in test-results/ and
// in the report CI uploads, from the dialog's field and the guest's navigation. For the same
// reason no step prints the link: it is checked with booleans and opened without `goto`.
test.use({ trace: "off" });

test("account flow: setup, invite, members, sign out and in, reload", async ({
	page,
	browser,
}, testInfo) => {
	const locale = testInfo.project.metadata.locale as "es" | "en";
	const t = dictionary(locale);
	const workspaceName = "Acme";

	await test.step("setup creates the instance and lands on the workspace", async () => {
		await page.goto("/");
		await expect(page).toHaveURL(/\/setup$/);
		await expect(
			page.getByRole("heading", { name: t("auth.setup.title") }),
		).toBeVisible();
		await expectNoSeriousViolations(page);

		await page.getByLabel(t("auth.setup.instanceName")).fill("Acme HQ");
		await page.getByLabel(t("auth.setup.workspaceName")).fill(workspaceName);
		await page.getByLabel(t("auth.setup.name")).fill(ADMIN.name);
		await page.getByLabel(t("auth.login.email")).fill(ADMIN.email);
		await page.getByLabel(t("auth.login.password")).fill(PASSWORD);
		await page.getByRole("button", { name: t("auth.setup.submit") }).click();

		await expect(page).toHaveURL(/\/w\/[^/]+$/);

		// The language of the screen used for setup is the person's language from the start.
		const origin = new URL(page.url()).origin;
		const me = await page.request.get("/api/v1/auth/me", {
			headers: { origin },
		});
		expect((await me.json()).user.locale).toBe(locale);
		await expect(
			page.getByRole("heading", { name: workspaceName }),
		).toBeVisible();
		await page.reload();
		await expect(
			page.getByRole("heading", { name: workspaceName }),
		).toBeVisible();
		await expect(page.getByText(t("projects.empty.title"))).toBeVisible();
		await expectNoSeriousViolations(page);
	});

	const slug = new URL(page.url()).pathname.split("/")[2];
	const membersPath = `/w/${slug}/settings/members`;

	let inviteLink = "";
	await test.step("an admin creates an invitation link", async () => {
		await page.goto(`/w/${slug}/settings/invitations`);
		await page
			.getByRole("button", { name: t("invitations.invite") })
			.first()
			.click();
		const dialog = page.getByRole("dialog", {
			name: t("invitations.dialogTitle"),
		});
		await dialog.getByRole("tab", { name: t("invitations.byLink") }).click();
		await dialog
			.getByRole("button", { name: t("invitations.createLink") })
			.click();
		const link = dialog.getByRole("textbox", {
			name: t("invitations.linkLabel"),
		});
		await expect(link).toBeVisible();
		inviteLink = await link.inputValue();
		expect(
			inviteLink.includes("/invite/"),
			"the field holds an invitation link",
		).toBe(true);
		await dialog.getByRole("button", { name: t("common.done") }).click();
	});

	await test.step("the invited person creates an account in a fresh browser context", async () => {
		const context = await newContext(browser, testInfo);
		try {
			const guest = await context.newPage();
			// Not `goto(inviteLink)`: its step (and its error) would print the link. A page of the
			// same origin first, then the link from inside it.
			await guest.goto("/login");
			await guest.evaluate((href) => window.location.assign(href), inviteLink);
			await expect(
				guest.getByRole("heading", {
					name: t("auth.invite.title", { workspace: workspaceName }),
				}),
			).toBeVisible();
			await guest.getByLabel(t("auth.login.email")).fill(GUEST.email);
			await guest.getByLabel(t("auth.setup.name")).fill(GUEST.name);
			await guest.getByLabel(t("auth.login.password")).fill(PASSWORD);
			await guest
				.getByRole("button", { name: t("auth.invite.create") })
				.click();
			// A boolean: a failed `toHaveURL` would print the address, still the invitation's.
			await expect
				.poll(
					() => new URL(guest.url()).pathname === `/w/${slug}`,
					"the new member lands on the workspace",
				)
				.toBe(true);
			await expect(
				guest.getByRole("heading", { name: workspaceName }),
			).toBeVisible();
			await expect(guest.getByText(t("projects.empty.title"))).toBeVisible();
			// The new person gets the language of the page they signed up from, not the inviter's.
			const me = await guest.request.get("/api/v1/auth/me", {
				headers: { origin: new URL(guest.url()).origin },
			});
			expect((await me.json()).user.locale).toBe(locale);
		} finally {
			await context.close();
		}
	});

	await test.step("the admin sees the new member and makes them a guest", async () => {
		await page.goto(membersPath);
		await expect(
			page.getByRole("heading", { name: t("members.title") }),
		).toBeVisible();
		await expect(
			page.getByRole("row").filter({ hasText: GUEST.email }),
		).toBeVisible();
		await expectNoSeriousViolations(page);

		const roleSelect = page.getByRole("combobox", {
			name: t("members.roleOf", { name: GUEST.name }),
		});
		await expect(roleSelect).toContainText(t("role.member"));
		await roleSelect.click();
		await page.getByRole("option", { name: t("role.guest") }).click();
		await expect(roleSelect).toContainText(t("role.guest"));

		// The change reached the server, not just the screen.
		await page.reload();
		await expect(
			page.getByRole("combobox", {
				name: t("members.roleOf", { name: GUEST.name }),
			}),
		).toContainText(t("role.guest"));
	});

	await test.step("sign out and sign back in", async () => {
		await page
			.getByRole("button", { name: t("shell.user.menu", { name: ADMIN.name }) })
			.click();
		await page.getByRole("menuitem", { name: t("shell.user.logout") }).click();
		await expect(page).toHaveURL(/\/login/);
		await expect(
			page.getByRole("heading", { name: t("auth.login.title") }),
		).toBeVisible();
		await expectNoSeriousViolations(page);

		await page.getByLabel(t("auth.login.email")).fill(ADMIN.email);
		await page.getByLabel(t("auth.login.password")).fill(PASSWORD);
		await page.getByRole("button", { name: t("auth.login.submit") }).click();
		await expect(page).toHaveURL(new RegExp(`/w/${slug}`));
		await expect(
			page.getByRole("heading", { name: workspaceName }),
		).toBeVisible();
	});

	await test.step("reloading the members page keeps the session and the route", async () => {
		await page.goto(membersPath);
		await expect(
			page.getByRole("heading", { name: t("members.title") }),
		).toBeVisible();
		await page.reload();
		await expect(page).toHaveURL(new RegExp(`${membersPath}$`));
		await expect(
			page.getByRole("heading", { name: t("members.title") }),
		).toBeVisible();
		await expect(
			page.getByRole("row").filter({ hasText: GUEST.email }),
		).toBeVisible();
	});
});

test("projects and tasks: create, work a task, grant a guest, administer", async ({
	browser,
}, testInfo) => {
	test.setTimeout(60_000); // a long journey, four browsers at once
	const locale = testInfo.project.metadata.locale as "es" | "en";
	const t = dictionary(locale);
	const statuses = DEFAULT_STATUSES[locale];
	const firstStatus = statuses[0]?.name ?? "";
	const secondStatus = statuses[1]?.name ?? "";
	const workspaceName = "Acme";

	async function signIn(user: { email: string }) {
		const context = await newContext(browser, testInfo);
		try {
			const page = await context.newPage();
			await page.goto("/login");
			await page.getByLabel(t("auth.login.email")).fill(user.email);
			await page.getByLabel(t("auth.login.password")).fill(PASSWORD);
			await page.getByRole("button", { name: t("auth.login.submit") }).click();
			await expect(page).toHaveURL(/\/w\/[^/]+$/);
			return {
				context,
				page,
				slug: new URL(page.url()).pathname.split("/")[2] ?? "",
			};
		} catch (error) {
			await context.close(); // a failed login must not leak its browser context
			throw error;
		}
	}

	type Session = Awaited<ReturnType<typeof signIn>>;
	let ada: Session | undefined;
	let gus: Session | undefined;
	try {
		ada = await signIn(ADMIN);
		const { page, slug } = ada;
		await test.step("a new project suggests its key and opens", async () => {
			await page
				.getByRole("button", { name: t("projects.new") })
				.first()
				.click();
			const dialog = page.getByRole("dialog", {
				name: t("projects.dialog.newTitle"),
			});
			await dialog.getByLabel(t("projects.dialog.name")).fill("Ocicat");
			await expect(dialog.getByLabel(t("projects.dialog.key"))).toHaveValue(
				"OCI",
			);
			await dialog
				.getByRole("button", { name: t("projects.dialog.create") })
				.click();
			// A project opens on its board; this journey works from the list.
			await expect(page).toHaveURL(new RegExp(`/w/${slug}/p/OCI/board$`));
			await expect(
				page.getByRole("heading", { level: 1, name: "Ocicat" }),
			).toBeVisible();
			await expectNoSeriousViolations(page);
			// The board has a "New task" too, and it stays on screen (the address already the
			// list's) while the list's code loads: clicked then, it opened the board's dialog,
			// which went with the board when the list arrived. Wait for the board to go.
			const boardsNew = await page
				.getByRole("button", { name: t("tasks.new") })
				.elementHandle();
			await page
				.getByRole("navigation", { name: t("project.tabs.label") })
				.getByRole("link", { name: t("project.tabs.tasks") })
				.click();
			await expect(page).toHaveURL(new RegExp(`/w/${slug}/p/OCI/list$`));
			await page.waitForFunction((button) => !button?.isConnected, boardsNew);
		});

		await test.step("a task is created with priority and assignee", async () => {
			await page.getByRole("button", { name: t("tasks.new") }).click();
			const dialog = page.getByRole("dialog", { name: t("tasks.new") });
			await dialog
				.getByRole("textbox", { name: t("tasks.dialog.title"), exact: true })
				.fill("Prepare the demo");
			await dialog
				.getByRole("combobox", { name: t("tasks.dialog.priority") })
				.click();
			await page.getByRole("option", { name: t("priority.high") }).click();
			await dialog
				.getByRole("button", { name: t("tasks.dialog.assignees") })
				.click();
			await page.getByRole("checkbox", { name: ADMIN.name }).check();
			await page.keyboard.press("Escape");
			await dialog
				.getByRole("button", { name: t("tasks.dialog.create"), exact: true })
				.click();
			await expect(dialog).toBeHidden();
			const row = page
				.getByRole("list", {
					name: t("tasks.group.list", { group: firstStatus }),
				})
				.getByRole("listitem")
				.filter({ hasText: "OCI-1" });
			await expect(row).toBeVisible();
			await expect(row).toContainText("Prepare the demo");
			await expect(
				row.getByRole("img", {
					name: t("tasks.row.priority", { name: t("priority.high") }),
				}),
			).toBeVisible();
			await expect(row.getByRole("img", { name: ADMIN.name })).toBeVisible();
			await expectNoSeriousViolations(page);
			await row.getByRole("link", { name: "Prepare the demo" }).click();
			// A click opens the side panel; the full page is one more click away.
			await page
				.getByRole("dialog")
				.getByRole("link", { name: t("peek.openFull") })
				.click();
		});

		await test.step("the task page: status, description, sub-task, comment, reaction", async () => {
			await expect(page).toHaveURL(new RegExp(`/w/${slug}/t/OCI-1$`));
			// The badge in the task's own header, not the sidebar link to the same project.
			await expect(
				page.getByRole("main").getByRole("link", { name: "Ocicat" }),
			).toBeVisible();

			await page.getByRole("combobox", { name: t("task.status") }).click();
			await page.getByRole("option", { name: secondStatus }).click();
			await expect(
				page.getByRole("combobox", { name: t("task.status") }),
			).toContainText(secondStatus);

			await page
				.getByRole("button", { name: t("task.description.edit"), exact: true })
				.click();
			// The visual editor opens first; Markdown is typed in its source mode.
			await page
				.getByRole("button", {
					name: t("task.description.markdown"),
					exact: true,
				})
				.click();
			await page
				.getByRole("textbox", { name: t("task.description") })
				.fill("**hello**");
			await page
				.getByRole("button", { name: t("task.description.save") })
				.click();
			await expect(page.locator("strong", { hasText: "hello" })).toBeVisible();

			await page.getByRole("button", { name: t("task.subtasks.add") }).click();
			await page
				.getByRole("textbox", { name: t("task.subtasks.placeholder") })
				.fill("Write the script");
			await page
				.getByRole("button", { name: t("task.subtasks.create"), exact: true })
				.click();
			const subtasks = page.getByRole("region", { name: t("task.subtasks") });
			await expect(subtasks.getByText("OCI-2")).toBeVisible();
			await expect(subtasks.getByText("0/1")).toBeVisible();

			const box = page.getByRole("textbox", {
				name: t("activity.comment.label"),
			});
			await box.click();
			await box.pressSequentially("@Ada");
			await page.getByRole("option", { name: ADMIN.name }).click();
			await box.pressSequentially("done");
			await page
				.getByRole("button", { name: t("activity.comment.submit") })
				.click();
			const timeline = page.getByRole("list", {
				name: t("activity.tabs.comments"),
			});
			await expect(
				timeline.locator(".mention", { hasText: `@${ADMIN.name}` }),
			).toBeVisible();
			await expect(timeline.getByText("done")).toBeVisible();

			await page
				.getByRole("button", { name: t("activity.addReaction") })
				.click();
			await page
				.getByRole("menuitemcheckbox", { name: t("reaction.+1"), exact: true })
				.click();
			await expect(
				page.getByRole("button", { name: t("reaction.+1") }),
			).toContainText("1");

			await page.getByRole("tab", { name: t("activity.tabs.all") }).click();
			await expect(
				page.getByRole("list", { name: t("activity.list") }).getByText(
					t("activity.status", {
						actor: ADMIN.name,
						from: firstStatus,
						to: secondStatus,
					}),
				),
			).toBeVisible();
			await expectNoSeriousViolations(page);
		});

		await test.step("reloading keeps description, sub-task and comment", async () => {
			await page.reload();
			await expect(page.locator("strong", { hasText: "hello" })).toBeVisible();
			await expect(
				page
					.getByRole("region", { name: t("task.subtasks") })
					.getByText("OCI-2"),
			).toBeVisible();
			await expect(
				page
					.getByRole("list", { name: t("activity.tabs.comments") })
					.getByText("done"),
			).toBeVisible();
		});

		await test.step("project settings: statuses and access, then a guest is added", async () => {
			await page.goto(`/w/${slug}/p/OCI`);
			await page
				.getByRole("navigation", { name: t("project.tabs.label") })
				.getByRole("link", { name: t("project.tabs.settings") })
				.click();
			const settingsNav = page.getByRole("navigation", {
				name: t("projectSettings.nav"),
			});
			await settingsNav
				.getByRole("link", { name: t("projectSettings.statuses") })
				.click();
			await expect(
				page.getByRole("heading", { name: t("projectSettings.statuses") }),
			).toBeVisible();
			await expectNoSeriousViolations(page);

			await settingsNav
				.getByRole("link", { name: t("projectSettings.access") })
				.click();
			await expect(
				page.getByRole("heading", { name: t("projectSettings.access") }),
			).toBeVisible();
			await expectNoSeriousViolations(page);

			await page.getByRole("button", { name: t("access.addPerson") }).click();
			await page.getByRole("checkbox", { name: GUEST.name }).check();
			await page.keyboard.press("Escape");
			await page.getByRole("button", { name: t("access.save") }).click();
			await expect(
				page.getByText(t("common.saved"), { exact: true }),
			).toBeVisible();
			await expect(
				page.getByRole("button", {
					name: t("access.removeOf", { name: GUEST.name }),
				}),
			).toBeVisible();
		});

		await test.step("the guest sees the project, can read and comment, cannot change", async () => {
			gus = await signIn(GUEST);
			const g = gus.page;
			await expect(
				g
					.getByRole("navigation", { name: t("shell.nav.projects") })
					.getByRole("link", { name: "Ocicat" }),
			).toBeVisible();
			await g.goto(`/w/${slug}/p/OCI`);
			await expect(
				g.getByRole("heading", { level: 1, name: "Ocicat" }),
			).toBeVisible();
			await expect(g.getByRole("button", { name: t("tasks.new") })).toHaveCount(
				0,
			);

			await g.goto(`/w/${slug}/t/OCI-1`);
			await expect(
				g.getByRole("combobox", { name: t("task.status") }),
			).toBeDisabled();
			const box = g.getByRole("textbox", { name: t("activity.comment.label") });
			await box.fill("seen");
			await g
				.getByRole("button", { name: t("activity.comment.submit") })
				.click();
			await expect(
				g
					.getByRole("list", { name: t("activity.tabs.comments") })
					.getByText("seen"),
			).toBeVisible();
		});

		await test.step("instance administration lists the guest and the space", async () => {
			await page.goto("/admin/people");
			await expect(
				page.getByRole("row").filter({ hasText: GUEST.email }),
			).toBeVisible();
			await expectNoSeriousViolations(page);

			await page.goto("/admin/workspaces");
			const row = page.getByRole("row").filter({ hasText: workspaceName });
			await expect(row).toBeVisible();
			const headers = await page.getByRole("columnheader").allInnerTexts();
			const members = headers.findIndex(
				(text) =>
					text.trim().toLowerCase() ===
					t("admin.workspaces.col.members").toLowerCase(),
			);
			expect(members).toBeGreaterThanOrEqual(0);
			await expect(row.getByRole("cell").nth(members)).toHaveText("2");
			await expectNoSeriousViolations(page);
		});
	} finally {
		await ada?.context.close();
		await gus?.context.close();
	}
});
