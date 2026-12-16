import { existsSync } from "node:fs";
import { serve } from "@hono/node-server";
import { getInstance } from "@ocicat/core";
import { OcicatError } from "@ocicat/shared";
import { checkS3Storage, createS3FileStore } from "./adapters/s3Files";
import { startHeartbeat } from "./backup";
import { ConfigError, heapCapWarning, listenHost, loadConfig } from "./config";
import { buildCtx, prepareStorage, secretKeyPath, uploadTempDir } from "./ctx";
import { startCycleJobs } from "./cycleJobs";
import { settleDatabaseMark } from "./databaseMark";
import {
	BootError,
	databaseWhere,
	EXIT_LOCK_TAKEN,
	type OpenedDatabase,
	openDatabase,
} from "./db";
import { createExtensionHost, type ExtensionHostDeps } from "./extensions/host";
import { createApp } from "./http/app";
import { createLimits } from "./http/limits";
import { setupTokenFor } from "./http/setupToken";
import { createImportJobs } from "./importJobs";
import { createIntake } from "./intake";
import { maintenanceSteps, startJobs } from "./jobs";
import type { TrustedKeys } from "./license/keys";
import { createLicenseManager } from "./license/manager";
import { listenErrorMessage } from "./listenError";
import { renderOutbox, startMailJobs } from "./mailJobs";
import { createMcp } from "./mcp/server";
import { attachRealtime } from "./realtime/socket";
import { shutdownInOrder, stopBackground, trackConnections } from "./shutdown";
import { createWebhookRunner, guardSecretKey, selfGuard } from "./webhooks";

function fail(message: string): never {
	console.error(message);
	process.exit(1);
}

/** What `runOcicat` needs besides the environment. */
export type OcicatBoot = {
	/** The public keys this build trusts for licenses and modules. */
	trustedKeys: TrustedKeys;
};

/**
 * Starts Ocicat from `env`: configuration, database, extension host, license
 * and module (activated before listening), the server and its background
 * work, and the orderly shutdown on SIGTERM/SIGINT. `main.ts` calls it with
 * this build's keys; nothing else reads `process.env`.
 */
