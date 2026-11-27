import { existsSync } from "node:fs";
import { getInstance } from "@cactusdeck/pulso-core";
import { PulsoError } from "@cactusdeck/pulso-shared";
import { serve } from "@hono/node-server";
import { checkS3Storage, createS3FileStore } from "./adapters/s3Files";
import { startHeartbeat } from "./backup";
import { ConfigError, heapCapWarning, loadConfig } from "./config";
import { buildCtx, prepareStorage, secretKeyPath, uploadTempDir } from "./ctx";
import { startCycleJobs } from "./cycleJobs";
import { settleDatabaseMark } from "./databaseMark";
import { BootError, databaseWhere, EXIT_LOCK_TAKEN, openDatabase } from "./db";
import { createExtensionHost } from "./extensions/host";
import { createApp } from "./http/app";
import { createLimits } from "./http/limits";
import { setupTokenFor } from "./http/setupToken";
import { createImportJobs } from "./importJobs";
import { createIntake } from "./intake";
import { maintenanceSteps, startJobs } from "./jobs";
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

async function main(): Promise<void> {
	const config = (() => {
		try {
			return loadConfig(process.env);
		} catch (err) {
			if (err instanceof ConfigError) return fail(err.message);
			throw err;
		}
	})();
	const heapNote = heapCapWarning(process.env);
	if (heapNote) console.warn(`[pulso] ${heapNote}`);

	// Cheap and without side effects: check the bucket before touching the database.
	if (config.s3) {
		const s3 = config.s3;
		const probe = createS3FileStore(s3, { tempDir: uploadTempDir(config) });
		await checkS3Storage(probe, s3).catch((err: unknown) => {
			if (err instanceof BootError) return fail(err.message);
			throw err;
		});
	}

	// `pulso restore` refuses while this file is fresh, from before the
	// migration until the process exits (after the database closes); a crash
	// leaves it to go stale in 30 s (6 h if it died migrating).
	const heartbeat = startHeartbeat(config.dataDir);
	process.on("exit", () => heartbeat.stop());
	// PostgreSQL: another Pulso took the lock while its connection was cut.
	// Until the server runs there is nothing to wind down; then, a clean stop.
	let lockTaken = (message: string): void => {
		console.error(`[pulso] ${message}`);
		process.exit(EXIT_LOCK_TAKEN);
	};
	// The database driver is synchronous: no beat while migrating, so the
	// heartbeat says "migrating" (restore then waits up to 6 h, not 30 s).
	const database = await openDatabase(config, {
		beforeMigrating: () => heartbeat.setMigrating(true),
		onLockTaken: (message) => lockTaken(message),
	}).catch((err: unknown) => {
		if (err instanceof PulsoError || err instanceof BootError)
			return fail(err.message);
		throw err;
	});
	heartbeat.setMigrating(false);
	await prepareStorage(config).catch((err: unknown) => {
		const code = (err as { code?: unknown })?.code;
		return fail(
			`No se puede preparar la carpeta temporal ${uploadTempDir(config)} (${typeof code === "string" ? code : "error inesperado"}).`,
		);
	});
	if (config.webDir && !existsSync(config.webDir)) {
		console.error(
			`Aviso: PULSO_WEB_DIR apunta a una carpeta que no existe (${config.webDir}); se sirve solo la API.`,
		);
	}
	const keyExisted = existsSync(secretKeyPath(config));
	const ctx = buildCtx(config, database);
	// The extension host: nothing is active until one is activated (plan 03
	// loads a signed module). Before an extension's migrations, SQLite is
	// copied like before Pulso's own; PostgreSQL's copies are pg_dump's.
	const extensions = createExtensionHost({
		ctx,
		config,
		beforeMigrating: async ({ id }) => {
			if (database.backup) return database.backup(`ext-${id}`);
			console.warn(
				`[pulso] Se aplican las migraciones de la extensión ${id} sin copia previa: con PostgreSQL, Pulso no copia la base. Haz tus copias con pg_dump o con las del proveedor.`,
			);
		},
	});
	// The data directory's files belong to one database: with another one, the
	// orphan sweep would delete them all. Refuse before any job starts.
	const refusal = await settleDatabaseMark(ctx, config, {
		where: databaseWhere(config.database),
		log: (line) => console.warn(`[pulso] ${line}`),
	});
	if (refusal !== null) {
		await database.close().catch(() => {});
		fail(refusal);
	}
	// A key created now cannot read secrets stored with an older one: say so and pause them.
	await guardSecretKey(ctx, keyExisted, (line) =>
		console.warn(`[pulso] ${line}`),
	);
	// A fresh public instance can be claimed by whoever reaches /setup first:
	// the person with console access gets a link that carries the secret.
	const setupToken = setupTokenFor(config, (await getInstance(ctx)).setupDone);
	// Shutdown's switch, shared by everything that takes work.
	const intake = createIntake();
	const mcp = createMcp({ ctx, timeZone: config.timeZone, extensions, intake });
	const limits = createLimits();
	// Webhooks (agents' wake-ups and workspace events): created before the app,
	// whose "Probar" and "Reenviar" send through it; its loop starts below.
	const webhooks = createWebhookRunner({ ctx, isSelf: selfGuard(config) });
	// Imports: one runner for the installation, kicked by uploads and starts.
	const imports = createImportJobs({ ctx });
	const app = createApp({
		ctx,
		config,
		intake,
		extensions,
		setupToken,
		mcp,
		limits,
		webhooks,
		imports,
	});

	const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
		console.log(
			`Pulso ${ctx.version} escuchando en el puerto ${info.port} (${config.publicUrl})`,
		);
		if (setupToken)
			console.log(
				`Para configurar Pulso abre: ${config.publicUrl}/setup?token=${setupToken}`,
			);
	});

	// Before any connection: a shutdown cuts what remains past its bound.
	const connections = trackConnections(server);
	// The live hub becomes `ctx.bus`; the upgrade is answered before Hono.
	const realtime = attachRealtime({ server, ctx, config, limits, intake });
	// Housekeeping: first sweep after a minute, then every 6 hours, with the
	// active extension's steps after Pulso's.
	const ownSteps = maintenanceSteps(ctx);
	const jobs = startJobs({
		ctx,
		steps: () => [...ownSteps, ...extensions.maintenanceSteps()],
	});
	// Cycle hand-over: a pass 30 s after start, then every 15 minutes.
	const cycleJobs = startCycleJobs({ ctx, timeZone: config.timeZone });
	mcp.start();
	// Outgoing mail: a pass every 30 s queues the daily digests due in
	// PULSO_TIMEZONE and sends what core queued (notices and digests).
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

	server.on("error", (err: unknown) => {
		const message = listenErrorMessage(err, config.port);
		database
			.close()
			.catch(() => {})
			.finally(() => {
				if (message) return fail(message);
				console.error(err);
				process.exit(1);
			});
	});

	let stopping = false;
	/** Stops in order and exits with `code` (1 if it takes more than 10 s and `code` is 0). */
	const shutdown = (why: string, code = 0) => {
		if (stopping) return;
		stopping = true;
		console.log(`${why}, cerrando…`);
		// Not unref'd: what a module awaits at the end (a timer of its own) may
		// keep nothing else alive, and then the process would leave as if done.
		setTimeout(() => process.exit(code || 1), 10_000);
		// Order matters (see shutdownInOrder and stopBackground): first, at once,
		// nothing new is taken (503, the health check too, and upgrades refused)
		// and the webhook loop starts no pass; the background jobs (mail and
		// imports included) and the webhook loop stop (a sweep, send, piece or
		// delivery in progress finishes), then the live sockets get `bye
		// shutdown` and close, then the MCP sessions (their open
		// streams would hold server.close() just like the sockets); once nothing
		// is in flight the server closes, the extension is unplugged, the
		// after-commit work still queued finishes, and the database closes last.
		// Upgraded sockets are not idle keep-alives: server.close() would wait for
		// them forever.
		shutdownInOrder({
			ctx,
			intake,
			extensions,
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
			closeServer: () =>
				new Promise<void>((resolve) => {
					server.close(() => resolve());
					// Idle keep-alive connections would hold close() open.
					if ("closeIdleConnections" in server) server.closeIdleConnections();
				}),
			closeDatabase: () => database.close(),
		})
			.then(() => process.exit(code))
			.catch((err: unknown) => {
				console.error(err);
				process.exit(1);
			});
	};
	process.on("SIGTERM", () => shutdown("SIGTERM recibido"));
	process.on("SIGINT", () => shutdown("SIGINT recibido"));
	lockTaken = (message) => {
		console.error(`[pulso] ${message}`);
		shutdown("Otro Pulso tiene el bloqueo de la base", EXIT_LOCK_TAKEN);
	};
}

main().catch((err: unknown) => {
	console.error(err);
	process.exit(1);
});
