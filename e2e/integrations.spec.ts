import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Download, Locator, Page } from "@playwright/test";
import {
	CSV_COLUMNS,
	CSV_COLUMNS_EN,
} from "../packages/shared/src/schemas/export";
import {
	ADMIN,
	type Api,
	day,
	dictionary,
	ensurePerson,
	expect,
	expectNoSeriousViolations,
	openApi,
	openSession,
	type Receiver,
	settled,
	signatureMatches,
	signInAsAdmin,
	startReceiver,
	test,
} from "./support";

/** The byte-order mark a CSV export starts with (written as a code: it is invisible). */
const BOM = String.fromCharCode(0xfeff);

// Integrations (plan 05 of E2), the way an admin meets them: a webhook to a local receiver
// (signed, its body and its history, the page at 360 px), a GitHub repository whose signed pull
// request moves a task to "started" and, merged, to "done" (seen in the task and its history),
// the three sample files of Jira, Linear and Trello imported after reviewing the mapping, the
// workspace exported as JSON and CSV, and a guest who exports a project without milestones.
// Nothing leaves the machine: the webhook goes to a loopback receiver and the GitHub events are
// signed here. Secrets are read from the page and never printed.
test.describe.configure({ mode: "serial" });

const PROJECT = { name: "Wiring", key: "INT" };
const TASK = "Connect the payment to the gateway";
const FORMULA = '=HYPERLINK("https://example.com","click")';
const SHARED = { name: "Shared with guests", key: "CMP" };
const SHARED_TASK = "Shared task";
const GUEST = { name: "Iris Guest", email: "iris@example.com" };
const MILESTONE = "Wiring delivery";
const REPO = "acme/web";
const PR = 12;
const FIXTURES = join(__dirname, "fixtures");

let slug = "";
let workspaceId = "";
let adaId = "";
let projectId = "";
let taskId = "";
let taskRef = "";
let admin: Api | undefined;
let receiver: Receiver | undefined;
let webhookSecret = "";

