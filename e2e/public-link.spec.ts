import { randomBytes, randomInt } from "node:crypto";
import type {
	APIRequestContext,
	ConsoleMessage,
	Page,
	Request,
} from "@playwright/test";
import {
	ADMIN,
	type Api,
	dictionary,
	ensurePerson,
	expect,
	expectNoSeriousViolations,
	MEMBER,
	newContext,
	openApi,
	openSession,
	PASSWORD,
	signInAsAdmin,
	test,
} from "./support";

// The read-only public link against the real server: an admin makes it in Ajustes → Compartir,
// a visitor with no session sees columns and cards (no people, nothing to press), a change shows
// after the minute's refresh, and "Cambiar enlace", "Desactivar" and archiving cut it with the
// same 404 as an address that never existed. The token is a credential: no assertion here prints
// it (they compare booleans), and it must not reach the console, another origin or a Referer.
// Its own project (key PUB); the tests run in order on the link the previous one left.
test.describe.configure({ mode: "serial" });
// No trace: a failed run would keep the public address (token included) and the answers that
// carry it in test-results/, like the license key in license.spec.ts.
test.use({ trace: "off" });

const PROJECT = { name: "Tablero público", key: "PUB" };
const TITLES = {
	assigned: "Preparar la demo",
	described: "Escribir la nota de prensa",
	commented: "Revisar el presupuesto",
	renamed: "Revisar el presupuesto final",
};
const DESCRIPTION = "Texto interno que solo ve el equipo";
const COMMENT = "Comentario interno sobre el precio";
const LABEL = "Prensa";
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

let slug = "";
let projectId = "";
let commentedId = "";
/** The live link's address, as Ajustes → Compartir shows it. Never printed. */
let liveUrl = "";

function setup(testInfo: { project: { metadata: unknown } }) {
	const { locale } = testInfo.project.metadata as { locale: "es" | "en" };
	return { locale, t: dictionary(locale) };
}

/** The token at the end of a public address; checked for its form without showing it. */
function tokenOf(url: string): string {
	const token = new URL(url).pathname.split("/").pop() ?? "";
	expect(TOKEN.test(token), "the link ends in a 43-character token").toBe(true);
	return token;
}

/** The status and body of `path` for nobody (no cookie), from `request`. */
async function read(request: APIRequestContext, path: string) {
	const response = await request.get(path);
	return {
		status: response.status(),
		body: await response.text(),
		headers: response.headers(),
	};
}

interface Watched {
	requests: Request[];
	console: ConsoleMessage[];
	errors: string[];
}

/** Everything a page asks for and writes to its console. */
function watch(page: Page): Watched {
	const watched: Watched = { requests: [], console: [], errors: [] };
	page.on("request", (request) => watched.requests.push(request));
	page.on("console", (message) => watched.console.push(message));
	page.on("pageerror", (error) => watched.errors.push(error.message));
	return watched;
}

/**
 * Console errors other than the browser's own line for the board's 404 (a link that opens
 * nothing answers 404 on purpose; the page itself writes nothing).
 */
function consoleErrors(watched: Watched): string[] {
	return [
		...watched.errors,
		...watched.console
			.filter((m) => m.type() === "error")
			.filter(
				(m) =>
					!(
						m.text().startsWith("Failed to load resource") &&
						new URL(m.location().url, "http://x").pathname.startsWith(
							"/api/v1/public/boards/",
						)
					),
			)
			.map((m) => m.text()),
	];
}

/** Where the token went: only the page's own address and the board's request, same origin. */
async function expectTokenKept(
	watched: Watched,
	origin: string,
	token: string,
) {
	const foreign = watched.requests.filter(
		(r) => new URL(r.url()).origin !== origin,
	);
	expect(foreign.length, "requests to another origin").toBe(0);
	const carrying = watched.requests
		.map((r) => new URL(r.url()).pathname)
		.filter((path) => path.includes(token))
		.map((path) =>
			path.startsWith("/api/v1/public/boards/")
				? "board"
				: path.startsWith("/public/")
					? "page"
					: "other",
		);
	expect(carrying.includes("other"), "the token in another address").toBe(
		false,
	);
	let referers = 0;
	for (const request of watched.requests) {
		const referer = (await request.allHeaders()).referer ?? "";
		if (referer.includes(token)) referers++;
	}
	expect(referers, "requests whose Referer carries the token").toBe(0);
	const inConsole = watched.console.some((m) => m.text().includes(token));
	expect(inConsole, "the token in the console").toBe(false);
	const shell = watched.requests.filter((r) =>
		/\/api\/v1\/auth\/me|\/api\/v1\/realtime|\/ext\//.test(r.url()),
	);
	expect(shell.length, "requests to /auth/me, /realtime or /ext/").toBe(0);
}

