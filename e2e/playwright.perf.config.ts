import { defineConfig } from "@playwright/test";

// `pnpm check:perf`: the budget of a project with a thousand tasks, against the built server.
// Its own config (one server, one browser: Chromium, light, Spanish) because `perf.spec.ts`
// seeds a thousand tasks and its numbers need a quiet machine, so it is not part of `pnpm e2e`.
const PORT = 4320;
const origin = `http://localhost:${PORT}`;

export default defineConfig({
	testDir: ".",
	testMatch: "perf*.spec.ts",
	outputDir: "../test-results",
	reporter: process.env.CI
		? [
				["list"],
				["html", { open: "never", outputFolder: "../playwright-report" }],
			]
		: "list",
	retries: 0,
	workers: 1,
	timeout: 180_000,
	use: {
		browserName: "chromium",
		trace: "retain-on-failure",
		actionTimeout: 15_000,
	},
	projects: [
		{
			name: "perf",
			use: {
				baseURL: origin,
				locale: "es-ES",
				colorScheme: "light",
				storageState: {
					cookies: [],
					origins: [
						{
							origin,
							localStorage: [
								{ name: "pulso.theme", value: "light" },
								{ name: "pulso.locale", value: "es" },
							],
						},
					],
				},
			},
			metadata: { locale: "es", theme: "light" },
		},
	],
	webServer: {
		command: `node e2e/serve.mjs ${PORT}`,
		cwd: "..",
		url: `${origin}/api/v1/health`,
		reuseExistingServer: false,
		timeout: 60_000,
	},
});
