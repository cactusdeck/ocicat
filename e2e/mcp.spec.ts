import { createServer } from "node:http";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type {
	OAuthClientInformationMixed,
	OAuthClientMetadata,
	OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Page } from "@playwright/test";
import {
	ADMIN,
	type Api,
	callTool,
	connectMcp,
	dictionary,
	expect,
	expectNoSeriousViolations,
	newContext,
	openApi,
	openSession,
	PASSWORD,
	type SeededProject,
	seedProject,
	signatureMatches,
	signInAsAdmin,
	startReceiver,
	test,
} from "./support";

// An agent as an MCP client of the SDK sees Ocicat, and Ada's browser, open the whole time, as
// the place where its work shows: a personal token limited to OCI, the project WEB it must not
// see, the OAuth consent, an agent member with a webhook, undoing the session, and revoking.
// Everything the agent does goes over HTTP to `/mcp`; everything Ada does goes through the screens.
test.describe.configure({ mode: "serial" });

const CLIENT = "test client";
const TOKEN_NAME = "Ada laptop";
const SECRET_TITLE = "Secret web";

/** Registers, authorizes in the browser and exchanges the code, as the SDK drives it. */
class TestOAuthProvider implements OAuthClientProvider {
	authorizationUrl: URL | null = null;
	private info: OAuthClientInformationMixed | undefined;
	private saved: OAuthTokens | undefined;
	private verifier = "";
	constructor(readonly redirect: string) {}
	get redirectUrl() {
		return this.redirect;
	}
	get clientMetadata(): OAuthClientMetadata {
		return {
			client_name: CLIENT,
			redirect_uris: [this.redirect],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		};
	}
	clientInformation() {
		return this.info;
	}
	saveClientInformation(info: OAuthClientInformationMixed) {
		this.info = info;
	}
	tokens() {
		return this.saved;
	}
	saveTokens(tokens: OAuthTokens) {
		this.saved = tokens;
	}
	saveCodeVerifier(verifier: string) {
		this.verifier = verifier;
	}
	codeVerifier() {
		return this.verifier;
	}
	redirectToAuthorization(url: URL) {
		this.authorizationUrl = url;
	}
}

/** A loopback page for the OAuth redirect: resolves with the `code` the browser brings. */
async function startCallback() {
	let deliver: (params: URLSearchParams) => void = () => {};
	const arrived = new Promise<URLSearchParams>((resolve) => {
		deliver = resolve;
	});
	const server = createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		res.writeHead(200, { "content-type": "text/plain" });
		res.end("ok");
		if (url.pathname === "/callback") deliver(url.searchParams);
	});
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	const { port } = server.address() as { port: number };
	return {
		url: `http://127.0.0.1:${port}/callback`,
		arrived,
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}

let slug = "";
let workspaceId = "";
let main: SeededProject;
let web: SeededProject;

function setup(testInfo: { project: { metadata: unknown } }) {
	const locale = (testInfo.project.metadata as { locale: "es" | "en" }).locale;
	return { locale, t: dictionary(locale) };
}

test.beforeAll(async ({ playwright }, testInfo) => {
	const { locale } = setup(testInfo);
	const admin = await openApi(playwright, String(testInfo.project.use.baseURL));
	try {
		const workspace = await signInAsAdmin(admin, locale);
		slug = workspace.slug;
		workspaceId = workspace.id;
		// OCI is the project the account journey made (OCI-1 and more): reuse it; alone, make it.
		const projects = await admin.get<{ id: string; key: string }[]>(
			`/workspaces/${slug}/projects`,
		);
		const existing = projects.find((p) => p.key === "OCI");
		if (existing) {
			const statuses = await admin.get<{ id: string }[]>(
				`/projects/${existing.id}/statuses`,
			);
			main = {
				id: existing.id,
				key: "OCI",
				statusIds: statuses.map((s) => s.id),
				refs: ["OCI-1"],
			};
		} else {
			main = await seedProject(admin, slug, { name: "Ocicat", key: "OCI" }, [
				{ title: "Agent base task" },
			]);
		}
		// WEB is the project the token must not see; a rerun on the same data reuses it.
		const known = projects.find((p) => p.key === "WEB");
		if (known) {
			const tasks = await admin.get<{ items: { ref: string }[] }>(
				`/projects/${known.id}/tasks`,
			);
			web = {
				id: known.id,
				key: "WEB",
				statusIds: [],
				refs: [tasks.items[0]?.ref ?? "WEB-1"],
			};
		} else {
			web = await seedProject(admin, slug, { name: "Web site", key: "WEB" }, [
				{ title: SECRET_TITLE },
			]);
		}
	} finally {
		await admin.dispose();
	}
});

