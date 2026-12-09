import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { describe, expect, it } from "vitest";
import { BackupError, createBackup, restoreBackup } from "./backup";
import type { CliConfig } from "./config";
import { buildCtx } from "./ctx";
import { openDatabase } from "./db";
import { createExtensionHost } from "./extensions/host";
import {
	createLicenseManager,
	MODULE_DIR,
	MODULE_FILE,
} from "./license/manager";
import { makeTestKeys, signTestLicense } from "./license/testing";
import { testModuleFile } from "./license/testModules";
import { testConfig } from "./testing";

// C22: the signed module goes with the copies (full and files-only, also
// with S3: it lives on the data disk) and a restore leaves `extensions/` as
// the copy had it. The key is in the database: in a full SQLite copy.

const T0 = Date.UTC(2026, 10, 15, 10, 0, 0);
const keys = makeTestKeys();
const KEY = signTestLicense(keys.license);

/** A migrated SQLite data directory with a license key and a saved module. */
async function installed(version = "1.0.0") {
	const full = testConfig();
	await (await openDatabase(full)).close();
	const c = createClient({ url: `file:${join(full.dataDir, "ocicat.db")}` });
	try {
		await c.execute({
			sql: "INSERT INTO instance_settings (key, value) VALUES ('license_key', ?)",
			args: [KEY],
		});
	} finally {
		c.close();
	}
	saveModule(full.dataDir, version);
	const config: CliConfig = {
		dataDir: full.dataDir,
		s3: null,
		database: full.database,
	};
	return { full, config };
}

function saveModule(dataDir: string, version: string) {
	mkdirSync(join(dataDir, MODULE_DIR), { recursive: true, mode: 0o700 });
	writeFileSync(
		join(dataDir, MODULE_DIR, MODULE_FILE),
		testModuleFile(keys.module, { version }),
		{ mode: 0o600 },
	);
}

const moduleOf = (dataDir: string) => join(dataDir, MODULE_DIR, MODULE_FILE);

/** What the next start does: the module the data directory holds, activated. */
async function boot(full: ReturnType<typeof testConfig>) {
	const database = await openDatabase(full);
	try {
		const ctx = buildCtx(full, database);
		ctx.version = "0.0.0";
		const quiet = { info: () => {}, warn: () => {}, error: () => {} };
		const host = createExtensionHost({ ctx, config: full, log: quiet });
		const license = createLicenseManager({
			ctx,
			config: full,
			host,
			keys: keys.trusted,
			warn: () => {},
		});
		await license.boot();
		const status = await license.status();
		await host.deactivate();
		return status;
	} finally {
		await database.close();
	}
}

