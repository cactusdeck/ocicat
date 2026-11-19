import { defineConfig } from "@playwright/test";

const BASE_PORT = 4310;
const themes = ["light", "dark"] as const;
const locales = ["es", "en"] as const;

const matrix = locales.flatMap((locale) =>
	themes.map((theme) => ({ locale, theme })),
);

/** What a project of `port` runs in: its origin, language, theme and remembered settings. */
function projectUse(
	port: number,
	locale: (typeof locales)[number],
	theme: (typeof themes)[number],
) {
	const origin = `http://localhost:${port}`;
	return {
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
}

// One isolated server (own port and data dir) per theme/language, so they can run in parallel.
// Each server serves nine Playwright projects, one after the other (`dependencies`): the
// account journey (it creates the instance), the views spec, the live-updates spec, the
// agents-over-MCP spec, the appearance spec, the extended-tasks spec, the planning spec, the
// board-flow spec and the integrations spec.
const servers = matrix.map(({ locale, theme }, index) => {
	const port = BASE_PORT + index;
	const name = `${theme}-${locale}`;
	const use = projectUse(port, locale, theme);
	const metadata = { locale, theme };
	return {
		port,
		env: {},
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
			{
				name: `${name}-integrations`,
				testMatch: "integrations.spec.ts",
				dependencies: [`${name}-board`],
				use,
				metadata,
			},
		],
	};
});

// Mail has servers of its own, so the instance-wide SMTP settings it saves touch no other spec:
// one in light Spanish and one in dark English. They start without PULSO_SMTP_URL (the admin
// sets mail up on the screen, pointing at the spec's local receiver) and with short mail times
// (test-only variables): a notice waits 4 s to be grouped and the mail job runs every second.
const mailServers = (
	[
		{ locale: "es", theme: "light" },
		{ locale: "en", theme: "dark" },
	] as const
).map(({ locale, theme }, index) => {
	const port = BASE_PORT + matrix.length + index;
	return {
		port,
		env: {
			// Empty even if the shell has one: the screen must be the one that sets mail up.
			PULSO_SMTP_URL: "",
			PULSO_MAIL_DELAY_MS: "4000",
			PULSO_MAIL_EVERY_MS: "1000",
		},
		projects: [
			{
				name: `mail-${theme}-${locale}`,
				testMatch: "mail.spec.ts",
				use: projectUse(port, locale, theme),
				metadata: { locale, theme },
			},
		],
	};
});

const allServers = [...servers, ...mailServers];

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
	workers: allServers.length,
	use: {
		browserName: "chromium",
		trace: "retain-on-failure",
		// A wait that never resolves fails with its call log long before the test timeout.
		actionTimeout: 15_000,
	},
	projects: allServers.flatMap((s) => s.projects),
	webServer: allServers.map((s) => ({
		command: `node e2e/serve.mjs ${s.port}`,
		cwd: "..",
		env: s.env,
		url: `http://localhost:${s.port}/api/v1/health`,
		reuseExistingServer: false,
		timeout: 60_000,
	})),
});
