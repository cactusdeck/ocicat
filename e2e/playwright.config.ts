import { defineConfig } from "@playwright/test";
import { imageOf } from "./image.mjs";

// No page snapshot in error-context.md: on a failure Playwright writes the page's ARIA tree
// there, and a page with a public link or a token in a field (Compartir, Agentes) would leave
// that credential in test-results/ and in the report CI uploads. The error and the code excerpt
// stay. Workers inherit the variable and load this file too.
process.env.PLAYWRIGHT_NO_COPY_PROMPT ??= "1";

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
						{ name: "ocicat.theme", value: theme },
						{ name: "ocicat.locale", value: locale },
					],
				},
			],
		},
	};
}

// Which databases the servers run on: OCICAT_E2E_DB=sqlite|postgres|all (`pnpm e2e` sets it,
// see e2e/run.mjs; run directly, PostgreSQL only when OCICAT_TEST_PG_URL is set).
const databases =
	process.env.OCICAT_E2E_DB ??
	(process.env.OCICAT_TEST_PG_URL ? "all" : "sqlite");
const onSqlite = databases !== "postgres";
const onPostgres = databases !== "sqlite";

// The release gate (e2e/image.mjs): with OCICAT_E2E_IMAGE every server but the license spec's
// is a container of that image (serve.mjs), given only the variables of its `env` below.
const image = imageOf();

type Metadata = {
	locale: (typeof locales)[number];
	theme: (typeof themes)[number];
	/** PostgreSQL servers: the empty database a spec's own server uses (`ownServer`). */
	ownDatabase?: string;
	/** What serves it: the server built here, the image (OCICAT_E2E_IMAGE) or the e2e entry. */
	runsOn: "source" | "image" | "entry";
};

/** What a server without an `entry` runs on. */
const runsOn = image ? "image" : "source";

type Server = {
	port: number;
	postgres: boolean;
	/** Another server entry than the production one (see `licenseServer`). */
	entry?: string;
	env: Record<string, string>;
	projects: {
		name: string;
		testMatch: string;
		dependencies?: string[];
		use: ReturnType<typeof projectUse>;
		metadata: Metadata;
	}[];
};

// Each chain server serves twelve Playwright projects, one after the other (`dependencies`): the
// account journey (it creates the instance), the views spec, the live-updates spec, the
// agents-over-MCP spec, the appearance spec, the extended-tasks spec, the planning spec, the
// board-flow spec, the integrations spec, the calendar spec, the public-link spec (its guesses
// leave a connection blocked for 15 minutes, on a made-up address of its own) and the spec of
// the errors' language (last: it adds a person and a project no other spec expects).
const CHAIN = [
	["", "accounts.spec.ts"],
	["-views", "views.spec.ts"],
	["-realtime", "realtime.spec.ts"],
	["-mcp", "mcp.spec.ts"],
	["-appearance", "appearance.spec.ts"],
	["-extended", "tasks-extended.spec.ts"],
	["-planning", "planning.spec.ts"],
	["-board", "board-flow.spec.ts"],
	["-integrations", "integrations.spec.ts"],
	["-calendar", "calendar.spec.ts"],
	["-public", "public-link.spec.ts"],
	["-i18n", "i18n-errors.spec.ts"],
] as const;

/** The database a spec's own server uses on a PostgreSQL server of `port` (see serve.mjs). */
const ownDatabase = (port: number) => `ocicat_e2e_${port}_own`;

function chainServer(
	port: number,
	name: string,
	locale: Metadata["locale"],
	theme: Metadata["theme"],
	postgres: boolean,
): Server {
	const use = projectUse(port, locale, theme);
	const metadata: Metadata = postgres
		? { locale, theme, ownDatabase: ownDatabase(port), runsOn }
		: { locale, theme, runsOn };
	return {
		port,
		postgres,
		env: {},
		projects: CHAIN.map(([suffix, testMatch], i) => ({
			name: `${name}${suffix}`,
			testMatch,
			...(i > 0 ? { dependencies: [`${name}${CHAIN[i - 1]?.[0]}`] } : {}),
			use,
			metadata,
		})),
	};
}

// Mail has servers of its own, so the instance-wide SMTP settings it saves touch no other spec.
// They start without OCICAT_SMTP_URL (the admin sets mail up on the screen, pointing at the
// spec's local receiver) and with short mail times (test-only variables): a notice waits 4 s
// to be grouped and the mail job runs every second.
function mailServer(
	port: number,
	name: string,
	locale: Metadata["locale"],
	theme: Metadata["theme"],
	postgres: boolean,
): Server {
	return {
		port,
		postgres,
		env: {
			// Empty even if the shell has one: the screen must be the one that sets mail up.
			OCICAT_SMTP_URL: "",
			OCICAT_MAIL_DELAY_MS: "4000",
			OCICAT_MAIL_EVERY_MS: "1000",
		},
		projects: [
			{
				name,
				testMatch: "mail.spec.ts",
				use: projectUse(port, locale, theme),
				metadata: { locale, theme, runsOn },
			},
		],
	};
}

