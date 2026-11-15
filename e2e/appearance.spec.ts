import { resolveAccent } from "../packages/shared/src/theme";
import {
	ADMIN,
	dictionary,
	expect,
	expectNoSeriousViolations,
	openSession,
	test,
} from "./support";

// The appearance settings against the real server and its strict CSP: the preview paints with
// inline variables, a logo is uploaded and served back, and the app repaints after saving.
// Everything it changes is put back, so the specs that run after it see the defaults.
test.describe.configure({ mode: "serial" });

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
