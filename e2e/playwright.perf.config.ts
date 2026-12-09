import { defineConfig } from "@playwright/test";

// No page snapshot in error-context.md: on a failure Playwright writes the page's ARIA tree
// there, and a page with a public link or a token in a field (Compartir, Agentes) would leave
// that credential in test-results/ and in the report CI uploads. The error and the code excerpt
// stay. Workers inherit the variable and load this file too.
process.env.PLAYWRIGHT_NO_COPY_PROMPT ??= "1";

// `pnpm check:perf`: the budget of a project with a thousand tasks, against the built server.
// Its own config (one server, one browser: Chromium, light, Spanish) because `perf.spec.ts`
// seeds a thousand tasks and its numbers need a quiet machine, so it is not part of `pnpm e2e`.
// OCICAT_PERF_DB=postgres measures the same budgets with the server on PostgreSQL (e2e/run.mjs
// provides one; see e2e/serve.mjs).
const PORT = 4320;
const onPostgres = process.env.OCICAT_PERF_DB === "postgres";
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
			name: onPostgres ? "perf-pg" : "perf",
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
								{ name: "ocicat.theme", value: "light" },
								{ name: "ocicat.locale", value: "es" },
							],
						},
					],
				},
			},
			metadata: { locale: "es", theme: "light" },
		},
	],
	webServer: {
		command: `node e2e/serve.mjs ${PORT}${onPostgres ? " --postgres" : ""}`,
		cwd: "..",
		url: `${origin}/api/v1/health`,
		reuseExistingServer: false,
		timeout: 60_000,
		// A signal serve.mjs can answer: it removes its data dir and drops its databases.
		gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
	},
});
