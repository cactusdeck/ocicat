import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Locator, Page, Response, TestInfo } from "@playwright/test";
import { messages } from "./fixtures/sample-module/web/messages";
import {
	ADMIN,
	type Api,
	callTool,
	connectMcp,
	dictionary,
	E2E_ENTRY,
	expect,
	expectNoSeriousViolations,
	freePort,
	type OwnServer,
	openApi,
	openSession,
	ownDatabaseUrl,
	ownServer,
	signInAsAdmin,
	test,
} from "./support";

// The signed sample module from the license screen to its removal, in a real browser under
// Pulso's real Content Security Policy: paste the key, upload the module, open its tab (the
// chunk is imported by URL from the server), use its route from that tab and its MCP tool from
// an agent, replace it, remove it and get its data back with it, and, on a server of its own,
// find it active again after a restart. The servers run the e2e entry, which trusts this run's
// ephemeral keys; e2e/run.mjs signed the module (e2e/fixtures/sample-module) and the key.
//
// No trace, and no `fill` with the key (see `paste`): either would keep the pasted license key
// in what a failed or a CI run leaves behind. Nothing here prints the key.
test.use({ trace: "off" });

const SAMPLE_CHUNK = /^\/ext\/sample\/[0-9a-f]+\/main\.js$/;

