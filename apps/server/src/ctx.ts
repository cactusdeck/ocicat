import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Ctx, Db } from "@cactusdeck/pulso-core";
import { newId, randomToken, sha256Hex } from "./adapters/crypto";
import { createDiskFileStore } from "./adapters/files";
import { scryptHasher } from "./adapters/hasher";
import { createMailer } from "./adapters/mailer";
import type { Config } from "./config";

// Injected by scripts/build.mjs (esbuild `define`); undefined in dev and tests.
declare const __PULSO_VERSION__: string | undefined;

function readVersion(): string {
	if (typeof __PULSO_VERSION__ !== "undefined") return __PULSO_VERSION__;
	const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
	return (JSON.parse(raw) as { version: string }).version;
}

/**
 * The one base `Ctx` of the process. Build it once per database: core's write
 * queue is keyed on the identity of `ctx.db`, so never clone or rebuild it.
 */
export function buildCtx(config: Config, db: Db): Ctx {
	return {
		db,
		now: Date.now,
		newId,
		randomToken,
		sha256: sha256Hex,
		hasher: scryptHasher,
		mailer: config.smtp ? createMailer(config.smtp) : null,
		files: createDiskFileStore(join(config.dataDir, "files")),
		// Replaced by the live hub in a later task; until then events go nowhere.
		bus: { publish() {} },
		log: { warn: (message) => console.warn(`[pulso] ${message}`) },
		policies: [],
		publicUrl: config.publicUrl,
		version: readVersion(),
		providers: {
			google: config.google !== null,
			github: config.github !== null,
		},
	};
}
