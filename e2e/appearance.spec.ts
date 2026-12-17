import { createHash, randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { Page } from "@playwright/test";
import { resolveAccent, resolveTheme } from "../packages/shared/src/theme";
import { DEFAULT_PRIORITY_APPEARANCE } from "../packages/shared/src/theme/priorities";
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
	seedProject,
	signInAsAdmin,
	test,
} from "./support";

// The appearance settings against the real server and its strict CSP: the preview paints with
// inline variables, a logo is uploaded and served back, and the app repaints after saving.
// Everything it changes is put back, so the specs that run after it see the defaults.
test.describe.configure({ mode: "serial" });

const LOGO = resolve(__dirname, "fixtures/logo.png");
const DEFAULT_ACCENT = "#1a7f55";
const URGENT_TITLE = "Urgent delivery";

let slug = "";

function setup(testInfo: { project: { metadata: unknown } }) {
	const { locale, theme } = testInfo.project.metadata as {
		locale: "es" | "en";
		theme: "light" | "dark";
	};
	return { locale, theme, t: dictionary(locale) };
}

/** The accent the page paints right now (what every control reads as `var(--accent)`). */
const accentOf = (page: Page) =>
	page.evaluate(() =>
		getComputedStyle(document.documentElement)
			.getPropertyValue("--accent")
			.trim(),
	);

/** The page's `--surface` as [r, g, b]. */
const surfaceOf = (page: Page) =>
	page.evaluate(() => {
		const hex = getComputedStyle(document.documentElement)
			.getPropertyValue("--surface")
			.trim();
		return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
	});

interface PublicTheme {
	version: number;
	logo: { light: string | null; dark: string | null };
	loginImage: string | null;
	loadingAnimation: string | null;
}

async function publicJson(api: Api) {
	const response = await api.request.get("/.well-known/ocicat.json");
	expect(response.ok()).toBe(true);
	return (await response.json()) as {
		mcp: { url: string };
		theme: PublicTheme;
	};
}

/** Back to the defaults, through the API: the specs after this one must not see anything of it. */
async function restoreDefaults(
	playwright: Parameters<typeof openApi>[0],
	baseURL: string,
) {
	const admin = await openApi(playwright, baseURL);
	try {
		await admin.post("/auth/login", {
			email: ADMIN.email,
			password: PASSWORD,
		});
		await admin.patch("/admin/appearance", {
			accent: DEFAULT_ACCENT,
			logoLightId: null,
			logoDarkId: null,
			loginImageId: null,
			loadingAnimationId: null,
			tintBackgrounds: true,
			priorities: DEFAULT_PRIORITY_APPEARANCE,
		});
		await admin.patch(`/workspaces/${slug}/appearance`, {
			accent: null,
			logoLightId: null,
			logoDarkId: null,
			loadingAnimationId: null,
			tintBackgrounds: null,
		});
	} finally {
		await admin.dispose();
	}
}

test.beforeAll(async ({ playwright }, testInfo) => {
	const { locale } = setup(testInfo);
	const baseURL = String(testInfo.project.use.baseURL);
	const admin = await openApi(playwright, baseURL);
	try {
		const workspace = await signInAsAdmin(admin, locale);
		slug = workspace.slug;
		await ensurePerson(admin, playwright, slug, MEMBER, "member", locale);
		const projects = await admin.get<{ key: string }[]>(
			`/workspaces/${slug}/projects`,
		);
		if (!projects.some((p) => p.key === "APR"))
			await seedProject(admin, slug, { name: "Painted", key: "APR" }, [
				{ title: URGENT_TITLE, priority: "urgent" },
			]);
	} finally {
		await admin.dispose();
	}
});

const PNG_1X1 = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
	"base64",
);