function setup(testInfo: { project: { metadata: unknown } }) {
	const locale = (testInfo.project.metadata as { locale: "es" | "en" }).locale;
	return { locale, t: dictionary(locale) };
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A message of the page whose number in `{name}` is not known ahead: any digits match there. */
function withNumber(
	t: ReturnType<typeof dictionary>,
	key: Parameters<ReturnType<typeof dictionary>>[0],
	name: string,
	vars: Record<string, string | number> = {},
) {
	const mark = "\u0000";
	const [before, after] = t(key, { ...vars, [name]: mark }).split(mark);
	return new RegExp(
		`${escapeRegExp(before ?? "")}\\d+${escapeRegExp(after ?? "")}`,
	);
}

/** The text of the code block that matches `prefix` (a secret or an address shown once). */
async function shownCode(scope: Page | Locator, prefix: RegExp) {
	const code = scope.locator("code").filter({ hasText: prefix }).first();
	await expect(code).toBeVisible();
	return ((await code.textContent()) ?? "").trim();
}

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

/** The tasks Ada finds in the workspace (every state), with `extra` added to the query. */
function search(extra: Record<string, unknown>) {
	return admin?.post<{
		total: number;
		items: { title: string; assigneeIds: string[] }[];
	}>(`/workspaces/${slug}/tasks/search`, {
		filter: { conditions: [] },
		sort: { field: "dueDate", dir: "asc" },
		today: day(0),
		limit: 200,
		...extra,
	});
}

/** Clicks `trigger` and returns the file it downloads, read as text. */
async function downloaded(page: Page, trigger: Locator) {
	const [file] = await Promise.all([
		page.waitForEvent("download"),
		trigger.click(),
	]);
	return { name: file.suggestedFilename(), text: await textOf(file) };
}

async function textOf(file: Download) {
	const path = await file.path();
	if (!path) throw new Error("the download has no file");
	return readFileSync(path, "utf8");
}

test.beforeAll(async ({ playwright }, testInfo) => {
	const { locale } = setup(testInfo);
	admin = await openApi(playwright, String(testInfo.project.use.baseURL));
	const workspace = await signInAsAdmin(admin, locale);
	slug = workspace.slug;
	workspaceId = workspace.id;
	adaId = (await admin.get<{ user: { id: string } }>("/auth/me")).user.id;
	const project = await admin.post<{ id: string }>(
		`/workspaces/${slug}/projects`,
		PROJECT,
	);
	projectId = project.id;
	const task = await admin.post<{ id: string; ref: string }>("/tasks", {
		projectId,
		title: TASK,
		description: "Private text of the description",
	});
	taskId = task.id;
	taskRef = task.ref;
	await admin.post("/tasks", { projectId, title: FORMULA });
	receiver = await startReceiver();
});

test.afterAll(async () => {
	await receiver?.close();
	await admin?.dispose();
});

test("a. a webhook to a local receiver: signed, its body without texts, its history; the page at 360 px", async ({
	browser,
	playwright,
}, testInfo) => {
	test.setTimeout(180_000);
	const { t } = setup(testInfo);
	const hook = receiver;
	if (!hook) throw new Error("no receiver");
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	try {
		await page.goto(`/w/${slug}/settings/integrations/webhooks`);
		await expect(
			page.getByRole("heading", { name: t("webhooks.title"), exact: true }),
		).toBeVisible();
		await settled(page);
		await expectNoSeriousViolations(page);

		await page.getByRole("button", { name: t("webhooks.add") }).click();
		const dialog = page.getByRole("dialog", {
			name: t("webhooks.form.createTitle"),
		});
		await dialog.getByLabel(t("webhooks.form.url")).fill(hook.url);
		// The receiver is on the loopback: Ada runs the installation and marks it as local.
		await dialog.getByRole("checkbox", { name: t("webhook.local") }).check();
		for (const event of [
			"webhook.event.task.updated",
			"webhook.event.task.status_changed",
		] as const)
			await dialog.getByRole("checkbox", { name: t(event) }).check();
		await settled(page);
		await expectNoSeriousViolations(page);
		await dialog
			.getByRole("button", { name: t("webhooks.form.submitCreate") })
			.click();
		await expect(dialog).toBeHidden();
		const fresh = page.getByRole("status", {
			name: t("webhooks.secret.title"),
		});
		webhookSecret = await shownCode(fresh, /^whsec_/);
		await expectNoSeriousViolations(page);
		await fresh
			.getByRole("button", { name: t("webhooks.secret.dismiss") })
			.click();
		await expect(fresh).toBeHidden();
		const row = page.getByRole("listitem").filter({ hasText: hook.url });
		await expect(row).toContainText(t("webhooks.state.active"));
		await expect(row).toContainText(t("webhooks.local"));

		// "Probar" sends a ping at once and says how it went.
		await row
			.getByRole("button", { name: t("webhooks.testOf", { url: hook.url }) })
			.click();
		await expect(row.getByRole("status")).toHaveText(
			withNumber(t, "webhooks.result.done", "ms", { status: 200 }),
		);
		const ping = await hook.next((r) => r.headers["ocicat-event"] === "ping");
		expect(
			signatureMatches(
				webhookSecret,
				String(ping.headers["ocicat-signature"]),
				ping.body,
			),
		).toBe(true);
		expect(JSON.parse(ping.body)).toMatchObject({
			event: "ping",
			workspaceId,
			projectId: null,
		});

		// A change to a task: one signed `task.updated` that names the field and no text.
		await admin?.patch(`/tasks/${taskId}`, { priority: "high" });
		const call = await hook.next(
			(r) =>
				r.headers["ocicat-event"] === "task.updated" &&
				r.body.includes(taskRef) &&
				r.body.includes('"priority"'),
		);
		expect(
			signatureMatches(
				webhookSecret,
				String(call.headers["ocicat-signature"]),
				call.body,
			),
		).toBe(true);
		expect(call.headers["ocicat-delivery"]).toBeTruthy();
		expect(call.headers["content-type"]).toContain("application/json");
		const body = JSON.parse(call.body);
		expect(body).toMatchObject({
			event: "task.updated",
			workspaceId,
			projectId,
			actor: { id: adaId, name: ADMIN.name, kind: "person" },
			task: {
				id: taskId,
				ref: taskRef,
				title: TASK,
				priority: "high",
				url: `${testInfo.project.use.baseURL}/w/${slug}/t/${taskRef}`,
			},
			changes: ["priority"],
		});
		expect(call.body).not.toContain("Private text");

		// The history lists both deliveries, delivered with their code.
		await row
			.getByRole("button", { name: t("webhooks.historyOf", { url: hook.url }) })
			.click();
		const history = row.getByRole("list", {
			name: t("webhooks.deliveries.title"),
		});
		const updated = history
			.getByRole("listitem")
			.filter({ hasText: t("webhook.event.task.updated") });
		await expect(updated.first()).toContainText(t("webhooks.delivery.done"));
		await expect(updated.first()).toContainText(
			t("webhooks.delivery.status", { status: 200 }),
		);
		await expect(
			history
				.getByRole("listitem")
				.filter({ hasText: t("webhook.event.ping") }),
		).toHaveCount(1);
		await settled(page);
		await expectNoSeriousViolations(page);

		// At 360 px: the list and the dialog fit, nothing scrolls sideways. The "Webhook creado"
		// toast goes first: under the dialog's scrim axe would measure its dimmed text.
		await expect(
			page.getByText(t("webhooks.created"), { exact: true }),
		).toHaveCount(0, { timeout: 15_000 });
		await page.setViewportSize({ width: 360, height: 800 });
		await expect(row).toBeVisible();
		await expectNoSidewaysScroll(page);
		await settled(page);
		await expectNoSeriousViolations(page);
		await row
			.getByRole("button", { name: t("webhooks.actionsOf", { url: hook.url }) })
			.click();
		await page.getByRole("menuitem", { name: t("webhooks.edit") }).click();
		const edit = page.getByRole("dialog", {
			name: t("webhooks.form.editTitle"),
		});
		await expect(edit).toBeVisible();
		await expect(edit.getByLabel(t("webhooks.form.url"))).toHaveValue(hook.url);
		const box = await edit.boundingBox();
		expect(box?.width ?? 999).toBeLessThanOrEqual(360);
		await expectNoSidewaysScroll(page);
		await settled(page);
		await expectNoSeriousViolations(page);
		await edit.getByRole("button", { name: t("common.cancel") }).click();
		await expect(edit).toBeHidden();
	} finally {
		await context.close();
	}
});

test("b. GitHub: a signed pull request moves the task to started, merged to done; seen in the task and its history", async ({
	browser,
	playwright,
}, testInfo) => {
	test.setTimeout(180_000);
	const { t } = setup(testInfo);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	try {
		await page.goto(`/w/${slug}/settings/integrations/github`);
		await expect(
			page.getByRole("heading", { name: t("github.title"), exact: true }),
		).toBeVisible();
		await settled(page);
		await expectNoSeriousViolations(page);
		await page.getByRole("button", { name: t("github.connect") }).click();
		const dialog = page.getByRole("dialog", { name: t("github.form.title") });
		await dialog.getByLabel(t("github.form.label")).fill(REPO);
		await dialog
			.getByRole("button", { name: t("github.form.submit"), exact: true })
			.click();
		await expect(dialog).toBeHidden();
		// The address and the secret, once, with GitHub's steps.
		const fresh = page.getByRole("status", {
			name: t("github.fresh.title", { label: REPO }),
		});
		await expect(
			fresh.getByRole("list", { name: t("github.steps") }),
		).toBeVisible();
		const eventsUrl = await shownCode(
			fresh,
			/\/api\/v1\/integrations\/github\/[^/]+\/events$/,
		);
		const secret = await shownCode(fresh, /^whsec_/);
		await settled(page);
		await expectNoSeriousViolations(page);
		await fresh
			.getByRole("button", { name: t("github.fresh.dismiss") })
			.click();
		await expect(fresh).toBeHidden();

		/** Sends a GitHub event to the address shown, signed with the secret shown. */
		const send = async (event: string, payload: unknown, key = secret) => {
			const body = JSON.stringify(payload);
			const signature = createHmac("sha256", key).update(body).digest("hex");
			return fetch(eventsUrl, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-github-event": event,
					"x-github-delivery": randomUUID(),
					"x-hub-signature-256": `sha256=${signature}`,
				},
				body,
			});
		};
		const pullRequest = (action: string, merged: boolean) => ({
			action,
			pull_request: {
				number: PR,
				title: `${taskRef} Gateway payment`,
				body: "First version of the payment.",
				html_url: `https://github.com/${REPO}/pull/${PR}`,
				state: action === "closed" ? "closed" : "open",
				draft: false,
				merged,
				user: { login: "octocat" },
				head: { ref: "feature/payment" },
			},
			repository: { full_name: REPO, default_branch: "main" },
		});
		const statusOf = async () => {
			const task = await admin?.get<{ statusId: string }>(`/tasks/${taskId}`);
			const statuses = await admin?.get<
				{ id: string; name: string; category: string }[]
			>(`/projects/${projectId}/statuses`);
			return statuses?.find((s) => s.id === task?.statusId);
		};

		// A wrong signature gets the same 404 as an unknown integration, and nothing moves.
		const forged = await send(
			"pull_request",
			pullRequest("opened", false),
			"whsec_wrong",
		);
		expect(forged.status).toBe(404);
		expect((await statusOf())?.category).toBe("unstarted");

		const opened = await send("pull_request", pullRequest("opened", false));
		expect(opened.status).toBe(200);
		expect(await opened.json()).toEqual({ linked: 1, moved: 1 });
		const started = await statusOf();
		expect(started?.category).toBe("started");
		// The move reaches the webhook too: a status change made by the system.
		const moved = await receiver?.next(
			(r) =>
				r.headers["ocicat-event"] === "task.status_changed" &&
				r.body.includes(taskRef),
		);
		expect(
			signatureMatches(
				webhookSecret,
				String(moved?.headers["ocicat-signature"]),
				moved?.body ?? "",
			),
		).toBe(true);
		expect(JSON.parse(moved?.body ?? "{}")).toMatchObject({
			actor: null,
			task: { ref: taskRef, status: { category: "started" } },
		});

		await page.goto(`/w/${slug}/t/${taskRef}`);
		const development = page.getByRole("list", { name: t("task.dev.list") });
		await expect(development).toContainText(t("task.dev.pr.open"));
		await expect(development).toContainText(
			t("task.dev.prName", { repo: REPO, number: PR }),
		);
		await expect(
			development.getByRole("link", {
				name: new RegExp(escapeRegExp(`${taskRef} Gateway payment`)),
			}),
		).toHaveAttribute("href", `https://github.com/${REPO}/pull/${PR}`);
		await page.getByRole("tab", { name: t("activity.tabs.all") }).click();
		await expect(
			page.getByText(
				t("activity.statusByPr", {
					actor: "GitHub",
					to: started?.name ?? "",
					number: PR,
				}),
			),
		).toBeVisible();
		await settled(page);
		await expectNoSeriousViolations(page);

		const merged = await send("pull_request", pullRequest("closed", true));
		expect(merged.status).toBe(200);
		// The link is there already: it changes state, and the task moves.
		expect(await merged.json()).toEqual({ linked: 0, moved: 1 });
		const done = await statusOf();
		expect(done?.category).toBe("done");
		await page.reload();
		await expect(development).toContainText(t("task.dev.pr.merged"));
		await page.getByRole("tab", { name: t("activity.tabs.all") }).click();
		await expect(
			page.getByText(
				t("activity.statusByPr", {
					actor: "GitHub",
					to: done?.name ?? "",
					number: PR,
				}),
			),
		).toBeVisible();
		await settled(page);
		await expectNoSeriousViolations(page);
	} finally {
		await context.close();
	}
});