// The burst spec has servers of its own too: it makes a hundred projects, which no other spec's
// lists, searches or sidebar should carry.
function burstServer(
	port: number,
	name: string,
	locale: Metadata["locale"],
	theme: Metadata["theme"],
	postgres: boolean,
): Server {
	return {
		port,
		postgres,
		env: {},
		projects: [
			{
				name,
				testMatch: "burst.spec.ts",
				use: projectUse(port, locale, theme),
				metadata: { locale, theme, runsOn },
			},
		],
	};
}

// The license spec has servers of its own, started from the e2e entry, which trusts the run's
// ephemeral keys: e2e/run.mjs compiles it, signs the sample module and a license key, and says
// where they are (OCICAT_E2E_LICENSE_DIR). The spec also starts one more server of the same entry
// (`ownServer`, on `ownDatabase` with PostgreSQL), to restart it. Every other server runs the
// production `dist/main.js`, which never sees the keys.
const E2E_ENTRY = "e2e/.build/mainE2e.js";
const licenseRun = Boolean(process.env.OCICAT_E2E_LICENSE_DIR);
if (!licenseRun && process.env.TEST_WORKER_INDEX === undefined)
	console.log(
		"license.spec.ts is skipped: its keys and signed module are made by e2e/run.mjs (pnpm e2e).",
	);

function licenseServer(
	port: number,
	name: string,
	locale: Metadata["locale"],
	theme: Metadata["theme"],
	postgres: boolean,
): Server {
	return {
		port,
		postgres,
		entry: E2E_ENTRY,
		env: {},
		projects: [
			{
				name,
				testMatch: "license.spec.ts",
				use: projectUse(port, locale, theme),
				metadata: postgres
					? { locale, theme, ownDatabase: ownDatabase(port), runsOn: "entry" }
					: { locale, theme, runsOn: "entry" },
			},
		],
	};
}

// SQLite: one isolated server (own port and data dir) per theme/language, so they run in
// parallel, and mail in light Spanish and in dark English.
const sqliteServers: Server[] = [
	...matrix.map(({ locale, theme }, index) =>
		chainServer(BASE_PORT + index, `${theme}-${locale}`, locale, theme, false),
	),
	...(
		[
			{ locale: "es", theme: "light" },
			{ locale: "en", theme: "dark" },
		] as const
	).map(({ locale, theme }, index) =>
		mailServer(
			BASE_PORT + matrix.length + index,
			`mail-${theme}-${locale}`,
			locale,
			theme,
			false,
		),
	),
];

// PostgreSQL: the same specs (no copies) once more, in light Spanish, each server on a
// database of its own on the run's PostgreSQL.
const PG_PORT = BASE_PORT + sqliteServers.length;
const postgresServers: Server[] = [
	chainServer(PG_PORT, "light-es-pg", "es", "light", true),
	mailServer(PG_PORT + 1, "mail-light-es-pg", "es", "light", true),
];

// The license spec once per database: SQLite in light Spanish, PostgreSQL in dark English.
const LICENSE_PORT = PG_PORT + postgresServers.length;
const licenseServers: Server[] = licenseRun
	? [
			...(onSqlite
				? [licenseServer(LICENSE_PORT, "license", "es", "light", false)]
				: []),
			...(onPostgres
				? [licenseServer(LICENSE_PORT + 1, "license-pg", "en", "dark", true)]
				: []),
		]
	: [];

// The burst spec once per database: SQLite in dark English, PostgreSQL in light Spanish. Ports of
// its own, after every other server's (4310 on) and not `pnpm check:perf`'s (4320).
const BURST_PORT = 4330;
const burstServers: Server[] = [
	...(onSqlite ? [burstServer(BURST_PORT, "burst", "en", "dark", false)] : []),
	...(onPostgres
		? [burstServer(BURST_PORT + 1, "burst-pg", "es", "light", true)]
		: []),
];

const allServers = [
	...(onSqlite ? sqliteServers : []),
	...(onPostgres ? postgresServers : []),
	...licenseServers,
	...burstServers,
];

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
	// One worker per server by default; OCICAT_E2E_WORKERS caps it on small machines (CI's
	// private runners have two cores: every server's tests still run, only fewer at once).
	workers: process.env.OCICAT_E2E_WORKERS
		? Math.min(Number(process.env.OCICAT_E2E_WORKERS), allServers.length)
		: allServers.length,
	use: {
		browserName: "chromium",
		trace: "retain-on-failure",
		// A wait that never resolves fails with its call log long before the test timeout.
		actionTimeout: 15_000,
	},
	projects: allServers.flatMap((s) => s.projects),
	webServer: allServers.map((s) => ({
		command: `node e2e/serve.mjs ${s.port}${s.postgres ? " --postgres" : ""}${s.entry ? ` --entry ${s.entry}` : ""}`,
		cwd: "..",
		env:
			image && !s.entry
				? { ...s.env, OCICAT_E2E_SERVER_ENV: JSON.stringify(s.env) }
				: s.env,
		url: `http://localhost:${s.port}/api/v1/health`,
		reuseExistingServer: false,
		timeout: 60_000,
		// A signal serve.mjs can answer: it removes its data dir and drops its databases.
		gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
	})),
});
