import { defineConfig } from "@playwright/test";

const BASE_PORT = 4310;
const themes = ["light", "dark"] as const;
const locales = ["es", "en"] as const;

const matrix = locales.flatMap((locale) =>
	themes.map((theme) => ({ locale, theme })),
);

// One isolated server (own port and data dir) per theme/language, so they can run in parallel.
// Each server serves eight Playwright projects, one after the other (`dependencies`): the
// account journey (it creates the instance), the views spec, the live-updates spec, the
// agents-over-MCP spec, the appearance spec, the extended-tasks spec, the planning spec and the
// board-flow spec.
const servers = matrix.map(({ locale, theme }, index) => {
	const port = BASE_PORT + index;
	const origin = `http://localhost:${port}`;
	const name = `${theme}-${locale}`;
	const use = {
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
	};
	const metadata = { locale, theme };
	return {
		port,
		projects: [
			{ name, testMatch: "accounts.spec.ts", use, metadata },
			{
				name: `${name}-views`,
				testMatch: "views.spec.ts",
				dependencies: [name],
				use,
				metadata,
			},
			{
				name: `${name}-realtime`,
				testMatch: "realtime.spec.ts",
				dependencies: [`${name}-views`],
				use,
				metadata,
			},
			{
				name: `${name}-mcp`,
				testMatch: "mcp.spec.ts",
				dependencies: [`${name}-realtime`],
				use,
				metadata,
			},
			{
				name: `${name}-appearance`,
				testMatch: "appearance.spec.ts",
				dependencies: [`${name}-mcp`],
				use,
				metadata,
			},
			{
				name: `${name}-extended`,
				testMatch: "tasks-extended.spec.ts",
				dependencies: [`${name}-appearance`],
				use,
				metadata,
			},
			{
				name: `${name}-planning`,
				testMatch: "planning.spec.ts",
				dependencies: [`${name}-extended`],
				use,
				metadata,
			},
			{
				name: `${name}-board`,
				testMatch: "board-flow.spec.ts",
				dependencies: [`${name}-planning`],
				use,
				metadata,
			},
		],
	};
});

// `perf.spec.ts` is not in any of these: it has its own config (`pnpm check:perf`).
export default defineConfig({
	testDir: ".",
	outputDir: "../test-results",
	reporter: process.env.CI
		? [
				["list"],
				["html", { open: "never", outputFolder: "../playwright-report" }],
			]
		: "list",
	retries: 0,
	workers: servers.length,
	use: {
		browserName: "chromium",
		trace: "retain-on-failure",
		// A wait that never resolves fails with its call log long before the test timeout.
		actionTimeout: 15_000,
	},
	projects: servers.flatMap((s) => s.projects),
	webServer: servers.map((s) => ({
		command: `node e2e/serve.mjs ${s.port}`,
		cwd: "..",
		url: `http://localhost:${s.port}/api/v1/health`,
		reuseExistingServer: false,
		timeout: 60_000,
	})),
});