function setup(testInfo: TestInfo) {
	const { locale } = testInfo.project.metadata as { locale: "es" | "en" };
	const dir = process.env.PULSO_E2E_LICENSE_DIR;
	if (!dir) throw new Error("Run through e2e/run.mjs: it signs the module.");
	const words: Record<string, string> = messages[locale];
	const m = (key: string, vars: Record<string, string> = {}) =>
		(words[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? "");
	return {
		locale,
		t: dictionary(locale),
		m,
		key: readFileSync(join(dir, "license.txt"), "utf8"),
		moduleFile: (version: string) => join(dir, `sample-${version}.pulsomod`),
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

/** The facts of a part of the license screen ("Módulo", "Clave de licencia"), as one text. */
const part = (page: Page, title: string) =>
	page.getByRole("region", { name: title });

/**
 * Puts `text` in an input as a paste would, without `fill`: a `fill` step is titled with its
 * value (`Fill "<text>"`), and the HTML report keeps every step title, the license key included.
 */
async function paste(input: Locator, text: string) {
	await input.evaluate((element, value) => {
		const field = element as HTMLInputElement;
		// React tracks the value through the native setter and hears the `input` event.
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(field, value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	}, text);
}

/** A notice (toast) of the page, by its title. */
const toast = (page: Page, title: string) =>
	page.getByText(title, { exact: true });

/**
 * Reloads through the notice the app shows once `/instance` names another module, and waits
 * for the new document. With `chunk`, also for the module's chunk the new page imports.
 */
async function reloadFromNotice(
	page: Page,
	t: ReturnType<typeof dictionary>,
	{ chunk }: { chunk: boolean },
): Promise<Response | null> {
	const loaded = chunk
		? page.waitForResponse((r) => SAMPLE_CHUNK.test(new URL(r.url()).pathname))
		: null;
	await Promise.all([
		page.waitForEvent("framenavigated", {
			predicate: (frame) => frame === page.mainFrame(),
		}),
		page.getByRole("button", { name: t("ext.reloadNotice.reload") }).click(),
	]);
	await page.waitForLoadState("load");
	return loaded ? await loaded : null;
}

test("an admin pastes the key, uploads the module, uses its tab, route and tool, replaces it, removes it and gets its data back", async ({
	browser,
	playwright,
}, testInfo) => {
	test.setTimeout(180_000);
	const { locale, t, m, key, moduleFile } = setup(testInfo);
	const origin = String(testInfo.project.use.baseURL);
	const admin = await openApi(playwright, origin);
	const clients: Client[] = [];
	let session: Awaited<ReturnType<typeof openSession>> | undefined;
	try {
		const workspace = await signInAsAdmin(admin, locale);
		session = await openSession(browser, testInfo, playwright, ADMIN.email);
		const { page } = session;
		const errors = watchConsole(page);
		const moduleTab = page
			.getByRole("navigation", { name: t("admin.nav.label") })
			.getByRole("link", { name: m("ext.sample.tab") });
		const modulePart = part(page, t("admin.license.module.title"));

		await test.step("the key: pasted, saved, never shown again", async () => {
			await page.goto("/admin/license");
			await expect(
				page.getByRole("heading", {
					name: t("admin.license.title"),
					exact: true,
				}),
			).toBeVisible();
			await expect(page.getByText(t("admin.license.key.none"))).toBeVisible();
			await paste(
				page.getByRole("textbox", { name: t("admin.license.key.label") }),
				key,
			);
			await page
				.getByRole("button", { name: t("admin.license.key.save") })
				.click();
			await expect(toast(page, t("admin.license.key.saved"))).toBeVisible();
			const keyPart = part(page, t("admin.license.key.title"));
			await expect(keyPart).toContainText("Equipo de pruebas");
			await expect(keyPart).toContainText(`…${key.slice(-6)}`);
			await expect(
				page.getByRole("textbox", { name: t("admin.license.key.newLabel") }),
			).toHaveValue("");
			expect((await page.content()).includes(key)).toBe(false);
			await expectNoSeriousViolations(page);
		});

		await test.step("the module: uploaded and active at once, its chunk loaded under the CSP", async () => {
			await page
				.getByLabel(t("admin.license.module.upload"))
				.setInputFiles(moduleFile("1.0.0"));
			await expect(
				toast(page, t("admin.license.module.installed")),
			).toBeVisible();
			await expect(modulePart).toContainText(t("admin.license.state.active"));
			await expect(modulePart).toContainText("1.0.0");
			// This page started without a module: it offers to reload, and then loads its chunk.
			const chunk = await reloadFromNotice(page, t, { chunk: true });
			expect(chunk?.status()).toBe(200);
			expect(chunk?.headers()["content-type"]).toMatch(/^text\/javascript/);
			await moduleTab.click();
			await expect(page).toHaveURL(/\/admin\/ext\/sample\/notes$/);
			await expect(
				page.getByRole("heading", { name: m("ext.sample.title") }),
			).toBeVisible();
			await expect(
				page.getByText(m("ext.sample.version", { version: "1.0.0" })),
			).toBeVisible();
			await expect(page.getByText(m("ext.sample.empty"))).toBeVisible();
		});

		await test.step("its route: the tab writes a note through it", async () => {
			await page
				.getByRole("textbox", { name: m("ext.sample.note"), exact: true })
				.fill("Primera nota");
			await page.getByRole("button", { name: m("ext.sample.add") }).click();
			await expect(
				page.getByRole("list", { name: m("ext.sample.list") }),
			).toContainText("Primera nota");
			await expectNoSeriousViolations(page);
			const read = await admin.get<{ notes: { body: string }[] }>(
				"/ext/sample/notes",
			);
			expect(read.notes.map((n) => n.body)).toEqual(["Primera nota"]);
		});

		const { token } = await admin.post<{ token: string }>(
			`/workspaces/${workspace.id}/tokens`,
			{
				workspaceId: workspace.id,
				name: "agente de la licencia",
				scope: "read",
				projectIds: null,
				expiresInDays: null,
			},
		);
		const agent = await connectMcp(origin, token);
		clients.push(agent);

		await test.step("its MCP tool: an agent lists the notes", async () => {
			const { tools } = await agent.listTools();
			expect(tools.map((tool) => tool.name)).toContain("sample_notes");
			const reply = await callTool(agent, "sample_notes");
			expect(reply.ok).toBe(true);
			expect(reply.json).toEqual({ version: "1.0.0", notes: ["Primera nota"] });
		});

		await test.step("another version replaces it without reinstalling, data and all", async () => {
			await page.goto("/admin/license");
			await page
				.getByLabel(t("admin.license.module.replace"))
				.setInputFiles(moduleFile("1.1.0"));
			await expect(
				toast(page, t("admin.license.module.installed")),
			).toBeVisible();
			await expect(modulePart).toContainText("1.1.0");
			await reloadFromNotice(page, t, { chunk: true });
			await moduleTab.click();
			await expect(
				page.getByText(m("ext.sample.version", { version: "1.1.0" })),
			).toBeVisible();
			await expect(
				page.getByRole("list", { name: m("ext.sample.list") }),
			).toContainText("Primera nota");
			const reply = await callTool(agent, "sample_notes");
			expect(reply.json).toEqual({ version: "1.1.0", notes: ["Primera nota"] });
		});

		await test.step("removed: its tab, route and tool go, Pulso goes on", async () => {
			await page.goto("/admin/license");
			await page
				.getByRole("button", { name: t("admin.license.module.remove") })
				.click();
			await page
				.getByRole("dialog", { name: t("admin.license.module.removeTitle") })
				.getByRole("button", { name: t("admin.license.module.remove") })
				.click();
			await expect(
				toast(page, t("admin.license.module.removed")),
			).toBeVisible();
			await expect(modulePart).toContainText(t("admin.license.module.none"));
			const route = await admin.request.get("/api/v1/ext/sample/notes");
			expect(route.status()).toBe(404);
			await expect
				.poll(async () =>
					(await agent.listTools()).tools.map((tool) => tool.name),
				)
				.not.toContain("sample_notes");
			await reloadFromNotice(page, t, { chunk: false });
			await expect(
				page.getByRole("heading", {
					name: t("admin.license.title"),
					exact: true,
				}),
			).toBeVisible();
			await expect(moduleTab).toHaveCount(0);
			await expectNoSeriousViolations(page);
		});

		await test.step("uploaded again, it finds the data it left", async () => {
			await page
				.getByLabel(t("admin.license.module.upload"))
				.setInputFiles(moduleFile("1.1.0"));
			await expect(
				toast(page, t("admin.license.module.installed")),
			).toBeVisible();
			await reloadFromNotice(page, t, { chunk: true });
			await moduleTab.click();
			await expect(
				page.getByRole("list", { name: m("ext.sample.list") }),
			).toContainText("Primera nota");
			await expect
				.poll(async () => (await callTool(agent, "sample_notes")).json)
				.toEqual({ version: "1.1.0", notes: ["Primera nota"] });
		});

		expect(errors, "console errors").toEqual([]);
	} finally {
		for (const client of clients) await client.close().catch(() => {});
		await session?.context.close();
		await admin.dispose();
	}
});

test("after a restart the module is active again from the first request, with its data", async ({
	browser,
	playwright,
}, testInfo) => {
	test.setTimeout(150_000);
	const { locale, m, key, moduleFile } = setup(testInfo);
	const dataDir = mkdtempSync(join(tmpdir(), "pulso-e2e-license-own-"));
	let server: OwnServer | undefined;
	let api: Api | undefined;
	let session: Awaited<ReturnType<typeof openSession>> | undefined;
	try {
		server = ownServer(
			await freePort(),
			dataDir,
			ownDatabaseUrl(testInfo.project.metadata),
			E2E_ENTRY,
		);
		await server.start();
		api = await openApi(playwright, server.origin);
		await signInAsAdmin(api, locale);
		await api.put("/admin/license/key", { key });
		const uploaded = await api.request.post("/api/v1/admin/license/module", {
			data: readFileSync(moduleFile("1.0.0")),
			headers: { "content-type": "application/octet-stream" },
		});
		expect(uploaded.status()).toBe(200);
		expect((await uploaded.json()).module.state).toBe("active");
		await api.post("/ext/sample/notes", { body: "Antes del reinicio" });

		await server.stop();
		// The module is activated before Pulso listens: from the moment the port takes
		// connections (asked every 20 ms while it starts), every answer of its route is a 200.
		let started = false;
		const starting = server.start().finally(() => {
			started = true;
		});
		const answers: number[] = [];
		const deadline = Date.now() + 40_000;
		while ((!started || answers.length === 0) && Date.now() < deadline) {
			try {
				const res = await api.request.get("/api/v1/ext/sample/notes", {
					timeout: 5_000,
				});
				answers.push(res.status());
			} catch {
				// Not listening yet.
			}
			await new Promise((r) => setTimeout(r, 20));
		}
		await starting;
		expect(new Set(answers)).toEqual(new Set([200]));

		const notes = await api.get<{ version: string; notes: { body: string }[] }>(
			"/ext/sample/notes",
		);
		expect(notes.version).toBe("1.0.0");
		expect(notes.notes.map((n) => n.body)).toEqual(["Antes del reinicio"]);
		const status = await api.get<{
			module: { state: string; version: string };
		}>("/admin/license");
		expect(status.module).toMatchObject({ state: "active", version: "1.0.0" });

		session = await openSession(
			browser,
			testInfo,
			playwright,
			ADMIN.email,
			server.origin,
		);
		const { page } = session;
		const errors = watchConsole(page);
		await page.goto(`${server.origin}/admin/ext/sample/notes`);
		await expect(
			page.getByRole("heading", { name: m("ext.sample.title") }),
		).toBeVisible();
		await expect(
			page.getByRole("list", { name: m("ext.sample.list") }),
		).toContainText("Antes del reinicio");
		await expectNoSeriousViolations(page);
		expect(errors, "console errors").toEqual([]);
	} finally {
		await session?.context.close();
		await api?.dispose();
		await server?.stop();
		rmSync(dataDir, { recursive: true, force: true });
	}
});