test.beforeAll(async ({ playwright }, testInfo) => {
	const { locale } = setup(testInfo);
	const admin = await openApi(playwright, String(testInfo.project.use.baseURL));
	try {
		const workspace = await signInAsAdmin(admin, locale);
		slug = workspace.slug;
		await ensurePerson(admin, playwright, slug, MEMBER, "member", locale);
		const me = await admin.get<{ user: { id: string } }>("/auth/me");
		const labels = await admin.get<{ id: string; name: string }[]>(
			`/workspaces/${slug}/labels`,
		);
		const label =
			labels.find((l) => l.name === LABEL) ??
			(await admin.post<{ id: string }>(`/workspaces/${slug}/labels`, {
				name: LABEL,
				color: "blue",
			}));
		const project = await admin.post<{
			id: string;
			statuses: { id: string }[];
		}>(`/workspaces/${slug}/projects`, PROJECT);
		projectId = project.id;
		const make = (title: string, extra: Record<string, unknown> = {}) =>
			admin.post<{ id: string }>("/tasks", {
				projectId,
				title,
				statusId: project.statuses[0]?.id,
				...extra,
			});
		await make(TITLES.assigned, {
			assigneeIds: [me.user.id],
			priority: "high",
			labelIds: [label.id],
		});
		await make(TITLES.described, {
			description: DESCRIPTION,
			statusId: project.statuses[1]?.id,
		});
		const commented = await make(TITLES.commented);
		commentedId = commented.id;
		await admin.post(`/tasks/${commented.id}/comments`, { body: COMMENT });
	} finally {
		await admin.dispose();
	}
});

test("an admin makes the link in Ajustes → Compartir; a member finds nothing there", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const origin = String(testInfo.project.use.baseURL);
	const ada = await openSession(browser, testInfo, playwright, ADMIN.email);
	const beto = await openSession(browser, testInfo, playwright, MEMBER.email);
	const watched = watch(ada.page);
	try {
		const page = ada.page;
		await page.goto(`/w/${slug}/p/${PROJECT.key}/settings`);
		await page
			.getByRole("link", { name: t("projectSettings.share"), exact: true })
			.click();
		await expect(page).toHaveURL(/\/settings\/share$/);
		await page.getByRole("button", { name: t("share.create") }).click();
		const fresh = page.getByRole("status").filter({
			hasText: t("share.fresh.title"),
		});
		await expect(fresh).toBeFocused();
		const field = page.getByLabel(t("share.field"), { exact: true });
		liveUrl = await field.inputValue();
		expect(
			liveUrl.startsWith(`${origin}/public/`),
			"the link is on this installation",
		).toBe(true);
		tokenOf(liveUrl);
		await expect(
			page.getByRole("button", { name: t("share.rotate") }),
		).toBeVisible();
		await expect(
			page.getByRole("button", { name: t("share.revoke") }),
		).toBeVisible();
		await expectNoSeriousViolations(page);
		expect(consoleErrors(watched)).toEqual([]);

		// A member: no tab, and the address shows the page of nothing.
		await beto.page.goto(`/w/${slug}/p/${PROJECT.key}/settings`);
		await expect(
			beto.page.getByRole("link", { name: t("projectSettings.share") }),
		).toHaveCount(0);
		await beto.page.goto(`/w/${slug}/p/${PROJECT.key}/settings/share`);
		await expect(
			beto.page
				.getByRole("heading", { name: t("shell.notFound.title") })
				.first(),
		).toBeVisible();
		await expect(beto.page.getByLabel(t("share.field"))).toHaveCount(0);
	} finally {
		await ada.context.close();
		await beto.context.close();
	}
});