describe("backups of the signed module (C22)", { timeout: 60_000 }, () => {
	it("a full copy holds the module (0600) and says so; restoring brings it back, and the next start activates it", async () => {
		const { full, config } = await installed("1.0.0");
		const backup = await createBackup(config, { now: T0 });
		const copied = join(backup.dir, MODULE_DIR, MODULE_FILE);
		expect(readFileSync(copied)).toEqual(
			readFileSync(moduleOf(config.dataDir)),
		);
		expect(statSync(copied).mode & 0o777).toBe(0o600);
		const manifest = JSON.parse(
			readFileSync(join(backup.dir, "manifest.json"), "utf8"),
		);
		expect(manifest.module).toBe(true);
		// Afterwards another version replaced it.
		saveModule(config.dataDir, "2.0.0");
		await restoreBackup(config, backup.dir, { now: T0 + 60_000 });
		expect(readFileSync(moduleOf(config.dataDir))).toEqual(
			readFileSync(copied),
		);
		expect((await boot(full)).module).toMatchObject({
			version: "1.0.0",
			state: "active",
		});
	});

	it("the data folder and its full copy hold ocicat.db and extensions/module.ocicatmod; a restore round-trips them", async () => {
		const { full, config } = await installed("1.0.0");
		const names = (dir: string) => readdirSync(dir).sort();
		expect(names(config.dataDir)).toContain("ocicat.db");
		expect(names(join(config.dataDir, "extensions"))).toEqual([
			"module.ocicatmod",
		]);
		const backup = await createBackup(config, { now: T0 });
		expect(names(backup.dir)).toEqual(
			expect.arrayContaining(["extensions", "manifest.json", "ocicat.db"]),
		);
		expect(names(join(backup.dir, "extensions"))).toEqual(["module.ocicatmod"]);
		const everything = readdirSync(backup.dir, { recursive: true }).map(String);
		expect(everything.filter((f) => /\.db$/.test(f))).toEqual(["ocicat.db"]);
		saveModule(config.dataDir, "2.0.0");
		await restoreBackup(config, backup.dir, { now: T0 + 60_000 });
		expect(names(config.dataDir)).toContain("ocicat.db");
		expect(
			readFileSync(join(config.dataDir, "extensions", "module.ocicatmod")),
		).toEqual(readFileSync(join(backup.dir, "extensions", "module.ocicatmod")));
		expect((await boot(full)).module).toMatchObject({
			version: "1.0.0",
			state: "active",
		});
	});

	it("a files-only copy holds it too, also with S3, and its restore brings it back", async () => {
		const { config } = await installed();
		const s3 = {
			endpoint: "https://s3.example.com",
			bucket: "b",
			region: "auto",
			accessKeyId: "id",
			secretAccessKey: "secret",
			forcePathStyle: true,
		} as unknown as CliConfig["s3"];
		const backup = await createBackup(
			{ ...config, s3 },
			{ now: T0, filesOnly: true },
		);
		expect(readdirSync(backup.dir).sort()).toEqual([
			"extensions",
			"manifest.json",
		]);
		expect(readdirSync(join(backup.dir, MODULE_DIR))).toEqual([MODULE_FILE]);
		const before = readFileSync(moduleOf(config.dataDir));
		saveModule(config.dataDir, "2.0.0");
		await restoreBackup({ ...config, s3 }, backup.dir, {
			now: T0 + 60_000,
			filesOnly: true,
		});
		expect(readFileSync(moduleOf(config.dataDir))).toEqual(before);
	});

	it("never copies a temporary file of an upload in flight", async () => {
		const { config } = await installed();
		writeFileSync(
			join(config.dataDir, MODULE_DIR, ".module-1.tmp"),
			"a medias",
		);
		const backup = await createBackup(config, { now: T0 });
		expect(readdirSync(join(backup.dir, MODULE_DIR))).toEqual([MODULE_FILE]);
	});

	it("restoring a copy without a module removes the one installed (and keeps it aside)", async () => {
		const { full, config } = await installed();
		const saved = readFileSync(moduleOf(config.dataDir));
		const { rmSync } = await import("node:fs");
		rmSync(join(config.dataDir, MODULE_DIR), { recursive: true });
		const backup = await createBackup(config, { now: T0 });
		expect(
			JSON.parse(readFileSync(join(backup.dir, "manifest.json"), "utf8"))
				.module,
		).toBe(false);
		saveModule(config.dataDir, "1.0.0");
		const { previous } = await restoreBackup(config, backup.dir, {
			now: T0 + 60_000,
		});
		expect(existsSync(moduleOf(config.dataDir))).toBe(false);
		expect(readFileSync(join(previous ?? "", MODULE_DIR, MODULE_FILE))).toEqual(
			saved,
		);
		expect((await boot(full)).module).toBeNull();
	});

	it("a copy whose manifest says it holds the module but lost it is refused, nothing touched", async () => {
		const { config } = await installed();
		const backup = await createBackup(config, { now: T0 });
		const { rmSync } = await import("node:fs");
		rmSync(join(backup.dir, MODULE_DIR), { recursive: true });
		const err = await restoreBackup(config, backup.dir, {
			now: T0 + 60_000,
		}).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(BackupError);
		expect(String((err as Error).message)).toContain(
			"extensions/module.ocicatmod",
		);
		expect(existsSync(moduleOf(config.dataDir))).toBe(true);
	});

	it("a manifest with a module field that is not a boolean is damaged", async () => {
		const { config } = await installed();
		const backup = await createBackup(config, { now: T0 });
		const file = join(backup.dir, "manifest.json");
		const manifest = JSON.parse(readFileSync(file, "utf8"));
		writeFileSync(file, JSON.stringify({ ...manifest, module: "yes" }));
		await expect(
			restoreBackup(config, backup.dir, { now: T0 + 60_000 }),
		).rejects.toThrow(/damaged/);
	});
});