/** The `<code>` block that shows a secret (a token or a webhook secret) after it is made. */
async function shownSecret(page: Page, prefix: RegExp) {
	const code = page.locator("code").filter({ hasText: prefix }).first();
	await expect(code).toBeVisible();
	return ((await code.textContent()) ?? "").trim();
}

test("an agent works over MCP with a token, OAuth and a webhook; Ada sees it live and undoes it", async ({
	browser,
	playwright,
}, testInfo) => {
	test.setTimeout(240_000);
	const { t } = setup(testInfo);
	const origin = String(testInfo.project.use.baseURL);
	const ada = await openSession(browser, testInfo, playwright, ADMIN.email);
	const page = ada.page;
	const clients: Client[] = [];
	const receiver = await startReceiver();
	const callback = await startCallback();
	let rest: Api | undefined;
	try {
		rest = await openApi(playwright, origin);
		await rest.post("/auth/login", { email: ADMIN.email, password: PASSWORD });

		let token = "";
		let newRef = "";
		await test.step("a. Ada makes a write token limited to OCI on the Agents and MCP screen", async () => {
			await page.goto(`/w/${slug}/settings/agents`);
			await expect(
				page.getByRole("heading", { name: t("agents.connect.title") }),
			).toBeVisible();
			await expectNoSeriousViolations(page);
			await page
				.getByRole("button", { name: t("agents.create.open") })
				.first()
				.click();
			const dialog = page.getByRole("dialog", {
				name: t("agents.create.title"),
			});
			await dialog.getByLabel(t("agents.create.name")).fill(TOKEN_NAME);
			await dialog
				.getByRole("radio", { name: new RegExp(t("agents.scope.write")) })
				.check();
			await dialog
				.getByRole("radio", { name: t("agents.projects.some") })
				.check();
			await dialog
				.getByRole("button", { name: t("agents.projects.picker") })
				.click();
			await page.getByRole("checkbox", { name: /\(OCI\)/ }).check();
			await page.keyboard.press("Escape");
			await expectNoSeriousViolations(page);
			await dialog
				.getByRole("button", { name: t("agents.create.submit") })
				.click();
			token = await shownSecret(page, /^ocicat_pat_/);
			expect(/^ocicat_pat_[A-Za-z0-9]{8}_[A-Za-z0-9]{32}$/.test(token)).toBe(
				true,
			);
			await expectNoSeriousViolations(page);
			await page
				.getByRole("button", { name: t("agents.fresh.dismiss") })
				.click();
			// Not a locator on the secret: a failing trace would print it.
			expect((await page.content()).includes(token)).toBe(false);
		});

		// The agent: a real client of the SDK, over HTTP, with the token Ada just copied.
		const agent = await connectMcp(origin, token, CLIENT);
		clients.push(agent);

		await test.step("the agent lists tools, searches and creates a task; Ada's board shows it with no reload", async () => {
			await page.goto(`/w/${slug}/p/OCI/board`);
			await expect(page.locator("section[id^=column-]").first()).toBeVisible();
			const { tools } = await agent.listTools();
			const names = tools.map((tool) => tool.name);
			expect(names).toEqual(
				expect.arrayContaining([
					"search_issues",
					"get_issue",
					"create_issue",
					"update_issue",
					"add_comment",
					"claim_issue",
					"my_queue",
					"undo",
				]),
			);
			const found = await callTool(agent, "search_issues", { project: "OCI" });
			expect(found.ok, found.text).toBe(true);
			expect(found.text).toContain(main.refs[0]);

			const created = await callTool(agent, "create_issue", {
				issues: [{ project: "OCI", title: "Review the mail copy" }],
			});
			expect(created.ok, created.text).toBe(true);
			newRef = /OCI-\d+/.exec(created.text)?.[0] ?? "";
			expect(newRef).not.toBe(main.refs[0]);
			await expect(page.locator("section[id^=column-]").first()).toContainText(
				"Review the mail copy",
			);
		});

		await test.step("the agent claims it and moves it to In review with a comment; Ada's open task page shows all of it", async () => {
			const review = await restStatusName(rest, main.id, 2);
			await page.goto(`/w/${slug}/t/${newRef}`);
			await expect(
				page.getByRole("heading", { name: "Review the mail copy" }),
			).toBeVisible();

			const claim = await callTool(agent, "claim_issue", { issue: newRef });
			expect(claim.ok, claim.text).toBe(true);
			const claimed = t("task.claim", { name: ADMIN.name, time: "@time@" })
				.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
				.replace("@time@", "\\d{1,2}:\\d{2}");
			await expect(page.getByText(new RegExp(claimed)).first()).toBeVisible();
			const moved = await callTool(agent, "update_issue", {
				issue: newRef,
				status: review,
			});
			expect(moved.ok, moved.text).toBe(true);
			const commented = await callTool(agent, "add_comment", {
				issue: newRef,
				body: "Leaving it in review: the text needs confirming.",
			});
			expect(commented.ok, commented.text).toBe(true);

			await expect(
				page.getByText("Leaving it in review: the text needs confirming."),
			).toBeVisible();
			await page.getByRole("tab", { name: t("activity.tabs.all") }).click();
			await expect(
				page
					.getByText(
						t("activity.viaMcpClient", { actor: ADMIN.name, client: CLIENT }),
					)
					.first(),
			).toBeVisible();
			await expect(
				page.getByText(t("activity.tokenName", { token: TOKEN_NAME })).first(),
			).toBeVisible();
			await expectNoSeriousViolations(page);
		});

		await test.step("b. the same token sees nothing of WEB", async () => {
			const webRef = web.refs[0] ?? "WEB-1";
			// Positive control: the task exists and Ada, through the API, finds it by that title.
			const visible = await rest?.get<{ title: string }>(
				`/workspaces/${slug}/tasks/${webRef}`,
			);
			expect(visible?.title).toBe(SECRET_TITLE);
			const search = await callTool(agent, "search_issues", {
				query: SECRET_TITLE,
			});
			expect(search.ok, search.text).toBe(true);
			expect(search.text).not.toContain(SECRET_TITLE);
			expect(search.text).not.toContain(webRef);
			// The refusal is the plain "not found" a missing task gets, not another error.
			const missingRef = "OCI-99999";
			const missing = await callTool(agent, "get_issue", { issue: missingRef });
			expect(missing.ok).toBe(false);
			const get = await callTool(agent, "get_issue", { issue: webRef });
			expect(get.ok).toBe(false);
			expect(get.text).not.toContain(SECRET_TITLE);
			expect(get.text.replaceAll(webRef, missingRef)).toBe(missing.text);
			const projects = await callTool(agent, "list_projects", {});
			expect(projects.ok, projects.text).toBe(true);
			expect(projects.text).toContain("OCI");
			expect(projects.text).not.toContain("WEB");
			expect(projects.text).not.toContain("Web site");
		});

		await test.step("c. the OAuth flow in the browser: register, sign in, consent, code, my_queue", async () => {
			const provider = new TestOAuthProvider(callback.url);
			const transport = new StreamableHTTPClientTransport(
				new URL(`${origin}/mcp`),
				{ authProvider: provider },
			);
			const oauthClient = new Client({ name: CLIENT, version: "1.0.0" });
			await expect(oauthClient.connect(transport)).rejects.toBeInstanceOf(
				UnauthorizedError,
			);
			const authorize = provider.authorizationUrl;
			expect(authorize?.pathname).toBe("/oauth/authorize");

			// A browser that is not signed in: the login comes first, then the consent.
			const visitor = await newContext(browser, testInfo, {
				storageState: testInfo.project.use.storageState as never,
			});
			try {
				const tab = await visitor.newPage();
				await tab.goto(String(authorize));
				await expect(tab).toHaveURL(/\/login/);
				await tab.getByLabel(t("auth.login.email")).fill(ADMIN.email);
				await tab.getByLabel(t("auth.login.password")).fill(PASSWORD);
				await tab.getByRole("button", { name: t("auth.login.submit") }).click();
				await expect(
					tab.getByRole("heading", {
						name: t("consent.title", { client: CLIENT, instance: "Acme HQ" }),
					}),
				).toBeVisible();
				await expect(
					tab.getByText(
						t("consent.returnTo", { host: new URL(callback.url).host }),
					),
				).toBeVisible();
				await expectNoSeriousViolations(tab);
				await tab.getByRole("button", { name: t("consent.allow") }).click();
				const params = await callback.arrived;
				expect(params.get("error")).toBeNull();
				const code = params.get("code");
				expect(code).toBeTruthy();
				await transport.finishAuth(code ?? "");
			} finally {
				await visitor.close();
			}
			const granted = new Client({ name: CLIENT, version: "1.0.0" });
			clients.push(granted);
			await granted.connect(
				new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
					authProvider: provider,
				}),
			);
			const queue = await callTool(granted, "my_queue", {});
			expect(queue.ok, queue.text).toBe(true);
		});

		let robotId = "";
		let secret = "";
		await test.step("d. Ada makes the agent member Robot with a webhook and assigns OCI-1; the receiver gets the signed call", async () => {
			await page.goto(`/w/${slug}/settings/agent-members`);
			await expect(
				page.getByRole("heading", { name: t("agentMembers.title") }),
			).toBeVisible();
			await expectNoSeriousViolations(page);
			await page
				.getByRole("button", { name: t("agentMembers.create") })
				.first()
				.click();
			const dialog = page.getByRole("dialog", {
				name: t("agentDialog.createTitle"),
			});
			await dialog.getByLabel(t("agentDialog.name")).fill("Robot");
			await dialog.getByRole("radio", { name: t("color.violet") }).click();
			await dialog
				.getByRole("button", { name: t("agentDialog.submitCreate") })
				.click();
			// A new agent opens its own panel; open it only when it is not open already.
			const manage = page.getByRole("button", {
				name: t("agentMembers.manageOf", { name: "Robot" }),
			});
			await expect(manage).toBeVisible();
			if ((await manage.getAttribute("aria-expanded")) !== "true")
				await manage.click();
			await expect(manage).toHaveAttribute("aria-expanded", "true");
			await page.getByLabel(t("webhook.url")).fill(receiver.url);
			await page
				.getByRole("checkbox", { name: new RegExp(t("webhook.local")) })
				.check();
			await page.getByRole("button", { name: t("webhook.save") }).click();
			secret = await shownSecret(page, /^whsec_/);
			await expectNoSeriousViolations(page);
			await page
				.getByRole("button", { name: t("webhook.secret.dismiss") })
				.click();

			const agents = await rest?.get<{ id: string; name: string }[]>(
				`/workspaces/${slug}/agents`,
			);
			robotId = agents?.find((a) => a.name === "Robot")?.id ?? "";
			expect(robotId).not.toBe("");
			const base = await rest?.get<{ id: string }>(
				`/workspaces/${slug}/tasks/${main.refs[0]}`,
			);
			await rest?.patch(`/tasks/${base?.id}`, { addAssigneeIds: [robotId] });

			const call = await receiver.next((r) => r.method === "POST", 90_000);
			const header = String(call.headers["ocicat-signature"] ?? "");
			expect(signatureMatches(secret, header, call.body)).toBe(true);
			expect(call.headers["ocicat-delivery"]).toBeTruthy();
			expect(JSON.parse(call.body)).toMatchObject({
				event: "task.assigned",
				ref: main.refs[0],
				workspaceId,
			});
			expect(call.body).not.toContain("base task");
		});

		await test.step("e. undoing the whole session reverts the agent's changes and Ada's screens show it", async () => {
			// Ada's board stays open in another tab: the undo must reach it with no reload.
			const board = await ada.context.newPage();
			await board.goto(`/w/${slug}/p/OCI/board`);
			const holder = board
				.locator("section[id^=column-]")
				.filter({ hasText: "Review the mail copy" });
			await expect(holder).toHaveCount(1);
			await page.goto(`/w/${slug}/settings/agents`);
			const region = page.getByRole("region", { name: t("sessions.title") });
			await region
				.getByRole("button", { name: t("sessions.undoOf", { client: CLIENT }) })
				.click();
			const dialog = page.getByRole("dialog", {
				name: t("sessions.confirm.title"),
			});
			// The dialog fades in: axe must not measure it halfway.
			await expect(dialog).toHaveCSS("opacity", "1");
			await expectNoSeriousViolations(page);
			await dialog.getByRole("button", { name: t("sessions.undo") }).click();
			// Exactly the agent's three changes: the task made, its status and its comment (a claim
			// is a notice, not an event).
			await expect(
				page.getByText(t("sessions.result.done", { count: 3 })).first(),
			).toBeVisible();
			// Created by the agent, so undone: the task is gone for Ada's API and her board.
			await expect
				.poll(async () => {
					const r = await rest?.request.get(
						`/api/v1/workspaces/${slug}/tasks/${newRef}`,
					);
					return r?.status();
				})
				.toBe(404);
			await expect(holder).toHaveCount(0);
			await board.close();
		});

		await test.step("f. revoking the token ends the MCP session", async () => {
			const sessionId =
				(agent.transport as StreamableHTTPClientTransport | undefined)
					?.sessionId ?? "";
			expect(sessionId).not.toBe("");
			// Control: before the revocation this very request is answered.
			expect(await rawMcp(origin, token, sessionId)).toBe(200);
			await page.goto(`/w/${slug}/settings/agents`);
			await page
				.getByRole("button", {
					name: t("agents.revokeOf", { name: TOKEN_NAME }),
				})
				.click();
			const dialog = page.getByRole("dialog", {
				name: t("agents.revokeTitle", { name: TOKEN_NAME }),
			});
			await dialog.getByRole("button", { name: t("agents.revoke") }).click();
			await expect(
				page.getByText(t("agents.revoked", { name: TOKEN_NAME })).first(),
			).toBeVisible();
			// The session the agent had is gone: the same request that worked is now refused.
			await expect.poll(() => rawMcp(origin, token, sessionId)).toBe(401);
			await expect(connectMcp(origin, token)).rejects.toThrow();
		});
	} finally {
		for (const client of clients) await client.close().catch(() => {});
		await receiver.close();
		await callback.close();
		await rest?.dispose();
		await ada.context.close();
	}
});

/** A bare `tools/list` on an open MCP session: the HTTP status the server gives it. */
async function rawMcp(
	origin: string,
	token: string,
	sessionId: string,
): Promise<number> {
	const response = await fetch(`${origin}/mcp`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"mcp-session-id": sessionId,
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
	});
	await response.body?.cancel();
	return response.status;
}

async function restStatusName(
	api: Api | undefined,
	projectId: string,
	index: number,
): Promise<string> {
	const statuses = await api?.get<{ name: string }[]>(
		`/projects/${projectId}/statuses`,
	);
	const name = statuses?.[index]?.name;
	if (!name) throw new Error("the project has no status at that position");
	return name;
}