test("a visitor with no session sees the board: no people, nothing to press, not indexed; a change shows after the minute", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const origin = String(testInfo.project.use.baseURL);
	const token = tokenOf(liveUrl);
	const context = await newContext(browser, testInfo);
	const admin = await openApi(playwright, origin);
	try {
		await admin.post("/auth/login", { email: ADMIN.email, password: PASSWORD });
		expect((await context.cookies()).length, "the visitor has no cookie").toBe(
			0,
		);
		const page = await context.newPage();
		const watched = watch(page);
		// The page asks again every minute: Playwright's clock lets the minute pass at once.
		await page.clock.install();
		const boardAnswer = page.waitForResponse((r) =>
			new URL(r.url()).pathname.startsWith("/api/v1/public/boards/"),
		);
		const response = await page.goto(liveUrl);
		expect(response?.status()).toBe(200);
		const headers = response?.headers() ?? {};
		expect(headers["x-robots-tag"]).toBe("noindex, nofollow");
		expect(headers["referrer-policy"]).toBe("no-referrer");
		expect(headers["cache-control"]).toBe("no-store");

		await expect(
			page.getByRole("heading", { level: 1, name: PROJECT.name }),
		).toBeVisible();
		await expect(page.getByText(t("public.readOnly"))).toBeVisible();
		for (const title of [TITLES.assigned, TITLES.described, TITLES.commented])
			await expect(page.getByText(title, { exact: true })).toBeVisible();
		await expect(page.getByText(LABEL, { exact: true })).toBeVisible();
		await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
			"content",
			"noindex, nofollow",
		);

		// Nothing of people, descriptions or comments in the page (hidden text included) or in the answer.
		const text = (await page.locator("body").textContent()) ?? "";
		for (const hidden of [ADMIN.name, ADMIN.email, DESCRIPTION, COMMENT])
			expect(text.includes(hidden), `the page shows "${hidden}"`).toBe(false);
		const answer = await (await boardAnswer).text();
		for (const hidden of [ADMIN.name, ADMIN.email, DESCRIPTION, COMMENT])
			expect(answer.includes(hidden), `the board carries "${hidden}"`).toBe(
				false,
			);
		expect(/"(id|\w+Id)":/.test(answer), "ids in the board").toBe(false);

		// Read only: nothing to press, follow or type in the page's main part.
		const main = page.getByRole("main");
		await expect(main.getByRole("button")).toHaveCount(0);
		await expect(main.getByRole("link")).toHaveCount(0);
		await expect(main.getByRole("textbox")).toHaveCount(0);
		await expectNoSeriousViolations(page);

		// No live channel: a change waits for the next refresh, which comes after a minute.
		await admin.patch(`/tasks/${commentedId}`, { title: TITLES.renamed });
		await expect(
			page.getByText(TITLES.commented, { exact: true }),
		).toBeVisible();
		const refreshed = page.waitForResponse((r) =>
			new URL(r.url()).pathname.startsWith("/api/v1/public/boards/"),
		);
		await page.clock.runFor(60_000);
		expect((await refreshed).status()).toBe(200);
		await expect(page.getByText(TITLES.renamed, { exact: true })).toBeVisible();

		await expectTokenKept(watched, origin, token);
		expect(consoleErrors(watched)).toEqual([]);
	} finally {
		await admin.dispose();
		await context.close();
	}
});

test("signed in, the page still asks for the board without the session cookie", async ({
	browser,
	playwright,
}, testInfo) => {
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	try {
		expect((await context.cookies()).length).toBeGreaterThan(0);
		const board = page.waitForRequest((r) =>
			new URL(r.url()).pathname.startsWith("/api/v1/public/boards/"),
		);
		await page.goto(liveUrl);
		const headers = await (await board).allHeaders();
		expect("cookie" in headers, "the board's request carries a cookie").toBe(
			false,
		);
		await expect(
			page.getByRole("heading", { level: 1, name: PROJECT.name }),
		).toBeVisible();
	} finally {
		await context.close();
	}
});