test("an admin previews, saves and sees the app repaint, logo included", async ({
	browser,
	playwright,
}, testInfo) => {
	const { locale, theme } = testInfo.project.metadata as {
		locale: "es" | "en";
		theme: "light" | "dark";
	};
	const t = dictionary(locale);
	const { context, page } = await openSession(
		browser,
		testInfo,
		playwright,
		ADMIN.email,
	);
	try {
		await page.goto("/admin/appearance");
		const accent = page.getByLabel(t("appearance.accent"), { exact: true });
		await expect(accent).toHaveValue("#1a7f55");
		await expectNoSeriousViolations(page);

		// The preview follows the draft and nothing is saved yet.
		await accent.fill("#2f6bd8");
		const expected = resolveAccent("#2f6bd8", theme).tokens.accent;
		await expect(page.locator(`[data-preview="${theme}"]`)).toHaveCSS(
			"--accent",
			expected,
		);
		await expect(
			page.getByRole("button", { name: t("common.save") }),
		).toBeEnabled();

		// A color that cannot be read is corrected, and the page says so.
		await accent.fill("#ffff00");
		await expect(
			page.getByText(t("appearance.adjusted.light"), { exact: true }),
		).toBeVisible();
		await accent.fill("#2f6bd8");

		await page.getByLabel(t("appearance.logoLight")).setInputFiles({
			name: "logo.png",
			mimeType: "image/png",
			buffer: PNG_1X1,
		});
		await expect(page.locator('[data-preview="light"] img')).toHaveAttribute(
			"src",
			/^\/brand\//,
		);
		await page.getByRole("button", { name: t("common.save") }).click();
		await expect(
			page.getByText(t("common.saved"), { exact: true }),
		).toBeVisible();

		// The whole app repaints: the stylesheet and the brand mark follow the new version.
		await expect
			.poll(() =>
				page.evaluate(() =>
					getComputedStyle(document.documentElement)
						.getPropertyValue("--accent")
						.trim(),
				),
			)
			.toBe(expected);
		const mark = page.locator("aside img").first();
		await expect(mark).toHaveAttribute("src", /^\/brand\//);
		await expect
			.poll(() => mark.evaluate((el) => (el as HTMLImageElement).naturalWidth))
			.toBeGreaterThan(0);
		await expectNoSeriousViolations(page);

		// A reload paints the saved accent from the first frame.
		await page.reload();
		await expect(
			page.getByLabel(t("appearance.accent"), { exact: true }),
		).toHaveValue("#2f6bd8");
	} finally {
		try {
			// Back to the defaults for the specs that follow. When nothing was saved there is
			// nothing to put back (Save is off), and the real failure must not be hidden.
			await page.goto("/admin/appearance");
			const accent = page.getByLabel(t("appearance.accent"), { exact: true });
			await accent.fill("#1a7f55");
			const remove = page.getByRole("button", {
				name: `${t("appearance.logo.remove")}: ${t("appearance.logoLight")}`,
			});
			if (await remove.isVisible()) await remove.click();
			const save = page.getByRole("button", { name: t("common.save") });
			if (await save.isEnabled()) {
				await save.click();
				await expect(
					page.getByText(t("common.saved"), { exact: true }),
				).toBeVisible();
			}
		} finally {
			await context.close();
		}
	}
});

test("the installation's color and logo reach another person live, the sign-in screen and the consent", async ({
	browser,
	playwright,
}, testInfo) => {
	test.setTimeout(120_000);
	const { theme, t } = setup(testInfo);
	const origin = String(testInfo.project.use.baseURL);
	const ada = await openSession(browser, testInfo, playwright, ADMIN.email);
	const beto = await openSession(browser, testInfo, playwright, MEMBER.email);
	const page = ada.page;
	const watcher = beto.page;
	const frames: string[] = [];
	watcher.on("websocket", (socket) => {
		socket.on("framereceived", (frame) => frames.push(String(frame.payload)));
	});
	try {
		const reader = await openApi(playwright, origin);
		let before: Awaited<ReturnType<typeof publicJson>>;
		try {
			before = await publicJson(reader);
		} finally {
			await reader.dispose();
		}

		await watcher.goto(`/w/${slug}/p/APR/board`);
		await expect(watcher.getByText(URGENT_TITLE)).toBeVisible();
		// The server sends presence once it watches this person's workspace: events flow from then on.
		await expect
			.poll(() => frames.some((f) => f.includes('"type":"presence"')))
			.toBe(true);
		const betoBefore = await accentOf(watcher);

		await test.step("a. the preview changes before saving, a yellow is corrected, and the other tab follows in under two seconds", async () => {
			await page.goto("/admin/appearance");
			const accent = page.getByLabel(t("appearance.accent"), { exact: true });
			await accent.fill("#ffd60a");
			const corrected = resolveAccent("#ffd60a", "light").tokens.accent;
			expect(corrected).not.toBe("#ffd60a");
			await expect(page.locator('[data-preview="light"]')).toHaveCSS(
				"--accent",
				corrected,
			);
			await expect(
				page.getByText(t("appearance.adjusted.light"), { exact: true }),
			).toBeVisible();
			await expect(
				page.getByText(
					`${t("appearance.adjusted.fixed", { hex: corrected })} (${t("appearance.preview.light")})`,
					{ exact: true },
				),
			).toBeVisible();
			// Nothing is saved yet: neither Ada's page nor Beto's moved.
			expect(await accentOf(page)).toBe(betoBefore);
			expect(await accentOf(watcher)).toBe(betoBefore);

			await page.getByRole("button", { name: t("common.save") }).click();
			await expect(
				page.getByText(t("common.saved"), { exact: true }).last(),
			).toBeVisible();
			const expected = resolveAccent("#ffd60a", theme).tokens.accent;
			expect(expected).not.toBe(betoBefore);
			await expect
				.poll(() => accentOf(watcher), { timeout: 2_000 })
				.toBe(expected);
		});

		await test.step("b. the logo shows in the bar, then on the sign-in screen; ocicat.json carries it", async () => {
			await page.getByLabel(t("appearance.logoLight")).setInputFiles(LOGO);
			await page.getByRole("button", { name: t("common.save") }).click();
			await expect(
				page.getByText(t("common.saved"), { exact: true }).last(),
			).toBeVisible();
			await expectNoSeriousViolations(page);
			const mark = page.locator("aside img").first();
			await expect(mark).toHaveAttribute("src", /^\/brand\/[\w-]+$/);
			await expect
				.poll(() =>
					mark.evaluate((el) => (el as HTMLImageElement).naturalWidth),
				)
				.toBeGreaterThan(0);
			const logoPath = await mark.getAttribute("src");

			const reader = await openApi(playwright, origin);
			try {
				const after = await publicJson(reader);
				expect(after.theme.version).toBeGreaterThan(before.theme.version);
				expect(after.theme.logo.light).toBe(logoPath);
				expect(after.mcp.url).toBe(`${origin}/mcp`);
			} finally {
				await reader.dispose();
			}

			await test.step("e. the consent screen of an OAuth request shows the logo", async () => {
				const registered = await page.request.post(`${origin}/oauth/register`, {
					data: {
						client_name: "Appearance client",
						redirect_uris: ["http://127.0.0.1:9/callback"],
						grant_types: ["authorization_code", "refresh_token"],
						response_types: ["code"],
						token_endpoint_auth_method: "none",
					},
				});
				expect(registered.ok()).toBe(true);
				const { client_id } = (await registered.json()) as {
					client_id: string;
				};
				const authorize = new URL("/oauth/authorize", origin);
				for (const [key, value] of Object.entries({
					response_type: "code",
					client_id,
					redirect_uri: "http://127.0.0.1:9/callback",
					code_challenge: createHash("sha256")
						.update(randomBytes(32))
						.digest("base64url"),
					code_challenge_method: "S256",
					state: "appearance",
					resource: `${origin}/mcp`,
					scope: "read",
				}))
					authorize.searchParams.set(key, value);
				await page.goto(String(authorize));
				await expect(
					page.getByRole("heading", {
						name: t("consent.title", {
							client: "Appearance client",
							instance: "Acme HQ",
						}),
					}),
				).toBeVisible();
				const brand = page.locator("main img").first();
				await expect(brand).toHaveAttribute("src", logoPath ?? "");
				await expect
					.poll(() =>
						brand.evaluate((el) => (el as HTMLImageElement).naturalWidth),
					)
					.toBeGreaterThan(0);
			});

			await page.goto(`/w/${slug}/inbox`);
			await page
				.getByRole("button", {
					name: t("shell.user.menu", { name: ADMIN.name }),
				})
				.click();
			await page
				.getByRole("menuitem", { name: t("shell.user.logout") })
				.click();
			await expect(page).toHaveURL(/\/login/);
			await expect(page.locator("main img")).toHaveAttribute(
				"src",
				logoPath ?? "",
			);
			await expect(page.locator("main [data-brand-text]")).toHaveText(
				"Acme HQ",
			);
			await expect(
				page.getByText(t("auth.poweredBy"), { exact: true }),
			).toBeVisible();
		});
	} finally {
		try {
			await restoreDefaults(playwright, origin);
		} finally {
			await ada.context.close();
			await beto.context.close();
		}
	}
});

test("a space may have its own accent, and goes back to the installation's", async ({
	browser,
	playwright,
}, testInfo) => {
	const { theme, t } = setup(testInfo);
	const ada = await openSession(browser, testInfo, playwright, ADMIN.email);
	const page = ada.page;
	try {
		await page.goto(`/w/${slug}/settings/appearance`);
		const accent = page.getByLabel(t("appearance.accent"), { exact: true });
		await expect(accent).toBeVisible();
		await expectNoSeriousViolations(page);
		const installation = await accentOf(page);

		await accent.fill("#b4232f");
		await page.getByRole("button", { name: t("common.save") }).click();
		await expect(
			page.getByText(t("common.saved"), { exact: true }).last(),
		).toBeVisible();
		const own = resolveAccent("#b4232f", theme).tokens.accent;
		expect(own).not.toBe(installation);
		await expect.poll(() => accentOf(page)).toBe(own);
		await page.goto(`/w/${slug}/inbox`);
		await expect.poll(() => accentOf(page)).toBe(own);

		await page.goto(`/w/${slug}/settings/appearance`);
		await page
			.getByRole("button", { name: t("appearance.useInstance") })
			.click();
		await page.getByRole("button", { name: t("common.save") }).click();
		await expect(
			page.getByText(t("common.saved"), { exact: true }).last(),
		).toBeVisible();
		await expect.poll(() => accentOf(page)).toBe(installation);
	} finally {
		try {
			await restoreDefaults(playwright, String(testInfo.project.use.baseURL));
		} finally {
			await ada.context.close();
		}
	}
});

test("an orange accent warms the backgrounds; turning the tint off leaves plain grays", async ({
	browser,
	playwright,
}, testInfo) => {
	const { theme, t } = setup(testInfo);
	const ada = await openSession(browser, testInfo, playwright, ADMIN.email);
	const page = ada.page;
	const save = async () => {
		await page.getByRole("button", { name: t("common.save") }).click();
		await expect(
			page.getByText(t("common.saved"), { exact: true }).last(),
		).toBeVisible();
	};
	try {
		await page.goto("/admin/appearance");
		const tint = page.getByRole("checkbox", { name: t("appearance.tint") });
		await expect(tint).toBeChecked();
		await page
			.getByLabel(t("appearance.accent"), { exact: true })
			.fill("#d9480f");
		await save();
		const warm = resolveTheme("#d9480f").colors[theme].surface;
		await expect
			.poll(() =>
				page.evaluate(() =>
					getComputedStyle(document.documentElement)
						.getPropertyValue("--surface")
						.trim(),
				),
			)
			.toBe(warm);
		const [r, g, b] = await surfaceOf(page);
		expect(r).toBeGreaterThan(b ?? 0);
		expect(r).toBeGreaterThanOrEqual(g ?? 0);

		await tint.uncheck();
		await save();
		const gray = resolveTheme("#d9480f", { tint: false }).colors[theme].surface;
		await expect
			.poll(() =>
				page.evaluate(() =>
					getComputedStyle(document.documentElement)
						.getPropertyValue("--surface")
						.trim(),
				),
			)
			.toBe(gray);
		const [gr, gg, gb] = await surfaceOf(page);
		expect(gr).toBe(gg);
		expect(gg).toBe(gb);
		await expectNoSeriousViolations(page);

		// A reload keeps it: the box stays off and the grays are painted from the first frame.
		await page.reload();
		await expect(
			page.getByRole("checkbox", { name: t("appearance.tint") }),
		).not.toBeChecked();
		expect(await surfaceOf(page)).toEqual([gr, gg, gb]);
	} finally {
		try {
			await restoreDefaults(playwright, String(testInfo.project.use.baseURL));
		} finally {
			await ada.context.close();
		}
	}
});

test("urgent in red with the flame icon shows on the board card", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const ada = await openSession(browser, testInfo, playwright, ADMIN.email);
	const page = ada.page;
	const urgent = t("priority.urgent");
	try {
		await page.goto("/admin/appearance");
		await page
			.getByRole("combobox", {
				name: t("appearance.priorities.color", { priority: urgent }),
			})
			.click();
		await page.getByRole("option", { name: t("color.red") }).click();
		const iconSelect = page.getByRole("combobox", {
			name: t("appearance.priorities.icon", { priority: urgent }),
		});
		await iconSelect.click();
		await page
			.getByRole("option", { name: t("appearance.icon.flame") })
			.click();
		const flame = await iconSelect
			.locator("svg")
			.first()
			.evaluate((svg) => svg.innerHTML);
		await page.getByRole("button", { name: t("common.save") }).click();
		await expect(
			page.getByText(t("common.saved"), { exact: true }).last(),
		).toBeVisible();

		await page.goto(`/w/${slug}/p/APR/board`);
		const card = page
			.locator("[data-task-id]")
			.filter({ hasText: URGENT_TITLE });
		const mark = card.getByRole("img", {
			name: t("tasks.row.priority", { name: urgent }),
		});
		await expect(mark).toBeVisible();
		const glyph = mark.locator("svg");
		expect(
			await glyph.evaluate((svg) =>
				(svg as SVGElement).style.getPropertyValue("--priority-color"),
			),
		).toBe("var(--color-red)");
		expect(await glyph.evaluate((svg) => svg.innerHTML)).toBe(flame);
	} finally {
		try {
			await restoreDefaults(playwright, String(testInfo.project.use.baseURL));
		} finally {
			await ada.context.close();
		}
	}
});

