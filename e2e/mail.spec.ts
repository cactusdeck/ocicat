import { DEFAULT_STATUSES } from "../packages/shared/src/schemas/status";
import {
	ADMIN,
	type Api,
	dictionary,
	ensurePerson,
	expect,
	expectNoSeriousViolations,
	keepMoreDetailsOpen,
	MEMBER,
	openApi,
	openSession,
	PASSWORD,
	type ReceivedMail,
	type SmtpReceiver,
	signInAsAdmin,
	startSmtpReceiver,
	test,
} from "./support";

// Runs on servers of its own (see playwright.config.ts): no OCICAT_SMTP_URL, a notice waits 4 s
// to be grouped and the mail job runs every second. Every message goes to a loopback SMTP
// receiver of this spec; nothing leaves the machine. Links in the mails carry one-time tokens,
// so the spec never prints a mail or a link.

const PIA = { name: "Pia Prado", email: "pia@example.com" };
const OLGA = { name: "Olga Ortiz", email: "olga@example.com" };
const DONE = DEFAULT_STATUSES.es.findIndex((s) => s.category === "done");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("mail: SMTP from the screen, verification, grouped notices, unsubscribe, privacy and the daily digest", async ({
	browser,
	playwright,
}, testInfo) => {
	test.setTimeout(240_000);
	const locale = testInfo.project.metadata.locale as "es" | "en";
	const t = dictionary(locale);
	const origin = String(testInfo.project.use.baseURL);

	/** The link to `path` in the mail's text; the error never shows it (tokens). */
	const linkIn = (mail: ReceivedMail, path: string) => {
		const found = new RegExp(
			`${escapeRegExp(origin)}${path}[A-Za-z0-9_%.-]+`,
		).exec(mail.text)?.[0];
		if (!found) throw new Error(`the mail has no ${path} link`);
		return found;
	};
	const to = (email: string) => (mail: ReceivedMail) => mail.to.includes(email);
	const taskUrl = (slug: string, ref: string) =>
		`${origin}/w/${encodeURIComponent(slug)}/t/${encodeURIComponent(ref)}`;

	const smtp: SmtpReceiver = await startSmtpReceiver();
	const apis: Api[] = [];
	const contexts: { close(): Promise<void> }[] = [];
	const signedIn = async (email: string) => {
		const api = await openApi(playwright, origin);
		apis.push(api);
		await api.post("/auth/login", { email, password: PASSWORD });
		return api;
	};
	const session = async (email: string) => {
		const opened = await openSession(browser, testInfo, playwright, email);
		contexts.push(opened.context);
		return opened.page;
	};

	try {
		const admin = await openApi(playwright, origin);
		apis.push(admin);
		const workspace = await signInAsAdmin(admin, locale);
		const slug = workspace.slug;
		const adminPage = await session(ADMIN.email);

		let piaInvite = "";
		await test.step("without SMTP an invitation by email still gives the link", async () => {
			await adminPage.goto(`/w/${slug}/settings/invitations`);
			await adminPage
				.getByRole("button", { name: t("invitations.invite") })
				.first()
				.click();
			const dialog = adminPage.getByRole("dialog", {
				name: t("invitations.dialogTitle"),
			});
			await dialog
				.getByRole("textbox", { name: t("auth.login.email") })
				.fill(PIA.email);
			await dialog.getByRole("button", { name: t("invitations.send") }).click();
			await expect(dialog.getByText(t("invitations.noMail"))).toBeVisible();
			const link = dialog.getByRole("textbox", {
				name: t("invitations.linkLabel"),
			});
			piaInvite = await link.inputValue();
			expect(piaInvite.includes("/invite/")).toBe(true);
			await expectNoSeriousViolations(adminPage);
			await dialog.getByRole("button", { name: t("common.done") }).click();

			const guest = await openApi(playwright, origin);
			apis.push(guest);
			await guest.post(
				`/invitations/by-token/${piaInvite.split("/").pop()}/accept`,
				{ name: PIA.name, password: PASSWORD, locale },
			);
			// Accepted from a link nobody mailed: the address is not proven.
			const me = await guest.get<{ user: { emailVerified: boolean } }>(
				"/auth/me",
			);
			expect(me.user.emailVerified).toBe(false);
			expect(smtp.messages.length).toBe(0);
		});

		const piaId = await ensurePerson(
			admin,
			playwright,
			slug,
			PIA,
			"member",
			locale,
		);
		const betoId = await ensurePerson(
			admin,
			playwright,
			slug,
			MEMBER,
			"member",
			locale,
		);
		const beto = await signedIn(MEMBER.email);

		// Two projects every member can read; "Confidential" is restricted later on.
		const newProject = async (name: string, key: string) =>
			admin.post<{ id: string; statuses: { id: string }[] }>(
				`/workspaces/${slug}/projects`,
				{ name, key, memberIds: [] },
			);
		const newTask = async (
			api: Api,
			project: { id: string; statuses: { id: string }[] },
			title: string,
			assigneeIds: string[] = [],
		) =>
			api.post<{ id: string; ref: string }>("/tasks", {
				projectId: project.id,
				title,
				statusId: project.statuses[0]?.id,
				assigneeIds,
			});
		const open = await newProject("Mailroom", "COR");
		const hidden = await newProject("Confidential", "PRV");
		const followed = await newTask(admin, open, "Review the newsletter");
		const secret = await newTask(admin, hidden, "Secret plan");

		await test.step("the admin sets SMTP up on the screen and the test mail arrives", async () => {
			await adminPage.goto("/admin/mail");
			await expect(
				adminPage.getByRole("heading", {
					name: t("admin.mail.title"),
					exact: true,
				}),
			).toBeVisible();
			await expect(adminPage.getByText(t("admin.mail.none"))).toBeVisible();
			const form = adminPage.getByRole("form", { name: t("admin.mail.form") });
			await form.getByLabel(t("admin.mail.host")).fill(smtp.host);
			await form.getByLabel(t("admin.mail.port")).fill(String(smtp.port));
			await form
				.getByRole("combobox", { name: t("admin.mail.security") })
				.click();
			await adminPage
				.getByRole("option", { name: t("admin.mail.security.none") })
				.click();
			await form
				.getByLabel(t("admin.mail.fromAddress"))
				.fill("ocicat@example.com");
			await form.getByLabel(t("admin.mail.fromName")).fill("Ocicat e2e");
			await form.getByRole("button", { name: t("common.save") }).click();
			await expect(
				adminPage.getByText(t("common.saved")).first(),
			).toBeVisible();

			await adminPage
				.getByRole("button", { name: t("admin.mail.test") })
				.click();
			await expect(
				adminPage.getByText(t("admin.mail.testSent", { email: ADMIN.email })),
			).toBeVisible();
			await smtp.next(to(ADMIN.email));
			await expectNoSeriousViolations(adminPage);
		});

		const pia = await session(PIA.email);
		await test.step("a person verifies their email with the link they receive", async () => {
			await pia.goto("/settings/profile");
			await expect(pia.getByText(t("profile.verify.text"))).toBeVisible();
			await expectNoSeriousViolations(pia);
			await pia.getByRole("button", { name: t("profile.verify.send") }).click();
			await expect(
				pia.getByText(t("profile.verify.sent", { email: PIA.email })),
			).toBeVisible();
			const mail = await smtp.next(
				(m) => to(PIA.email)(m) && m.text.includes("/verify-email/"),
			);
			await pia.goto(linkIn(mail, "/verify-email/"));
			await expect(
				pia.getByRole("heading", { name: t("auth.verifyEmail.doneTitle") }),
			).toBeVisible();
			await expectNoSeriousViolations(pia);
		});

		await test.step("they turn on mail for comments and follow a task", async () => {
			await pia
				.getByRole("link", { name: t("auth.emailLinks.toNotifications") })
				.click();
			const comments = pia.getByRole("switch", {
				name: t("notify.kind.comment"),
			});
			await expect(comments).toBeEnabled();
			await expect(comments).not.toBeChecked();
			const saved = pia.waitForResponse(
				(r) =>
					r.url().endsWith("/api/v1/auth/me") &&
					r.request().method() === "PATCH",
			);
			await comments.click();
			expect((await saved).ok()).toBe(true);
			await expect(comments).toBeChecked();
			await expectNoSeriousViolations(pia);

			// Epic and parent are under «Más detalles»: open, as someone who left it open sees them.
			await keepMoreDetailsOpen(pia.context());
			await pia.goto(`/w/${slug}/t/${followed.ref}`);
			const follow = pia.getByRole("button", {
				name: t("follow.task.follow"),
			});
			await expect(follow).toHaveAttribute("aria-pressed", "false");
			await follow.click();
			await expect(follow).toHaveAttribute("aria-pressed", "true");
			await pia.reload();
			await expect(follow).toHaveAttribute("aria-pressed", "true");
			// The task page has loaded its project too: until then its epic and parent fields are
			// dimmed, disabled controls, which axe reads as text without contrast.
			for (const none of ["task.epic.none", "task.parent.none"] as const)
				await expect(
					pia.getByRole("button").filter({ hasText: t(none) }),
				).toBeEnabled();
			await expectNoSeriousViolations(pia);
		});

		let olgaMails = 0;
		await test.step("someone who loses access to a project gets no mail from it", async () => {
			// Invited by email now that there is mail: the invitation arrives, and accepting it
			// from that mail proves the address.
			const invited = await admin.post<{ emailed: boolean }>(
				`/workspaces/${slug}/invitations`,
				{ email: OLGA.email, role: "member" },
			);
			expect(invited.emailed).toBe(true);
			const invitation = await smtp.next(
				(m) => to(OLGA.email)(m) && m.text.includes("/invite/"),
			);
			const olga = await openApi(playwright, origin);
			apis.push(olga);
			await olga.post(
				`/invitations/by-token/${linkIn(invitation, "/invite/").split("/").pop()}/accept`,
				{ name: OLGA.name, password: PASSWORD, locale },
			);
			const me = await olga.get<{ user: { emailVerified: boolean } }>(
				"/auth/me",
			);
			expect(me.user.emailVerified).toBe(true);
			await olga.patch("/auth/me", {
				notifyPrefs: { email: { comment: true, status: true, created: true } },
			});
			await olga.put(`/projects/${hidden.id}/subscription`, {});
			await olga.put(`/tasks/${secret.id}/subscription`, {});

			// While she can read it, a comment reaches her.
			await beto.post(`/tasks/${secret.id}/comments`, {
				body: "First step of the plan",
			});
			const allowed = await smtp.next(
				(m) => to(OLGA.email)(m) && m.text.includes(taskUrl(slug, secret.ref)),
			);
			expect(allowed.headers["list-unsubscribe"]).toBeTruthy();

			// Then the project becomes private without her: comments, a new task and a close say nothing.
			await admin.put(`/projects/${hidden.id}/access`, {
				visibility: "restricted",
				teamIds: [],
				memberIds: [betoId],
			});
			await beto.post(`/tasks/${secret.id}/comments`, {
				body: "Second step of the plan",
			});
			await newTask(beto, hidden, "Another secret plan");
			await beto.patch(`/tasks/${secret.id}`, {
				statusId: hidden.statuses[DONE]?.id,
			});
			olgaMails = smtp.messages.filter(to(OLGA.email)).length;
			// The invitation and that one comment; the last step checks nothing else came.
			expect(olgaMails).toBe(2);
		});

		let grouped: ReceivedMail | undefined;
		await test.step("another person comments twice: one grouped mail after the wait, with the task link", async () => {
			const before = smtp.messages.filter(to(PIA.email)).length;
			await beto.post(`/tasks/${followed.id}/comments`, {
				body: "Shall we review it today?",
			});
			await beto.post(`/tasks/${followed.id}/comments`, {
				body: "I uploaded the draft.",
			});
			const url = taskUrl(slug, followed.ref);
			grouped = await smtp.next(
				(m) => to(PIA.email)(m) && m.text.includes(url),
			);
			// Both comments in the one mail, one line each.
			const line = `${followed.ref} · Review the newsletter`;
			expect(grouped.text.split(line).length - 1).toBe(2);
			expect(grouped.headers["list-unsubscribe-post"]).toBe(
				"List-Unsubscribe=One-Click",
			);
			expect(smtp.messages.filter(to(PIA.email)).length).toBe(before + 1);

			await pia.goto(url);
			await expect(
				pia.getByRole("heading", {
					name: "Review the newsletter",
					exact: true,
				}),
			).toBeVisible();
		});

		await test.step("the unsubscribe link turns that kind off", async () => {
			if (!grouped) throw new Error("no grouped mail");
			await pia.goto(linkIn(grouped, "/unsubscribe/"));
			await expect(
				pia.getByRole("heading", { name: t("auth.unsubscribe.title") }),
			).toBeVisible();
			await expectNoSeriousViolations(pia);
			await pia
				.getByRole("button", { name: t("auth.unsubscribe.submit") })
				.click();
			await expect(
				pia.getByRole("heading", { name: t("auth.unsubscribe.doneTitle") }),
			).toBeVisible();
			await expect(
				pia.getByText(t("auth.unsubscribe.doneKinds")),
			).toBeVisible();
			await expect(
				pia.getByText(t("notify.kind.comment"), { exact: true }),
			).toBeVisible();
			await expectNoSeriousViolations(pia);

			await pia.goto("/settings/profile#notifications");
			await expect(
				pia.getByRole("switch", { name: t("notify.kind.comment") }),
			).not.toBeChecked();
			// Mentions and assignments still come by mail.
			await expect(
				pia.getByRole("switch", { name: t("notify.kind.assigned") }),
			).toBeChecked();

			// A comment now stays in the inbox; an assignment right after it is mailed alone.
			await beto.post(`/tasks/${followed.id}/comments`, {
				body: "Another comment",
			});
			const assigned = await newTask(beto, open, "Call the printer", [piaId]);
			const mail = await smtp.next(
				(m) => to(PIA.email)(m) && m.text.includes(taskUrl(slug, assigned.ref)),
			);
			expect(mail.text.includes(taskUrl(slug, followed.ref))).toBe(false);
		});

		await test.step("the daily digest at the current hour of the installation's zone arrives on the next sweep", async () => {
			const now = new Date();
			const hour = `${String(now.getUTCHours()).padStart(2, "0")}:00`;
			const today = now.toISOString().slice(0, 10);
			await expect(
				pia.getByText(t("notify.digest.zone", { zone: "UTC" })),
			).toBeVisible();
			const hourPicker = pia.getByRole("combobox", {
				name: t("notify.digest.hour"),
			});
			if (!(await hourPicker.textContent())?.includes(hour)) {
				await hourPicker.click();
				const saved = pia.waitForResponse(
					(r) =>
						r.url().endsWith("/api/v1/auth/me") &&
						r.request().method() === "PATCH",
				);
				await pia.getByRole("option", { name: hour }).click();
				expect((await saved).ok()).toBe(true);
			}
			await expect(hourPicker).toContainText(hour);
			const digest = pia.getByRole("switch", { name: t("notify.digest") });
			await digest.click();
			await expect(digest).toBeChecked();
			await expectNoSeriousViolations(pia);

			const mail = await smtp.next(
				(m) => to(PIA.email)(m) && m.subject.includes(today),
			);
			expect(mail.text.includes(taskUrl(slug, followed.ref))).toBe(true);
		});

		await test.step("nothing was sent twice, and nothing more to the one without access", async () => {
			// A few more passes of the mail job (every second): anything left would go out now.
			await sleep(3_000);
			expect(smtp.messages.filter(to(ADMIN.email)).length).toBe(1);
			// Verification, the grouped notices, the assignment and the digest.
			expect(smtp.messages.filter(to(PIA.email)).length).toBe(4);
			expect(smtp.messages.filter(to(OLGA.email)).length).toBe(olgaMails);
			expect(smtp.messages.filter(to(MEMBER.email)).length).toBe(0);
		});
	} finally {
		for (const context of contexts) await context.close();
		for (const api of apis) await api.dispose();
		await smtp.close();
	}
});
