import { defineConfig } from "@playwright/test";

// The in-browser demo (apps/demo), built by `pnpm demo:build` and served as static files, the way
// its host serves it: no server runs. One project per browser engine and language of the seed.
process.env.PLAYWRIGHT_NO_COPY_PROMPT ??= "1";

const PORT = 4340;
const baseURL = `http://localhost:${PORT}`;

export default defineConfig({
	testDir: ".",
	testMatch: "demo.spec.ts",
	timeout: 60_000,
	fullyParallel: true,
	workers: 2,
	reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
	use: {
		trace: "off",
		screenshot: "off",
		video: "off",
		serviceWorkers: "allow",
	},
	webServer: {
		command: `node e2e/demo-serve.mjs ${PORT}`,
		cwd: "..",
		url: `${baseURL}/index.html`,
		reuseExistingServer: false,
	},
	// Every engine a visitor may bring: Chromium, Firefox and WebKit (Safari), in both languages.
	projects: (["chromium", "firefox", "webkit"] as const).flatMap(
		(browserName) =>
			(["en", "es"] as const).map((locale) => ({
				name: `demo-${browserName}-${locale}`,
				use: {
					baseURL,
					browserName,
					locale: locale === "es" ? "es-ES" : "en-US",
				},
				metadata: { locale },
			})),
	),
});
