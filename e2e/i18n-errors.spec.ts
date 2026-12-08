import type { Page } from "@playwright/test";
import {
	type Api,
	callTool,
	connectMcp,
	dictionary,
	ensurePerson,
	expect,
	newContext,
	openApi,
	openSession,
	PASSWORD,
	signInAsAdmin,
	test,
} from "./support";

// Errors follow the language on screen. The server words its errors in the language each request
// asks for (the web sends the one it shows), so the same refusal reads in English for a person
// whose profile is English and in Spanish once that profile is Spanish: in a dialog, on the
// sign-in screen of a signed-out browser, and for an agent over MCP with that person's token.
// Noor has a profile of her own, so the language she switches touches no other spec's people.
test.describe.configure({ mode: "serial" });

type Locale = "es" | "en";

const NOOR = { name: "Noor Novak", email: "noor@example.com" };
/** A key that is taken in the workspace: a project Ada makes before the tests. */
const TAKEN = { name: "Language lab", key: "LNG" };
/** A task reference that does not exist. */
const MISSING = `${TAKEN.key}-99999`;

/** The server's refusal of a taken project key, in each language. */
const KEY_TAKEN: Record<Locale, string> = {
	en: "That key is already in use",
	es: "Esa clave ya está en uso",
};
/** The server's refusal of an unknown task reference over MCP, in each language. */
const TASK_MISSING: Record<Locale, string> = {
	en: `We could not find the task “${MISSING}”`,
	es: `No encontramos la tarea «${MISSING}»`,
};

let slug = "";

test.beforeAll(async ({ playwright }, testInfo) => {
	const locale = testInfo.project.metadata.locale as Locale;
	const baseURL = String(testInfo.project.use.baseURL);
	const admin = await openApi(playwright, baseURL);
	try {
		const workspace = await signInAsAdmin(admin, locale);
		slug = workspace.slug;
		await ensurePerson(admin, playwright, slug, NOOR, "member", "en");
		const projects = await admin.get<{ key: string }[]>(
			`/workspaces/${slug}/projects`,
		);
		if (!projects.some((p) => p.key === TAKEN.key))
			await admin.post(`/workspaces/${slug}/projects`, {
				...TAKEN,
				memberIds: [],
			});
	} finally {
		await admin.dispose();
	}
});

/** Noor's session over the API, to set her profile's language and make her tokens. */
async function noorApi(
	playwright: Parameters<typeof openApi>[0],
	baseURL: string,
): Promise<Api> {
	const api = await openApi(playwright, baseURL);
	await api.post("/auth/login", { email: NOOR.email, password: PASSWORD });
	return api;
}

async function setProfileLocale(
	playwright: Parameters<typeof openApi>[0],
	baseURL: string,
	locale: Locale,
) {
	const api = await noorApi(playwright, baseURL);
	try {
		await api.patch("/auth/me", { locale });
	} finally {
		await api.dispose();
	}
}

/** Opens the new-project dialog, asks for the taken key and returns the dialog. */
async function createWithTakenKey(page: Page, locale: Locale) {
	const t = dictionary(locale);
	await page.goto(`/w/${slug}`);
	await expect(page.locator("html")).toHaveAttribute("lang", locale);
	await page
		.getByRole("button", { name: t("projects.new") })
		.first()
		.click();
	const dialog = page.getByRole("dialog", {
		name: t("projects.dialog.newTitle"),
	});
	await dialog.getByLabel(t("projects.dialog.name")).fill("Second lab");
	await dialog.getByLabel(t("projects.dialog.key")).fill(TAKEN.key);
	const answer = page.waitForResponse(
		(r) =>
			r.request().method() === "POST" &&
			/\/api\/v1\/workspaces\/[^/]+\/projects$/.test(r.url()),
	);
	await dialog
		.getByRole("button", { name: t("projects.dialog.create") })
		.click();
	const response = await answer;
	expect(response.status()).toBe(409);
	expect(response.headers()["content-language"]).toBe(locale);
	return dialog;
}

for (const locale of ["en", "es"] as const) {
	test(`a taken project key: the dialog shows the server's text with a profile in ${locale}`, async ({
		browser,
		playwright,
	}, testInfo) => {
		const baseURL = String(testInfo.project.use.baseURL);
		await setProfileLocale(playwright, baseURL, locale);
		const { context, page } = await openSession(
			browser,
			testInfo,
			playwright,
			NOOR.email,
		);
		try {
			const dialog = await createWithTakenKey(page, locale);
			await expect(dialog.getByRole("alert")).toHaveText(KEY_TAKEN[locale]);
			await expect(
				dialog.getByText(KEY_TAKEN[locale === "en" ? "es" : "en"]),
			).toHaveCount(0);
		} finally {
			await context.close();
		}
	});
}

for (const [browserLocale, locale] of [
	["es-EC", "es"],
	["en-US", "en"],
] as const) {
	test(`signed out, a browser in ${browserLocale}: the sign-in screen refuses wrong credentials in ${locale}`, async ({
		browser,
	}, testInfo) => {
		const t = dictionary(locale);
		// No remembered language and no session: the screen follows the browser alone.
		const context = await newContext(browser, testInfo, {
			locale: browserLocale,
			storageState: { cookies: [], origins: [] },
		});
		try {
			const page = await context.newPage();
			await page.goto("/login");
			await expect(page.locator("html")).toHaveAttribute("lang", locale);
			await page
				.getByLabel(t("auth.login.email"))
				.fill(`nobody-${browserLocale.toLowerCase()}@example.com`);
			await page.getByLabel(t("auth.login.password")).fill("not the password");
			const answer = page.waitForResponse((r) =>
				r.url().endsWith("/api/v1/auth/login"),
			);
			await page.getByRole("button", { name: t("auth.login.submit") }).click();
			const response = await answer;
			expect(response.status()).toBe(401);
			// The server answered in the screen's language, and the screen says the same.
			expect(response.headers()["content-language"]).toBe(locale);
			const body = (await response.json()) as { error: { message: string } };
			expect(body.error.message).toBe(t("auth.login.error.credentials"));
			await expect(page.getByRole("alert")).toHaveText(
				t("auth.login.error.credentials"),
			);
		} finally {
			await context.close();
		}
	});
}

test("an agent with Noor's token gets its errors in her profile's language", async ({
	playwright,
}, testInfo) => {
	const baseURL = String(testInfo.project.use.baseURL);
	const api = await noorApi(playwright, baseURL);
	let tokenId = "";
	try {
		await api.patch("/auth/me", { locale: "en" });
		const created = await api.post<{ id: string; token: string }>(
			`/workspaces/${slug}/tokens`,
			{
				name: "Language check",
				scope: "read",
				projectIds: null,
				expiresInDays: 7,
			},
		);
		tokenId = created.id;
		const agent = await connectMcp(baseURL, created.token);
		try {
			const english = await callTool(agent, "get_issue", { issue: MISSING });
			expect(english.ok).toBe(false);
			expect(english.text).toContain(TASK_MISSING.en);
			// The language is read on each call: no new connection after the switch.
			await api.patch("/auth/me", { locale: "es" });
			const spanish = await callTool(agent, "get_issue", { issue: MISSING });
			expect(spanish.ok).toBe(false);
			expect(spanish.text).toContain(TASK_MISSING.es);
		} finally {
			await agent.close();
		}
	} finally {
		if (tokenId) await api.request.delete(`/api/v1/tokens/${tokenId}`);
		await api.dispose();
	}
});
