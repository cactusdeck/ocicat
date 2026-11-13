import { readFileSync } from "node:fs";
import type { Ctx, Db } from "@cactusdeck/pulso-core";
import { newId, randomToken, sha256Hex } from "./adapters/crypto";
import { scryptHasher } from "./adapters/hasher";
import { createMailer } from "./adapters/mailer";
import type { Config } from "./config";

// Same relative path from src/ctx.ts and from the bundled dist/main.js.
function readVersion(): string {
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
		policies: [],
		publicUrl: config.publicUrl,
		version: readVersion(),
		providers: {
			google: config.google !== null,
			github: config.github !== null,
		},
	};
}