test("c. the sample files of Jira, Linear and Trello: reviewed, imported, their projects created", async ({
	browser,
	playwright,
}, testInfo) => {
	test.setTimeout(240_000);
	const { t } = setup(testInfo);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	const files = [
		{
			source: "Jira",
			file: "jira.csv",
			projects: [
				{ name: "Acme Web", tasks: 5 },
				{ name: "Operations", tasks: 1 },
			],
			assigned: "Validate CVV",
		},
		{
			source: "Linear",
			file: "linear.csv",
			projects: [
				{ name: "Engineering", tasks: 5 },
				{ name: "Design", tasks: 1 },
			],
			assigned: "Monthly reports",
		},
		{
			source: "Trello",
			file: "trello.json",
			projects: [{ name: "App launch", tasks: 5 }],
			assigned: "Design the home screen",
		},
	];
	try {
		await page.goto(`/w/${slug}/settings/integrations/import`);
		await expect(
			page.getByRole("heading", { name: t("import.title"), exact: true }),
		).toBeVisible();
		await settled(page);
		await expectNoSeriousViolations(page);
		for (const sample of files) {
			await test.step(sample.source, async () => {
				await page.getByRole("radio", { name: sample.source }).check();
				await expect(
					page.getByRole("list", {
						name: t("import.steps", { source: sample.source }),
					}),
				).toBeVisible();
				await page
					.getByLabel(t("import.file"), { exact: true })
					.setInputFiles(join(FIXTURES, sample.file));
				await page.getByRole("button", { name: t("import.upload") }).click();

				// The review: each project with its proposed key, the people with their member.
				await expect(
					page.getByRole("heading", { name: t("import.review.title") }),
				).toBeVisible({ timeout: 30_000 });
				const keys: Record<string, string> = {};
				for (const p of sample.projects) {
					await expect(
						page.getByRole("checkbox", {
							name: t("import.review.include", { name: p.name }),
						}),
					).toBeChecked();
					const key = page.getByRole("textbox", {
						name: t("import.review.keyOf", { name: p.name }),
					});
					await expect(key).toHaveValue(/^[A-Z][A-Z0-9]{1,9}$/);
					keys[p.name] = await key.inputValue();
				}
				// "Ada Admin" of the file is proposed as Ada (same name, only one); Bruno stays unassigned.
				await expect(
					page.getByRole("combobox", {
						name: t("import.review.memberFor", { name: ADMIN.name }),
					}),
				).toHaveText(ADMIN.name);
				await expect(
					page.getByRole("combobox", {
						name: t("import.review.memberFor", { name: "Bruno Diaz" }),
					}),
				).toHaveText(t("import.review.unassigned"));
				await settled(page);
				await expectNoSeriousViolations(page);
				await page.getByRole("button", { name: t("import.start") }).click();

				await expect(
					page.getByRole("heading", { name: t("import.done.title") }),
				).toBeVisible({ timeout: 60_000 });
				const created = page.getByRole("list", {
					name: t("import.done.projects"),
				});
				for (const p of sample.projects)
					await expect(
						created.getByRole("link", {
							name: t("import.projectLink", {
								name: p.name,
								key: keys[p.name] ?? "",
							}),
						}),
					).toBeVisible();
				await settled(page);
				await expectNoSeriousViolations(page);

				// The projects exist with their tasks; Ada has the task of "Ada Admin".
				const projects = await admin?.get<
					{ id: string; name: string; key: string }[]
				>(`/workspaces/${slug}/projects`);
				for (const p of sample.projects) {
					const made = projects?.find((x) => x.key === keys[p.name]);
					expect(made?.name).toBe(p.name);
					const found = await search({ projectId: made?.id });
					expect(found?.total).toBe(p.tasks);
				}
				const mine = await search({
					filter: { conditions: [], q: sample.assigned },
				});
				expect(
					mine?.items.find((x) => x.title === sample.assigned)?.assigneeIds,
				).toEqual([adaId]);

				await page.getByRole("button", { name: t("import.again") }).click();
				await expect(
					page.getByRole("heading", { name: t("import.source") }),
				).toBeVisible();
			});
		}
		// The three are kept in the history; a finished one opens again with its projects.
		await page.goto(`/w/${slug}/settings/integrations/import`);
		for (const sample of files)
			await expect(
				page.getByRole("button", {
					name: t("import.history.open", { name: sample.file }),
				}),
			).toBeVisible();
		await page
			.getByRole("button", {
				name: t("import.history.open", { name: "trello.json" }),
			})
			.click();
		await expect(
			page.getByRole("heading", { name: t("import.done.title") }),
		).toBeVisible();
		await page
			.getByRole("list", { name: t("import.done.projects") })
			.getByRole("link")
			.click();
		await expect(page).toHaveURL(new RegExp(`/w/${escapeRegExp(slug)}/p/`));
		await expect(
			page.getByRole("heading", { name: "App launch", level: 1 }),
		).toBeVisible();
	} finally {
		await context.close();
	}
});