test("«Cambiar enlace» kills the old address and «Desactivar» the new one: an open page then says so, with the 404 of an address that never existed", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const origin = String(testInfo.project.use.baseURL);
	const ada = await openSession(browser, testInfo, playwright, ADMIN.email);
	const visitor = await newContext(browser, testInfo);
	const anon = await playwright.request.newContext({ baseURL: origin });
	try {
		const nope = await read(anon, "/api/v1/nope");
		expect(nope.status).toBe(404);
		const oldToken = tokenOf(liveUrl);

		// A visitor keeps the old address open.
		const open = await visitor.newPage();
		const watched = watch(open);
		await open.clock.install();
		await open.goto(liveUrl);
		await expect(
			open.getByRole("heading", { level: 1, name: PROJECT.name }),
		).toBeVisible();

		const page = ada.page;
		await page.goto(`/w/${slug}/p/${PROJECT.key}/settings/share`);
		await page.getByRole("button", { name: t("share.rotate") }).click();
		const confirm = page.getByRole("dialog", { name: t("share.rotateTitle") });
		await confirm.getByRole("button", { name: t("share.rotate") }).click();
		await expect(confirm).toHaveCount(0);
		await expect(
			page.getByText(t("share.fresh.rotated"), { exact: false }),
		).toBeVisible();
		const field = page.getByLabel(t("share.field"), { exact: true });
		await expect
			.poll(async () => (await field.inputValue()) !== liveUrl)
			.toBe(true);
		const rotatedUrl = await field.inputValue();
		const newToken = tokenOf(rotatedUrl);

		const old = await read(anon, `/api/v1/public/boards/${oldToken}`);
		expect(old.status).toBe(404);
		expect(old.body === nope.body, "same body as /api/v1/nope").toBe(true);
		expect(old.headers["x-robots-tag"]).toBe("noindex, nofollow");
		expect((await read(anon, `/api/v1/public/boards/${newToken}`)).status).toBe(
			200,
		);

		// The open page learns it at its next refresh: only the notice, no project name.
		await open.clock.runFor(60_000);
		await expect(
			open.getByRole("heading", { name: t("public.notFound") }),
		).toBeVisible();
		await expect(open.getByText(PROJECT.name)).toHaveCount(0);
		await expectNoSeriousViolations(open);

		// «Desactivar»: the new address goes the same way.
		await page.getByRole("button", { name: t("share.revoke") }).click();
		const revoke = page.getByRole("dialog", { name: t("share.revokeTitle") });
		await revoke.getByRole("button", { name: t("share.revoke") }).click();
		await expect(revoke).toHaveCount(0);
		await expect(
			page.getByRole("button", { name: t("share.create") }),
		).toBeVisible();
		await expect(page.getByLabel(t("share.field"))).toHaveCount(0);
		const revoked = await read(anon, `/api/v1/public/boards/${newToken}`);
		expect(revoked.status).toBe(404);
		expect(revoked.body === nope.body, "same body as /api/v1/nope").toBe(true);

		const second = await visitor.newPage();
		const watchedSecond = watch(second);
		await second.goto(rotatedUrl);
		await expect(
			second.getByRole("heading", { name: t("public.notFound") }),
		).toBeVisible();
		await expect(second.getByText(PROJECT.name)).toHaveCount(0);

		await expectTokenKept(watched, origin, oldToken);
		await expectTokenKept(watchedSecond, origin, newToken);
		expect(consoleErrors(watched)).toEqual([]);
		expect(consoleErrors(watchedSecond)).toEqual([]);
		liveUrl = "";
	} finally {
		await anon.dispose();
		await visitor.close();
		await ada.context.close();
	}
});

test("archiving the project turns the link off and restoring it turns it back on", async ({
	playwright,
}, testInfo) => {
	const origin = String(testInfo.project.use.baseURL);
	const admin = await openApi(playwright, origin);
	const anon = await playwright.request.newContext({ baseURL: origin });
	try {
		await admin.post("/auth/login", { email: ADMIN.email, password: PASSWORD });
		const link = await admin.post<{ url: string }>(
			`/projects/${projectId}/public-link`,
		);
		liveUrl = link.url;
		const token = tokenOf(liveUrl);
		const nope = await read(anon, "/api/v1/nope");
		const path = `/api/v1/public/boards/${token}`;
		expect((await read(anon, path)).status).toBe(200);

		await admin.post(`/projects/${projectId}/archive`);
		const archived = await read(anon, path);
		expect(archived.status).toBe(404);
		expect(archived.body === nope.body, "same body as /api/v1/nope").toBe(true);

		await admin.post(`/projects/${projectId}/unarchive`);
		expect((await read(anon, path)).status).toBe(200);
	} finally {
		await anon.dispose();
		await admin.dispose();
	}
});