export async function runOcicat(
	env: NodeJS.ProcessEnv,
	options: OcicatBoot,
): Promise<void> {
	const config = (() => {
		try {
			return loadConfig(env);
		} catch (err) {
			if (err instanceof ConfigError) return fail(err.message);
			throw err;
		}
	})();
	const heapNote = heapCapWarning(env);
	if (heapNote) console.warn(`[ocicat] ${heapNote}`);

	// Cheap and without side effects: check the bucket before touching the database.
	if (config.s3) {
		const s3 = config.s3;
		const probe = createS3FileStore(s3, { tempDir: uploadTempDir(config) });
		await checkS3Storage(probe, s3).catch((err: unknown) => {
			if (err instanceof BootError) return fail(err.message);
			throw err;
		});
	}

	// `ocicat restore` refuses while this file is fresh, from before the
	// migration until the process exits (after the database closes); a crash
	// leaves it to go stale in 30 s (6 h if it died migrating).
	const heartbeat = startHeartbeat(config.dataDir);
	process.on("exit", () => heartbeat.stop());
	// PostgreSQL: another Ocicat took the lock while its connection was cut.
	// Until the server runs there is nothing to wind down; then, a clean stop.
	let lockTaken = (message: string): void => {
		console.error(`[ocicat] ${message}`);
		process.exit(EXIT_LOCK_TAKEN);
	};
	// The database driver is synchronous: no beat while migrating, so the
	// heartbeat says "migrating" (restore then waits up to 6 h, not 30 s).
	const database = await openDatabase(config, {
		beforeMigrating: () => heartbeat.setMigrating(true),
		onLockTaken: (message) => lockTaken(message),
	}).catch((err: unknown) => {
		if (err instanceof OcicatError || err instanceof BootError)
			return fail(err.message);
		throw err;
	});
	heartbeat.setMigrating(false);
	await prepareStorage(config).catch((err: unknown) => {
		const code = (err as { code?: unknown })?.code;
		return fail(
			`Cannot prepare the temporary folder ${uploadTempDir(config)} (${typeof code === "string" ? code : "unexpected error"}).`,
		);
	});
	if (config.webDir && !existsSync(config.webDir)) {
		console.error(
			`Warning: OCICAT_WEB_DIR points to a folder that does not exist (${config.webDir}); only the API is served.`,
		);
	}
	const keyExisted = existsSync(secretKeyPath(config));
	const ctx = buildCtx(config, database);
	// The extension host. Before a module's migrations, SQLite is copied like
	// before Ocicat's own (PostgreSQL's copies are pg_dump's), and the heartbeat
	// says "migrating" until they end (the driver blocks the beats meanwhile).
	const extensions = createExtensionHost({
		ctx,
		config,
		...moduleMigrationHooks({ heartbeat, database }),
	});
	// The license key and the signed module: loaded before the server listens.
	const license = createLicenseManager({
		ctx,
		config,
		host: extensions,
		keys: options.trustedKeys,
	});
	// The data directory's files belong to one database: with another one, the
	// orphan sweep would delete them all. Refuse before any job starts.
	const refusal = await settleDatabaseMark(ctx, config, {
		where: databaseWhere(config.database),
		log: (line) => console.warn(`[ocicat] ${line}`),
	});
	if (refusal !== null) {
		await database.close().catch(() => {});
		fail(refusal);
	}
	// A key created now cannot read secrets stored with an older one: say so and pause them.
	await guardSecretKey(ctx, keyExisted, (line) =>
		console.warn(`[ocicat] ${line}`),
	);
	// A fresh public instance can be claimed by whoever reaches /setup first:
	// the person with console access gets a link that carries the secret.
	const setupToken = setupTokenFor(config, (await getInstance(ctx)).setupDone);
	// Shutdown's switch, shared by everything that takes work.
	const intake = createIntake();
	const mcp = createMcp({ ctx, timeZone: config.timeZone, extensions, intake });
	const limits = createLimits();
	// Webhooks (agents' wake-ups and workspace events): created before the app,
	// whose "Test" and "Redeliver" send through it; its loop starts below.
	const webhooks = createWebhookRunner({ ctx, isSelf: selfGuard(config) });
	// Imports: one runner for the installation, kicked by uploads and starts.
	const imports = createImportJobs({ ctx });
	const app = createApp({
		ctx,
		config,
		intake,
		extensions,
		license,
		setupToken,
		mcp,
		limits,
		webhooks,
		imports,
	});

	// What exists once the server runs; until then a shutdown has none of it.
	let running: {
		server: ReturnType<typeof serve>;
		stopWork: (error: (err: unknown) => void) => Promise<void>;
		connections: ReturnType<typeof trackConnections>;
	} | null = null;
	let stopping = false;
	/**
	 * Stops in order and exits with `code` (1 if it takes more than 10 s and
	 * `code` is 0). Registered before the module is activated: a signal while it
	 * activates waits for that, then unplugs it and closes the database.
	 */
	const shutdown = (why: string, code = 0) => {
		if (stopping) return;
		stopping = true;
		console.log(`${why}, shutting down…`);
		// Not unref'd: what a module awaits at the end (a timer of its own) may
		// keep nothing else alive, and then the process would leave as if done.
		setTimeout(() => process.exit(code || 1), 10_000);
		// Order matters (see shutdownInOrder and stopBackground): first, at once,
		// nothing new is taken (503, the health check too, and upgrades refused),
		// no module is activated any more and the webhook loop starts no pass;
		// the background jobs (mail and imports included) and the webhook loop
		// stop (a sweep, send, piece or delivery in progress finishes), then the
		// live sockets get `bye shutdown` and close, then the MCP sessions (their
		// open streams would hold server.close() just like the sockets); once
		// nothing is in flight the server closes, the extension is unplugged, the
		// after-commit work still queued finishes, and the database closes last.
		// Upgraded sockets are not idle keep-alives: server.close() would wait for
		// them forever. Before the server listens there is no work nor server to stop.
		const live = running;
		shutdownInOrder({
			ctx,
			intake,
			extensions,
			...(live ? { connections: live.connections } : {}),
			stopWork: (error) => (live ? live.stopWork(error) : Promise.resolve()),
			closeServer: () =>
				live
					? new Promise<void>((resolve) => {
							live.server.close(() => resolve());
							// Idle keep-alive connections would hold close() open.
							if ("closeIdleConnections" in live.server)
								live.server.closeIdleConnections();
						})
					: Promise.resolve(),
			closeDatabase: () => database.close(),
		})
			.then(() => process.exit(code))
			.catch((err: unknown) => {
				console.error(err);
				process.exit(1);
			});
	};
	process.on("SIGTERM", () => shutdown("SIGTERM received"));
	process.on("SIGINT", () => shutdown("SIGINT received"));
	lockTaken = (message) => {
		console.error(`[ocicat] ${message}`);
		shutdown("Another Ocicat holds the database lock", EXIT_LOCK_TAKEN);
	};

	// Before listening: no request sees the permissions without the module's
	// policy. `setup` and `start` have 15 s each; whatever happens, Community
	// starts and the license page shows why the module is not active. What
	// the module publishes in `start` reaches nobody (no one is connected yet).
	await license.boot();
	if (stopping) return;

	const hostname = listenHost(config);
	const server = serve(
		{ fetch: app.fetch, port: config.port, hostname },
		(info) => {
			console.log(
				`Ocicat ${ctx.version} listening on port ${info.port} (${config.publicUrl})`,
			);
			if (hostname)
				console.log(
					`Development mode (a localhost OCICAT_PUBLIC_URL): only this machine can reach it, on ${hostname}.`,
				);
			if (setupToken)
				console.log(
					`To set up Ocicat, open: ${config.publicUrl}/setup?token=${setupToken}`,
				);
		},
	);
	// A port in use (or any server error): the same orderly way out, with 1.
	server.on("error", (err: unknown) => {
		const message = listenErrorMessage(err, config.port);
		console.error(message ?? err);
		shutdown("The server cannot listen", 1);
	});

	// Before any connection: a shutdown cuts what remains past its bound.
	const connections = trackConnections(server);
	// The live hub becomes `ctx.bus`; the upgrade is answered before Hono.
	const realtime = attachRealtime({ server, ctx, config, limits, intake });
	// Housekeeping: first sweep after a minute, then every 6 hours, with the
	// active extension's steps after Ocicat's.
	const ownSteps = maintenanceSteps(ctx);
	const jobs = startJobs({
		ctx,
		steps: () => [...ownSteps, ...extensions.maintenanceSteps()],
	});
	// Cycle hand-over: a pass 30 s after start, then every 15 minutes.
	const cycleJobs = startCycleJobs({ ctx, timeZone: config.timeZone });
	mcp.start();
	// Outgoing mail: a pass every 30 s queues the daily digests due in
	// OCICAT_TIMEZONE and sends what core queued (notices and digests).
	const mailJobs = startMailJobs({
		ctx,
		render: renderOutbox(ctx),
		timeZone: config.timeZone,
		everyMs: config.mailEveryMs,
	});
	// Webhooks: a pass every 15 s over what core queued.
	webhooks.start();
	// Imports: a pass now (one cut by a restart resumes), then every 5 s and on each kick.
	imports.start();
	running = {
		server,
		connections,
		stopWork: (error) =>
			stopBackground(
				{
					jobs: [jobs, cycleJobs, mailJobs, imports],
					webhooks,
					realtime,
					mcp,
				},
				error,
			),
	};
}

/**
 * The host's hooks around a module's migrations: the heartbeat says
 * "migrating" from before the copy until they end (applied or failed), so
 * that `ocicat restore` waits; SQLite is copied first.
 */
export function moduleMigrationHooks(deps: {
	heartbeat: { setMigrating(on: boolean): void };
	database: Pick<OpenedDatabase, "backup">;
	warn?: (line: string) => void;
}): Pick<ExtensionHostDeps, "beforeMigrating" | "afterMigrating"> {
	const warn =
		deps.warn ?? ((line: string) => console.warn(`[ocicat] ${line}`));
	return {
		beforeMigrating: async ({ id }) => {
			deps.heartbeat.setMigrating(true);
			if (deps.database.backup) return deps.database.backup(`ext-${id}`);
			warn(
				`Applying the migrations of extension ${id} without a prior backup: with PostgreSQL, Ocicat does not copy the database. Make your backups with pg_dump or with your provider's.`,
			);
		},
		afterMigrating: () => deps.heartbeat.setMigrating(false),
	};
}