test("d. the workspace exported as JSON and CSV, with what the admin sees", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t, locale } = setup(testInfo);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	try {
		await page.goto(`/w/${slug}/settings/integrations/export`);
		await expect(
			page.getByRole("heading", { name: t("export.title"), exact: true }),
		).toBeVisible();
		await settled(page);
		await expectNoSeriousViolations(page);

		const json = await downloaded(
			page,
			page.getByRole("link", { name: t("export.json") }),
		);
		expect(json.name).toMatch(
			new RegExp(`^ocicat-${escapeRegExp(slug)}-\\d{4}-\\d{2}-\\d{2}\\.json$`),
		);
		const doc = JSON.parse(json.text) as {
			format: string;
			version: number;
			scope: string;
			members: { email: string }[];
			projects: { key: string }[];
			tasks: {
				ref: string;
				title: string;
				links: { url: string; state: string }[];
			}[];
		};
		expect(doc).toMatchObject({
			format: "ocicat-export",
			version: 1,
			scope: "workspace",
		});
		expect(doc.members.map((m) => m.email)).toContain(ADMIN.email);
		expect(doc.projects.map((p) => p.key)).toContain(PROJECT.key);
		const exported = doc.tasks.find((x) => x.ref === taskRef);
		expect(exported?.title).toBe(TASK);
		expect(exported?.links).toEqual([
			expect.objectContaining({
				url: `https://github.com/${REPO}/pull/${PR}`,
				state: "merged",
			}),
		]);
		// The imported tasks are in it too.
		expect(doc.tasks.some((x) => x.title === "Validate CVV")).toBe(true);

		const csv = await downloaded(
			page,
			page.getByRole("link", { name: t("export.csv") }),
		);
		expect(csv.name).toMatch(
			new RegExp(`^ocicat-${escapeRegExp(slug)}-\\d{4}-\\d{2}-\\d{2}\\.csv$`),
		);
		expect(csv.text.startsWith(BOM)).toBe(true);
		const lines = csv.text.slice(1).split("\r\n");
		expect(lines[0]).toBe(
			(locale === "en" ? CSV_COLUMNS_EN : CSV_COLUMNS).join(","),
		);
		expect(lines.some((l) => l.includes(`,${taskRef},`))).toBe(true);
		// A title that starts like a formula goes out with a quote in front: no spreadsheet runs it.
		expect(csv.text).toContain(
			`"'=HYPERLINK(""https://example.com"",""click"")"`,
		);
		expect(csv.text).not.toContain(`,"=HYPERLINK`);
	} finally {
		await context.close();
	}
});

