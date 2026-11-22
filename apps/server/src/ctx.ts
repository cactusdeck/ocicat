import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	appNameOf,
	type Ctx,
	type Db,
	type Dialect,
	emptyHooks,
} from "@cactusdeck/pulso-core";
import { newId, randomToken, sha256Hex } from "./adapters/crypto";
import { createDiskFileStore } from "./adapters/files";
import { scryptHasher } from "./adapters/hasher";
import { createMailer, mailEnvOf } from "./adapters/mailer";
import { createS3FileStore, prepareTempDir } from "./adapters/s3Files";
import { createSecrets } from "./adapters/secrets";
import type { Config } from "./config";

// Injected by scripts/build.mjs (esbuild `define`); undefined in dev and tests.
declare const __PULSO_VERSION__: string | undefined;

/** This build's Pulso version (also written into backups). */
export function readVersion(): string {
	if (typeof __PULSO_VERSION__ !== "undefined") return __PULSO_VERSION__;
	const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
	return (JSON.parse(raw) as { version: string }).version;
}

/** Where the installation's encryption key lives; back it up together with the database. */
export function secretKeyPath(config: Pick<Config, "dataDir">): string {
	return join(config.dataDir, "secret.key");
}

/** Where streamed uploads wait before they go to S3: `<PULSO_DATA_DIR>/tmp`. */
export function uploadTempDir(config: Pick<Config, "dataDir">): string {
	return join(config.dataDir, "tmp");
}

/**
 * Boot step for file storage, after the data directory exists: with S3, the
 * upload temporaries' directory is created and a crash's leftovers removed.
 */
export async function prepareStorage(
	config: Pick<Config, "dataDir" | "s3">,
): Promise<void> {
	if (config.s3) await prepareTempDir(uploadTempDir(config));
}

/** Which transaction the running code is inside, across `await`s (see `Ctx.txScope`). */
function txScopeOf(
	store: AsyncLocalStorage<object>,
): NonNullable<Ctx["txScope"]> {
	return {
		run: (tx, fn) => store.run(tx, fn),
		current: () => store.getStore(),
	};
}

/**
 * The one base `Ctx` of the process, over what `openDatabase` opened. Build it
 * once per database: core's write queue is keyed on the identity of `ctx.db`,
 * so never clone or rebuild it.
 */
export function buildCtx(
	config: Config,
	{ db, dialect }: { db: Db; dialect: Dialect },
): Ctx {
	const ctx: Ctx = {
		db,
		dialect,
		now: Date.now,
		newId,
		randomToken,
		sha256: sha256Hex,
		hasher: scryptHasher,
		// Set below: the mailer reads the saved settings through this ctx's db and secrets.
		mailer: null,
		mailEnv: config.smtp ? mailEnvOf(config.smtp) : null,
		mailDelayMs: config.mailDelayMs,
		files: config.s3
			? createS3FileStore(config.s3, {
					tempDir: uploadTempDir(config),
					appName: () => appNameOf(ctx),
				})
			: createDiskFileStore(join(config.dataDir, "files"), {
					minFreeBytes: config.minFreeBytes,
					appName: () => appNameOf(ctx),
				}),
		// Creates `<dataDir>/secret.key` (mode 600) on first use.
		secrets: createSecrets(secretKeyPath(config)),
		// `attachRealtime` (realtime/socket.ts) replaces this with the live hub.
		bus: { publish() {} },
		log: { warn: (message) => console.warn(`[pulso] ${message}`) },
		policies: [],
		hooks: emptyHooks(),
		txScope: txScopeOf(new AsyncLocalStorage<object>()),
		publicUrl: config.publicUrl,
		version: readVersion(),
		providers: {
			google: config.google !== null,
			github: config.github !== null,
		},
	};
	// Always a mailer: whether mail is configured is `mailReady(ctx)`, which can
	// change while running (Administración → Correo).
	ctx.mailer = createMailer({
		env: config.smtp,
		db: ctx.db,
		secrets: ctx.secrets,
	});
	return ctx;
}