/** A real PNG of `width` × `height` random pixels, stored without compression (so it weighs what it says). */
function noisePng(width: number, height: number): Buffer {
	const chunk = (type: string, data: Buffer) => {
		const head = Buffer.alloc(4);
		head.writeUInt32BE(data.length);
		const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(crc32(body));
		return Buffer.concat([head, body, crc]);
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB, deflate, no filter set, no interlace
	// Each row: its filter byte (0, none) and its pixels.
	const rows = randomBytes((width * 3 + 1) * height);
	for (let y = 0; y < height; y++) rows[y * (width * 3 + 1)] = 0;
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", header),
		chunk("IDAT", deflateSync(rows, { level: 0 })),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

/**
 * Errors the page writes to its console, and what it throws. The browser's own line for the
 * 401 of `/api/v1/auth/me` is left out: a signed-out visitor's screen asks who is there on purpose.
 */
function watchConsole(page: Page): string[] {
	const errors: string[] = [];
	page.on("console", (message) => {
		if (message.type() !== "error") return;
		const from = new URL(message.location().url || "about:blank", "http://x");
		if (
			message.text().startsWith("Failed to load resource") &&
			message.text().includes("401") &&
			from.pathname === "/api/v1/auth/me"
		)
			return;
		errors.push(message.text());
	});
	page.on("pageerror", (error) => errors.push(error.message));
	return errors;
}

/**
 * Waits, from now on, until the page has loaded what it shows and asks for nothing more: its
 * live connection watches the space (which asks once more for what loaded before it), and no
 * request to the API is open. Signing out of a page still loading would leave a request after
 * the session is gone, and the browser writes its 401 to the console.
 */
function quietPage(page: Page) {
	const open = new Set<unknown>();
	let started = 0;
	const frames: string[] = [];
	page.on("request", (request) => {
		if (!new URL(request.url()).pathname.startsWith("/api/")) return;
		open.add(request);
		started++;
	});
	for (const event of ["requestfinished", "requestfailed"] as const)
		page.on(event, (request) => open.delete(request));
	page.on("websocket", (socket) => {
		socket.on("framereceived", (frame) => frames.push(String(frame.payload)));
	});
	return async () => {
		await expect
			.poll(() => frames.some((f) => f.includes('"kind":"watching"')))
			.toBe(true);
		// For half a second: nothing open, and nothing new started.
		await expect
			.poll(
				async () => {
					const seen = started;
					await page.waitForTimeout(500);
					return open.size === 0 && started === seen;
				},
				{ timeout: 15_000 },
			)
			.toBe(true);
	};
}

/** The paths of `/brand/…` every request of the page asks for, from now on. */
function brandRequests(page: Page): string[] {
	const paths: string[] = [];
	page.on("request", (request) => {
		const path = new URL(request.url()).pathname;
		if (path.startsWith("/brand/")) paths.push(path);
	});
	return paths;
}

test("the sign-in image: uploaded here, beside the card at 1,280 px after signing out, never asked for at 390 px", async ({
	browser,
	playwright,
}, testInfo) => {
	test.setTimeout(120_000);
	const { t } = setup(testInfo);
	const origin = String(testInfo.project.use.baseURL);
	// 1.5 MB: over a logo's 512 KB, under the image's 2 MB.
	const image = noisePng(700, 700);
	expect(image.length).toBeGreaterThan(1_400_000);
	const ada = await openSession(browser, testInfo, playwright, ADMIN.email);
	const page = ada.page;
	const errors = watchConsole(page);
	const opened: { close(): Promise<void> }[] = [];
	try {
		await page.setViewportSize({ width: 1280, height: 800 });
		await page.goto("/admin/appearance");
		await page
			.getByLabel(t("appearance.loginImage"), { exact: true })
			.setInputFiles({
				name: "cover.png",
				mimeType: "image/png",
				buffer: image,
			});
		await expect(
			page.getByRole("button", {
				name: `${t("appearance.logo.remove")}: ${t("appearance.loginImage")}`,
			}),
		).toBeVisible();
		await page.getByRole("button", { name: t("common.save") }).click();
		await expect(
			page.getByText(t("common.saved"), { exact: true }).last(),
		).toBeVisible();

		const reader = await openApi(playwright, origin);
		let imagePath = "";
		try {
			imagePath = (await publicJson(reader)).theme.loginImage ?? "";
		} finally {
			await reader.dispose();
		}
		expect(imagePath).toMatch(/^\/brand\/[\w-]+$/);

		await test.step("signed out at 1,280 px: the image on the left, the card on the right", async () => {
			const quiet = quietPage(page);
			await page.goto(`/w/${slug}/inbox`);
			await quiet();
			await page
				.getByRole("button", {
					name: t("shell.user.menu", { name: ADMIN.name }),
				})
				.click();
			await page
				.getByRole("menuitem", { name: t("shell.user.logout") })
				.click();
			await expect(page).toHaveURL(/\/login/);
			const panel = page.locator("[data-login-image]");
			await expect(panel).toBeVisible();
			await expect(panel).toHaveAttribute("aria-hidden", "true");
			await expect
				.poll(() =>
					panel.evaluate((el) => getComputedStyle(el).backgroundImage),
				)
				.toContain(imagePath);
			const panelBox = await panel.boundingBox();
			const cardBox = await page.getByRole("main").boundingBox();
			expect(panelBox && cardBox && panelBox.x < cardBox.x).toBe(true);
			expect(panelBox?.width ?? 0).toBeGreaterThan(300);
			await expectNoSeriousViolations(page);
		});

		await test.step("a new visitor at 1,280 px downloads it whole", async () => {
			const wide = await newContext(browser, testInfo, {
				viewport: { width: 1280, height: 800 },
			});
			opened.push(wide);
			const visitor = await wide.newPage();
			const visitorErrors = watchConsole(visitor);
			const asked = visitor.waitForResponse(
				(r) => new URL(r.url()).pathname === imagePath,
			);
			await visitor.goto("/login");
			const answer = await asked;
			expect(answer.status()).toBe(200);
			expect(answer.headers()["content-type"]).toBe("image/png");
			expect((await answer.body()).length).toBe(image.length);
			await expect(visitor.locator("[data-login-image]")).toBeVisible();
			expect(visitorErrors).toEqual([]);

			// A file that is gone (404): the panel keeps its plain color and the screen works.
			const gone = await wide.newPage();
			const goneErrors: string[] = [];
			gone.on("console", (message) => {
				if (message.type() !== "error") return;
				const from = new URL(
					message.location().url || "about:blank",
					"http://x",
				);
				const expected =
					message.text().startsWith("Failed to load resource") &&
					(from.pathname === imagePath || from.pathname === "/api/v1/auth/me");
				if (!expected) goneErrors.push(message.text());
			});
			gone.on("pageerror", (error) => goneErrors.push(error.message));
			await gone.route(`**${imagePath}`, (route) =>
				route.fulfill({ status: 404, body: "" }),
			);
			await gone.goto("/login");
			const panel = gone.locator("[data-login-image]");
			await expect(panel).toBeVisible();
			expect(
				await panel.evaluate((el) => getComputedStyle(el).backgroundColor),
			).not.toBe("rgba(0, 0, 0, 0)");
			await expect(
				gone.getByRole("button", { name: t("auth.login.submit") }),
			).toBeEnabled();
			expect(goneErrors).toEqual([]);
		});

		await test.step("at 390 px nothing asks for it; widening the window does", async () => {
			const narrow = await newContext(browser, testInfo, {
				viewport: { width: 390, height: 844 },
			});
			opened.push(narrow);
			const visitor = await narrow.newPage();
			const visitorErrors = watchConsole(visitor);
			const asked = brandRequests(visitor);
			await visitor.goto("/login");
			await expect(
				visitor.getByRole("heading", { level: 1 }).first(),
			).toBeVisible();
			await expect(visitor.locator("[data-login-image]")).toBeHidden();
			await visitor.waitForLoadState("networkidle");
			expect(
				asked.includes(imagePath),
				"the image was asked for at 390 px",
			).toBe(false);
			// The same page, wider: now the media query reads the image, and the browser asks for it.
			const widened = visitor.waitForRequest(
				(r) => new URL(r.url()).pathname === imagePath,
			);
			await visitor.setViewportSize({ width: 1280, height: 800 });
			await widened;
			await expect(visitor.locator("[data-login-image]")).toBeVisible();
			expect(visitorErrors).toEqual([]);
		});
		expect(errors).toEqual([]);
	} finally {
		try {
			await restoreDefaults(playwright, origin);
		} finally {
			for (const context of opened) await context.close();
			await ada.context.close();
		}
	}
});

/**
 * A two-frame 2 × 2 GIF89a that loops (black, then white), written byte by byte. Each frame's
 * pixels are LZW codes of 3 bits (minimum code size 2): clear, the color, four times, then the end.
 */
function animatedGif(): Buffer {
	const LZW = {
		black: [0x04, 0x41, 0x10, 0x05],
		white: [0x0c, 0xc3, 0x30, 0x05],
	};
	const control = [0x21, 0xf9, 4, 0, 20, 0, 0, 0]; // 20 cs per frame
	const descriptor = [0x2c, 0, 0, 0, 0, 2, 0, 2, 0, 0]; // 2 × 2 at 0,0
	const frame = (pixels: number[]) => [
		...control,
		...descriptor,
		2,
		pixels.length,
		...pixels,
		0,
	];
	const header = [...Buffer.from("GIF89a", "ascii"), 2, 0, 2, 0, 0x80, 0, 0];
	const colors = [0, 0, 0, 0xff, 0xff, 0xff];
	const loop = [
		0x21,
		0xff,
		11,
		...Buffer.from("NETSCAPE2.0", "ascii"),
		3,
		1,
		0,
		0,
		0,
	];
	return Buffer.from([
		...header,
		...colors,
		...loop,
		...frame(LZW.black),
		...frame(LZW.white),
		0x3b,
	]);
}

test("a custom loading animation: uploaded for the installation, in index.html before JS, overridden in a space and inherited again", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const origin = String(testInfo.project.use.baseURL);
	const ada = await openSession(browser, testInfo, playwright, ADMIN.email);
	const page = ada.page;
	const field = () =>
		page.getByLabel(t("appearance.loadingAnimation"), { exact: true });
	const save = async () => {
		await page.getByRole("button", { name: t("common.save") }).click();
		await expect(
			page.getByText(t("common.saved"), { exact: true }).last(),
		).toBeVisible();
	};
	const preview = page.locator("[data-loading-preview] img");
	try {
		await page.goto("/admin/appearance");
		await field().setInputFiles({
			name: "spinner.gif",
			mimeType: "image/gif",
			buffer: animatedGif(),
		});
		await expect(preview).toHaveAttribute("src", /^\/brand\/[\w-]+$/);
		await save();

		const reader = await openApi(playwright, origin);
		let installation = "";
		try {
			const { theme } = await publicJson(reader);
			installation = theme.loadingAnimation ?? "";
			expect(installation).toMatch(/^\/brand\/[\w-]+$/);
			// Served without a session, as a GIF.
			const image = await reader.request.get(installation);
			expect(image.ok()).toBe(true);
			expect(image.headers()["content-type"]).toBe("image/gif");
			// The page carries it before the JavaScript, with the theme's version.
			const html = await (await reader.request.get("/")).text();
			expect(html).toContain(
				`<img data-boot-custom src="${installation}?v=${theme.version}"`,
			);
			// A GIF is no logo.
			const asLogo = await reader.request.patch("/api/v1/admin/appearance", {
				data: { logoLightId: installation.slice("/brand/".length) },
			});
			expect(asLogo.ok()).toBe(false);
		} finally {
			await reader.dispose();
		}

		// A space sets its own, and its theme carries it.
		await page.goto(`/w/${slug}/settings/appearance`);
		await expect(preview).toHaveAttribute("src", installation);
		await field().setInputFiles({
			name: "own.gif",
			mimeType: "image/gif",
			buffer: animatedGif(),
		});
		await expect(preview).not.toHaveAttribute("src", installation);
		await save();
		const admin = await openApi(playwright, origin);
		try {
			await admin.post("/auth/login", {
				email: ADMIN.email,
				password: PASSWORD,
			});
			const own = await admin.get<PublicTheme>(`/workspaces/${slug}/theme`);
			expect(own.loadingAnimation).toMatch(/^\/brand\/[\w-]+$/);
			expect(own.loadingAnimation).not.toBe(installation);
			// Never the space's before sign-in.
			const html = await (await admin.request.get("/")).text();
			expect(html).not.toContain(own.loadingAnimation ?? "");

			// «Use the installation's» goes back to inheriting it.
			await page
				.getByRole("button", { name: t("appearance.useInstance") })
				.click();
			await expect(preview).toHaveAttribute("src", installation);
			await save();
			const back = await admin.get<PublicTheme>(`/workspaces/${slug}/theme`);
			expect(back.loadingAnimation).toBe(installation);
		} finally {
			await admin.dispose();
		}
	} finally {
		try {
			await restoreDefaults(playwright, origin);
		} finally {
			await ada.context.close();
		}
	}
});

test("renaming the installation shows the new name in <title> and the ocicat-name meta of a fresh load, gzip included", async ({
	browser,
	playwright,
}, testInfo) => {
	const { t } = setup(testInfo);
	const origin = String(testInfo.project.use.baseURL);
	const ada = await openSession(browser, testInfo, playwright, ADMIN.email);
	const page = ada.page;
	const NEW_NAME = "Atelier Zoë <&>";
	const save = async (name: string) => {
		await page.goto("/admin/appearance");
		const field = page.getByLabel(t("appearance.name"), { exact: false });
		await field.fill(name);
		await page.getByRole("button", { name: t("common.save") }).click();
		await expect(
			page.getByText(t("common.saved"), { exact: true }),
		).toBeVisible();
	};
	await page.goto("/admin/appearance");
	const before = await page
		.getByLabel(t("appearance.name"), { exact: false })
		.inputValue();
	try {
		// Warm the gzip cache with the old name, so a stale copy would show.
		const warm = await playwright.request.newContext({ baseURL: origin });
		try {
			const old = await warm.get("/", {
				headers: { "accept-encoding": "gzip" },
			});
			expect(await old.text()).toContain("ocicat-name");
		} finally {
			await warm.dispose();
		}
		await save(NEW_NAME);

		// A browser asks for gzip: the page it gets (cached or not) carries the new name.
		const anon = await playwright.request.newContext({ baseURL: origin });
		try {
			const response = await anon.get("/", {
				headers: { "accept-encoding": "gzip" },
			});
			expect(response.headers()["content-encoding"]).toBe("gzip");
			const html = await response.text();
			expect(html).toContain("<title>Atelier Zoë &lt;&amp;&gt;");
			expect(html).toContain(
				'<meta name="ocicat-name" content="Atelier Zoë &lt;&amp;&gt;" />',
			);
		} finally {
			await anon.dispose();
		}

		// And a fresh page of a new context reads it in the document itself.
		const fresh = await browser.newContext({
			...testInfo.project.use,
			storageState: undefined,
		});
		try {
			const visitor = await fresh.newPage();
			await visitor.goto("/login");
			await expect(visitor.locator('meta[name="ocicat-name"]')).toHaveAttribute(
				"content",
				NEW_NAME,
			);
			await expect(visitor).toHaveTitle(/Atelier Zoë <&>/);
		} finally {
			await fresh.close();
		}
	} finally {
		try {
			await save(before);
		} finally {
			await ada.context.close();
		}
	}
});