test("restoring says when the link works again; an archived project's link is still seen and turned off in Compartir", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const origin = String(testInfo.project.use.baseURL);
	const admin = await openApi(playwright, origin);
	const anon = await playwright.request.newContext({ baseURL: origin });
	const ada = await openSession(browser, testInfo, playwright, ADMIN.email);
	const watched = watch(ada.page);
	const page = ada.page;
	try {
		await admin.post("/auth/login", { email: ADMIN.email, password: PASSWORD });
		const path = `/api/v1/public/boards/${tokenOf(liveUrl)}`;
		const shownIsLive = async () =>
			(await page
				.getByLabel(t("share.field"), { exact: true })
				.inputValue()) === liveUrl;

		// Restored from the projects page: the admin hears the link works again, and goes to it.
		await admin.post(`/projects/${projectId}/archive`);
		await page.goto(`/w/${slug}`);
		await page.locator('button[aria-controls="archived-projects"]').click();
		await page
			.getByRole("button", {
				name: t("projects.restoreOf", { name: PROJECT.name }),
			})
			.click();
		await expect(
			page.getByText(t("projects.restoredShared", { name: PROJECT.name }), {
				exact: true,
			}),
		).toBeVisible();
		await page
			.getByRole("button", { name: t("projectSettings.share"), exact: true })
			.click();
		await expect(page).toHaveURL(/\/settings\/share$/);
		expect(await shownIsLive(), "Compartir shows the live link").toBe(true);

		// Archived again: Ajustes leads to Compartir only, where the link is seen and turned off.
		await admin.post(`/projects/${projectId}/archive`);
		await page.goto(`/w/${slug}/p/${PROJECT.key}/list`);
		await page
			.getByRole("navigation", { name: t("project.tabs.label") })
			.getByRole("link", { name: t("project.tabs.settings"), exact: true })
			.click();
		await expect(page).toHaveURL(/\/settings\/share$/);
		await expect(page.getByText(t("share.archived.live"))).toBeVisible();
		expect(await shownIsLive(), "the archived project's link is shown").toBe(
			true,
		);
		await expect(
			page.getByRole("button", { name: t("share.rotate") }),
		).toBeDisabled();
		await expectNoSeriousViolations(page);
		await page.getByRole("button", { name: t("share.revoke") }).click();
		await page
			.getByRole("dialog")
			.getByRole("button", { name: t("share.revoke") })
			.click();
		await expect(
			page.getByRole("button", { name: t("share.create") }),
		).toBeDisabled();
		await expect(page.getByText(t("share.archived.none"))).toBeVisible();

		// Restored, it stays off; a new link is left live for the next test.
		await admin.post(`/projects/${projectId}/unarchive`);
		expect((await read(anon, path)).status).toBe(404);
		liveUrl = (
			await admin.post<{ url: string }>(`/projects/${projectId}/public-link`)
		).url;
		expect(consoleErrors(watched)).toEqual([]);
	} finally {
		await ada.context.close();
		await anon.dispose();
		await admin.dispose();
	}
});

test("a connection that guesses tokens is stopped at the 31st miss and still reads a good link; another one is not", async ({
	playwright,
}, testInfo) => {
	const origin = String(testInfo.project.use.baseURL);
	const token = tokenOf(liveUrl);
	// Addresses of the documentation ranges, new on each run; the test server trusts the
	// forwarded address of a local proxy, as behind Caddy.
	const guesser = `198.51.100.${randomInt(1, 255)}`;
	const other = `203.0.113.${randomInt(1, 255)}`;
	const from = (ip: string) =>
		playwright.request.newContext({
			baseURL: origin,
			extraHTTPHeaders: { "x-forwarded-for": ip },
		});
	const guessing = await from(guesser);
	const elsewhere = await from(other);
	const admin = await openApi(playwright, origin);
	try {
		const statuses: number[] = [];
		for (let i = 0; i < 31; i++) {
			const guess = randomBytes(32).toString("base64url");
			statuses.push(
				(await read(guessing, `/api/v1/public/boards/${guess}`)).status,
			);
		}
		expect(statuses.slice(0, 30).every((s) => s === 404)).toBe(true);
		expect(statuses[30]).toBe(429);
		const limited = await guessing.get(
			`/api/v1/public/boards/${randomBytes(32).toString("base64url")}`,
		);
		expect(limited.status()).toBe(429);
		expect(Number(limited.headers()["retry-after"])).toBeGreaterThan(0);
		expect(limited.headers()["x-robots-tag"]).toBe("noindex, nofollow");

		// The good link still opens from the blocked connection; another connection guesses on.
		expect(
			(await read(guessing, `/api/v1/public/boards/${token}`)).status,
		).toBe(200);
		expect(
			(
				await read(
					elsewhere,
					`/api/v1/public/boards/${randomBytes(32).toString("base64url")}`,
				)
			).status,
		).toBe(404);
	} finally {
		try {
			await admin.post("/auth/login", {
				email: ADMIN.email,
				password: PASSWORD,
			});
			await turnOff(admin);
			liveUrl = "";
		} finally {
			await guessing.dispose();
			await elsewhere.dispose();
			await admin.dispose();
		}
	}
});

/** «Desactivar» through the API, so nothing is left published for the specs after this one. */
async function turnOff(admin: Api) {
	const response = await admin.request.delete(
		`/api/v1/projects/${projectId}/public-link`,
	);
	expect(response.status()).toBe(204);
}
