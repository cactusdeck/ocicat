import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import en from "../apps/web/src/i18n/en";
import es from "../apps/web/src/i18n/es";

type Key = keyof typeof es;
const dictionaries = { es, en };

const PASSWORD = "correct horse battery";
const ADMIN = { name: "Ada Admin", email: "ada@example.com" };
const GUEST = { name: "Gus Guest", email: "gus@example.com" };

/** Text the page shows for `key`, in the language this project runs in. */
function dictionary(locale: "es" | "en") {
	return (key: Key, vars: Record<string, string> = {}) =>
		dictionaries[locale][key].replace(
			/\{(\w+)\}/g,
			(_, name) => vars[name] ?? "",
		);
}

async function expectNoSeriousViolations(page: Page) {
	const { violations } = await new AxeBuilder({ page }).analyze();
	const serious = violations.filter(
		(v) => v.impact === "serious" || v.impact === "critical",
	);
	expect(
		serious.map(
			(v) =>
				`${v.id}: ${v.nodes.map((n) => `${n.html} :: ${n.failureSummary}`).join(" | ")}`,
		),
	).toEqual([]);
}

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
		await expect(page.getByText(t("home.empty.title"))).toBeVisible();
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
		expect(inviteLink).toMatch(/\/invite\//);
		await dialog.getByRole("button", { name: t("common.done") }).click();
	});

	await test.step("the invited person creates an account in a fresh browser context", async () => {
		const context = await browser.newContext({ ...testInfo.project.use });
		try {
			const guest = await context.newPage();
			await guest.goto(inviteLink);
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
			await expect(guest).toHaveURL(new RegExp(`/w/${slug}$`));
			await expect(
				guest.getByRole("heading", { name: workspaceName }),
			).toBeVisible();
			await expect(guest.getByText(t("home.empty.title"))).toBeVisible();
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