test("e. a guest exports the project they were given: no milestones, no e-mails", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t, locale } = setup(testInfo);
	const api = admin;
	if (!api) throw new Error("no admin");
	const guestId = await ensurePerson(
		api,
		playwright,
		slug,
		GUEST,
		"guest",
		locale,
	);
	const shared = await api.post<{ id: string }>(
		`/workspaces/${slug}/projects`,
		{ ...SHARED, memberIds: [guestId] },
	);
	const sharedId = shared.id;
	const task = await api.post<{ id: string }>("/tasks", {
		projectId: sharedId,
		title: SHARED_TASK,
		assigneeIds: [adaId],
	});
	const milestone = await api.post<{ id: string }>(
		`/workspaces/${slug}/milestones`,
		{ name: MILESTONE },
	);
	await api.patch(`/tasks/${task.id}`, { milestoneId: milestone.id });

	// Ada's own export of the project names the milestone: the guest's must not.
	const own = await api.request.get(`/api/v1/projects/${sharedId}/export.json`);
	expect(own.ok()).toBe(true);
	expect(await own.text()).toContain(MILESTONE);

	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		GUEST.email,
	);
	try {
		await page.goto(`/w/${slug}/p/${SHARED.key}`);
		const menu = page.getByRole("button", { name: t("project.export") });
		await expect(menu).toBeVisible();
		await settled(page);
		await expectNoSeriousViolations(page);
		await menu.click();
		await expect(
			page.getByRole("menuitem", { name: t("export.json") }),
		).toBeVisible();
		// The open menu hides the rest of the page from assistive technology (aria-hidden while it
		// keeps the focus): the menu itself is what is checked.
		await settled(page);
		await expectNoSeriousViolations(page, "[role=menu]");
		const json = await downloaded(
			page,
			page.getByRole("menuitem", { name: t("export.json") }),
		);
		expect(json.name).toMatch(
			new RegExp(`^ocicat-${SHARED.key}-\\d{4}-\\d{2}-\\d{2}\\.json$`),
		);
		const doc = JSON.parse(json.text) as Record<string, unknown> & {
			tasks: { title: string }[];
		};
		expect(doc.scope).toBe("project");
		expect(doc.tasks.map((x) => x.title)).toEqual([SHARED_TASK]);
		expect("milestones" in doc).toBe(false);
		expect("members" in doc).toBe(false);
		expect(json.text).not.toContain(MILESTONE);
		expect(json.text).not.toContain("@example.com");

		await menu.click();
		const csv = await downloaded(
			page,
			page.getByRole("menuitem", { name: t("export.csv") }),
		);
		const columns = locale === "en" ? CSV_COLUMNS_EN : CSV_COLUMNS;
		const milestoneColumn = columns[CSV_COLUMNS.indexOf("Hito")];
		expect(csv.text.slice(1).split("\r\n")[0]).toBe(
			columns.filter((c) => c !== milestoneColumn).join(","),
		);
		expect(csv.text).toContain(SHARED_TASK);
		expect(csv.text).not.toContain(MILESTONE);
		expect(csv.text).not.toContain("@example.com");

		// What the guest was not given stays out: another project's export is the same 404.
		const other = await page.request.get(
			`/api/v1/projects/${projectId}/export.json`,
		);
		expect(other.status()).toBe(404);
	} finally {
		await context.close();
	}
});
