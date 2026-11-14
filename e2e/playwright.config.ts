import { defineConfig } from "@playwright/test";

const BASE_PORT = 4310;
const themes = ["light", "dark"] as const;
const locales = ["es", "en"] as const;

const matrix = locales.flatMap((locale) =>
	themes.map((theme) => ({ locale, theme })),
);

// One isolated server (own port and data dir) per project, so projects can run in parallel.
const projects = matrix.map(({ locale, theme }, index) => {
	const port = BASE_PORT + index;
	const origin = `http://localhost:${port}`;
	return {
		port,
		project: {
			name: `${theme}-${locale}`,
			use: {
				baseURL: origin,
				locale: locale === "es" ? "es-ES" : "en-US",
				colorScheme: theme,
				storageState: {
					cookies: [],
					origins: [
						{
							origin,
							localStorage: [
								{ name: "pulso.theme", value: theme },
								{ name: "pulso.locale", value: locale },
							],
						},
					],
				},
			},
			metadata: { locale, theme },
		},
	};
});

export default defineConfig({
	testDir: ".",
	testMatch: "*.spec.ts",
	outputDir: "../test-results",
	reporter: process.env.CI
		? [
				["list"],
				["html", { open: "never", outputFolder: "../playwright-report" }],
			]
		: "list",
	retries: 0,
	workers: projects.length,
	use: {
		browserName: "chromium",
		trace: "retain-on-failure",
		// A wait that never resolves fails with its call log long before the test timeout.
		actionTimeout: 15_000,
	},
	projects: projects.map((p) => p.project),
	webServer: projects.map((p) => ({
		command: `node e2e/serve.mjs ${p.port}`,
		cwd: "..",
		url: `http://localhost:${p.port}/api/v1/health`,
		reuseExistingServer: false,
		timeout: 60_000,
	})),
});
