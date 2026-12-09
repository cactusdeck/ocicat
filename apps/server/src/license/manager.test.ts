import {
	chmodSync,
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	type Actor,
	instanceSettings,
	readLicenseKey,
	runTx,
} from "@ocicat/core";
import { refuseWritesTo } from "@ocicat/core/testing";
import { LicenseStatus, OcicatError } from "@ocicat/shared";
import { eq } from "drizzle-orm";
import * as sqliteCore from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { createExtensionHost, HostClosingError } from "../extensions/host";
import { HOST_API_VERSION } from "../extensions/types";
import { bootWork } from "../testing/work";
import { TRUSTED_KEYS } from "./keys";
import {
	createLicenseManager,
	type LicenseManagerDeps,
	MODULE_DIR,
	MODULE_FILE,
	PROBLEM_MESSAGES,
} from "./manager";
import { makeTestKeys, packTestModule, signTestLicense } from "./testing";
import { type TestModuleOptions, testModuleFile } from "./testModules";

const keys = makeTestKeys();
const KEY = signTestLicense(keys.license, { updatesUntil: "2027-01-01" });

/** A booted app whose license manager trusts the test keys. */
async function world(config: Parameters<typeof bootWork>[0] = {}) {
	const w = await bootWork(config, { trustedKeys: keys.trusted });
	const t = w.t;
	const file = join(t.config.dataDir, MODULE_DIR, MODULE_FILE);
	const mod = (o: TestModuleOptions = {}) => testModuleFile(keys.module, o);
	/** The same database and data directory, as a restarted process sees them. */
	const restart = async (
		over: Partial<LicenseManagerDeps["config"]> = {},
		version?: string,
	) => {
		await t.extensions.deactivate();
		if (version) t.ctx.version = version;
		const lines: string[] = [];
		const host = createExtensionHost({
			ctx: t.ctx,
			config: t.config,
			log: {
				info: (m) => lines.push(m),
				warn: (m) => lines.push(m),
				error: (m) => lines.push(m),
			},
		});
		const license = createLicenseManager({
			ctx: t.ctx,
			config: { ...t.config, ...over },
			host,
			keys: keys.trusted,
			warn: (m) => lines.push(m),
		});
		await license.boot();
		return { host, license, lines };
	};
	// Both dialects read and write it alike (as the host's own tests do).
	const kept = sqliteCore.sqliteTable("ext_sample_kept", {
		id: sqliteCore.text("id").primaryKey(),
		at: sqliteCore.integer("at").notNull(),
	});
	const rows = async () =>
		(await t.ctx.db.select({ id: kept.id }).from(kept)).length;
	const keep = () =>
		runTx(t.ctx, (tx) => tx.insert(kept).values({ id: t.ctx.newId(), at: 1 }));
	return { ...w, t, file, mod, restart, rows, keep, license: t.license };
}

/** The refusal's problem (and the rest of its details). */
async function refused(p: Promise<unknown>) {
	const err = await p.then(
		() => null,
		(e: unknown) => e,
	);
	expect(err).toBeInstanceOf(OcicatError);
	const e = err as OcicatError;
	expect(e.code).toBe("validation");
	return e.details as { problem: string; version?: string; detail?: string };
}

describe("LicenseManager: install and activate", { timeout: 60_000 }, () => {
	it("a valid module with a valid key is active at once, saved 0600 in a 0700 folder, and its route answers", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		const status = await w.license.installModule(
			w.admin,
			w.mod({ table: true }),
		);
		expect(status.module).toEqual({
			id: "sample",
			version: "1.0.0",
			ocicat: "0.0",
			publishedAt: "2026-11-01",
			state: "active",
			problem: null,
			detail: null,
		});
		expect(w.t.extensions.status()).toMatchObject({
			state: "active",
			id: "sample",
		});
		expect(statSync(w.file).mode & 0o777).toBe(0o600);
		expect(statSync(join(w.t.config.dataDir, MODULE_DIR)).mode & 0o777).toBe(
			0o700,
		);
		// Only the module, never a temporary file left behind.
		expect(readdirSync(join(w.t.config.dataDir, MODULE_DIR))).toEqual([
			MODULE_FILE,
		]);
		expect((await w.ana.get("/api/v1/ext/sample/hello")).body).toEqual({
			id: "sample",
			version: "1.0.0",
		});
		// The chunk's address follows the bytes (C8).
		expect(w.t.extensions.active()?.ext.build).toMatch(/^[0-9a-f]{64}$/);
	});

	it("status shows the license without the key: buyer, edition, end of updates, last 6, expired", async () => {
		const w = await world();
		expect(await w.license.status()).toEqual({ license: null, module: null });
		const status = await w.license.setKey(w.admin, `  ${KEY}\n`);
		expect(status.license).toEqual({
			buyer: "Test Buyer",
			edition: "pro",
			updatesUntil: "2027-01-01",
			last6: KEY.slice(-6),
			expired: false,
		});
		expect(JSON.stringify(status)).not.toContain(KEY.slice(0, -6));
		// The DTO the page validates: strict, nothing more.
		expect(LicenseStatus.parse(status)).toEqual(status);
		expect(() => LicenseStatus.parse({ ...status, key: KEY })).toThrow();
		const old = signTestLicense(keys.license, { updatesUntil: "2001-01-01" });
		expect((await w.license.setKey(w.admin, old)).license?.expired).toBe(true);
		expect(await readLicenseKey(w.t.ctx)).toBe(old);
	});

	it("a key that does not verify changes nothing: 422 with its problem", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		const other = makeTestKeys();
		expect(
			(await refused(w.license.setKey(w.admin, "OCICAT1.x.y"))).problem,
		).toBe("malformed");
		expect(
			(await refused(w.license.setKey(w.admin, signTestLicense(other.license))))
				.problem,
		).toBe("unknown_key");
		expect(await readLicenseKey(w.t.ctx)).toBe(KEY);
	});

	it.each<
		[string, (w: Awaited<ReturnType<typeof world>>) => Uint8Array, string]
	>([
		[
			"a file that is not a module",
			() => new TextEncoder().encode("hello"),
			"malformed",
		],
		[
			"another signer",
			() => testModuleFile(makeTestKeys().module),
			"unknown_key",
		],
		[
			"a file it does not list",
			(w) => {
				const json = JSON.parse(new TextDecoder().decode(w.mod()));
				json.files["extra.js"] = Buffer.from("x").toString("base64");
				return new TextEncoder().encode(JSON.stringify(json));
			},
			"bad_files",
		],
		[
			"another contract",
			() =>
				packTestModule(keys.module, {
					files: { "server.mjs": "export default {}" },
					manifest: { apiVersion: HOST_API_VERSION + 1 },
				}),
			"other_api",
		],
		[
			"a module that does not load",
			() =>
				packTestModule(keys.module, {
					files: { "server.mjs": "export default {" },
				}),
			"load_failed",
		],
		[
			"a module whose start fails",
			(w) => w.mod({ startThrows: true }),
			"load_failed",
		],
	])(
		"refuses %s without saving or changing anything",
		async (_why, file, problem) => {
			const w = await world();
			await w.license.setKey(w.admin, KEY);
			await w.license.installModule(w.admin, w.mod({ id: "first" }));
			const before = readFileSync(w.file);
			const details = await refused(w.license.installModule(w.admin, file(w)));
			expect(details.problem).toBe(problem);
			expect(readFileSync(w.file)).toEqual(before);
			expect(readdirSync(join(w.t.config.dataDir, MODULE_DIR))).toEqual([
				MODULE_FILE,
			]);
			expect(w.t.extensions.status()).toMatchObject({
				state: "active",
				id: "first",
			});
			expect((await w.license.status()).module).toMatchObject({
				id: "first",
				state: "active",
			});
		},
	);

	it("another version of Ocicat: 422 with the running major.minor", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		const details = await refused(
			w.license.installModule(w.admin, w.mod({ ocicat: "1.3" })),
		);
		expect(details).toEqual({ problem: "other_version", version: "0.0" });
		expect(existsSync(w.file)).toBe(false);
	});

	it("a module whose load fails says why (detail, one line, no key)", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		const details = await refused(
			w.license.installModule(w.admin, w.mod({ startThrows: true })),
		);
		expect(details.detail).toContain("start failed on purpose");
		expect(details.detail).not.toContain(KEY.slice(-12));
	});
});

describe("LicenseManager: without a key, and keys that change (C13, C24)", {
	timeout: 60_000,
}, () => {
	it("a module without a key is kept inactive (no_license); the key afterwards activates it", async () => {
		const w = await world();
		const status = await w.license.installModule(w.admin, w.mod());
		expect(status.module).toMatchObject({
			state: "inactive",
			problem: "no_license",
		});
		expect(existsSync(w.file)).toBe(true);
		expect(w.t.extensions.status().state).toBe("none");
		const after = await w.license.setKey(w.admin, KEY);
		expect(after.module).toMatchObject({ state: "active", problem: null });
		expect(w.t.extensions.status()).toMatchObject({
			state: "active",
			id: "sample",
		});
	});

	it("a module published after the updates: kept inactive with none active; refused with one active", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		const late = w.mod({ version: "2.0.0", publishedAt: "2027-02-01" });
		expect((await w.license.installModule(w.admin, late)).module).toMatchObject(
			{
				version: "2.0.0",
				state: "inactive",
				problem: "after_updates",
			},
		);
		await w.license.installModule(w.admin, w.mod());
		expect(w.t.extensions.status().state).toBe("active");
		expect(
			(await refused(w.license.installModule(w.admin, late))).problem,
		).toBe("after_updates");
		expect(w.t.extensions.status()).toMatchObject({
			state: "active",
			version: "1.0.0",
		});
	});

	it("removing the key deactivates it and keeps its data and file", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		await w.license.installModule(w.admin, w.mod({ table: true }));
		await w.keep();
		const status = await w.license.removeKey(w.admin);
		expect(status).toEqual({
			license: null,
			module: expect.objectContaining({
				state: "inactive",
				problem: "no_license",
			}),
		});
		expect(w.t.extensions.status().state).toBe("none");
		expect(await w.rows()).toBe(1);
		expect(existsSync(w.file)).toBe(true);
		// And the key again brings it back, the same object (no import again).
		const ext = w.t.extensions;
		await w.license.setKey(w.admin, KEY);
		expect(ext.status()).toMatchObject({ state: "active", id: "sample" });
	});

	it("a key whose updates ended before the module was published turns it off (after_updates)", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		await w.license.installModule(w.admin, w.mod());
		const older = signTestLicense(keys.license, { updatesUntil: "2026-10-01" });
		const status = await w.license.setKey(w.admin, older);
		expect(status.module).toMatchObject({
			state: "inactive",
			problem: "after_updates",
		});
		expect(w.t.extensions.status().state).toBe("none");
	});

	it("the after_updates message offers no renewal, in either language", () => {
		const { es, en } = PROBLEM_MESSAGES.after_updates;
		expect(es).toBe(
			"Este módulo salió después de tu periodo de actualizaciones. Usa el módulo anterior.",
		);
		expect(en).toBe(
			"This module came out after your updates period. Use the previous module.",
		);
	});

	it("only an installation admin: a member is refused before anything happens", async () => {
		const w = await world();
		const bea: Actor = { kind: "user", userId: w.bea.user.id, via: "web" };
		// One at a time: no refusal is left without a handler while an earlier one is awaited.
		for (const call of [
			() => w.license.setKey(bea, KEY),
			() => w.license.removeKey(bea),
			() => w.license.installModule(bea, w.mod()),
			() => w.license.removeModule(bea),
		])
			await expect(call()).rejects.toMatchObject({ code: "forbidden" });
		expect(existsSync(w.file)).toBe(false);
		expect(await readLicenseKey(w.t.ctx)).toBeNull();
	});
});

describe("LicenseManager: replacing, at once, removing (C1, C14, C24)", {
	timeout: 60_000,
}, () => {
	it("a replacement whose start fails leaves the previous one active and its file in place", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		await w.license.installModule(w.admin, w.mod({ version: "1.0.0" }));
		const before = readFileSync(w.file);
		await refused(
			w.license.installModule(
				w.admin,
				w.mod({ version: "1.1.0", startThrows: true }),
			),
		);
		expect(w.t.extensions.status()).toMatchObject({
			state: "active",
			version: "1.0.0",
		});
		expect(readFileSync(w.file)).toEqual(before);
		expect((await w.license.status()).module).toMatchObject({
			version: "1.0.0",
			state: "active",
		});
	});

	it("a replacement that works swaps the file and the active version", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		await w.license.installModule(w.admin, w.mod({ version: "1.0.0" }));
		const next = w.mod({ version: "1.1.0" });
		expect((await w.license.installModule(w.admin, next)).module).toMatchObject(
			{
				version: "1.1.0",
				state: "active",
			},
		);
		expect(new Uint8Array(readFileSync(w.file))).toEqual(next);
	});

	it("two uploads at once run one after the other: the second one ends active", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		const order: string[] = [];
		const host = w.t.extensions;
		const activate = host.activate.bind(host);
		let inFlight = 0;
		host.activate = async (ext) => {
			inFlight++;
			order.push(`in:${ext.version}:${inFlight}`);
			try {
				return await activate(ext);
			} finally {
				inFlight--;
			}
		};
		const [a, b] = await Promise.all([
			w.license.installModule(w.admin, w.mod({ version: "1.0.0" })),
			w.license.installModule(w.admin, w.mod({ version: "2.0.0" })),
		]);
		expect(order).toEqual(["in:1.0.0:1", "in:2.0.0:1"]);
		expect(a.module?.version).toBe("1.0.0");
		expect(b.module?.version).toBe("2.0.0");
		expect(host.status()).toMatchObject({ state: "active", version: "2.0.0" });
		expect(readdirSync(join(w.t.config.dataDir, MODULE_DIR))).toEqual([
			MODULE_FILE,
		]);
	});

	it("a rename that fails goes back to the previous module and says the volume cannot be written", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		await w.license.installModule(w.admin, w.mod({ version: "1.0.0" }));
		const license = createLicenseManager({
			ctx: w.t.ctx,
			config: w.t.config,
			host: w.t.extensions,
			keys: keys.trusted,
			warn: () => {},
			rename: async () => {
				throw Object.assign(new Error("EROFS"), { code: "EROFS" });
			},
		});
		await license.boot();
		const err = await license
			.installModule(w.admin, w.mod({ version: "1.1.0" }))
			.catch((e) => e);
		expect(err).toMatchObject({ code: "conflict" });
		expect(String(err.text.es)).toContain("volumen de datos");
		expect(w.t.extensions.status()).toMatchObject({
			state: "active",
			version: "1.0.0",
		});
		expect(readdirSync(join(w.t.config.dataDir, MODULE_DIR))).toEqual([
			MODULE_FILE,
		]);
	});

	it("a rename that fails after a new version migrated: the old one cannot come back, so none runs, and the status and the answer say so (ronda 1)", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		await w.license.installModule(
			w.admin,
			w.mod({ version: "1.0.0", table: true }),
		);
		const before = readFileSync(w.file);
		const lines: string[] = [];
		const license = createLicenseManager({
			ctx: w.t.ctx,
			config: w.t.config,
			host: w.t.extensions,
			keys: keys.trusted,
			warn: (m) => lines.push(m),
			rename: async () => {
				throw Object.assign(new Error("EROFS"), { code: "EROFS" });
			},
		});
		await license.boot();
		const err = await license
			.installModule(
				w.admin,
				w.mod({ version: "2.0.0", table: true, more: true }),
			)
			.catch((e) => e);
		expect(err).toMatchObject({ code: "conflict" });
		const message = String(err.text.es);
		expect(message).toContain("volumen de datos");
		expect(message).not.toContain("No se cambió nada");
		expect(message).toContain("ningún módulo está activo");
		// The new one never runs without its file; the old file is kept.
		expect(w.t.extensions.status()).toEqual({ state: "none" });
		expect(readFileSync(w.file)).toEqual(before);
		expect(readdirSync(join(w.t.config.dataDir, MODULE_DIR))).toEqual([
			MODULE_FILE,
		]);
		const module = (await license.status("es")).module;
		expect(module).toMatchObject({
			version: "1.0.0",
			state: "inactive",
			problem: "load_failed",
		});
		expect(module?.detail).toContain("versión más nueva");
		expect((await license.status()).module?.detail).toContain("newer version");
		expect(lines.join("\n")).toContain("was not turned on again");
	});

	it("a rename that fails while Ocicat starts closing: the new one is unplugged all the same, and the answer says none runs", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		await w.license.installModule(w.admin, w.mod({ version: "1.0.0" }));
		const before = readFileSync(w.file);
		const lines: string[] = [];
		const license = createLicenseManager({
			ctx: w.t.ctx,
			config: w.t.config,
			host: w.t.extensions,
			keys: keys.trusted,
			warn: (m) => lines.push(m),
			// The shutdown begins after the new one is active, then the volume fails.
			rename: async () => {
				w.t.extensions.close();
				throw Object.assign(new Error("EROFS"), { code: "EROFS" });
			},
		});
		await license.boot();
		const err = await license
			.installModule(w.admin, w.mod({ version: "1.1.0" }))
			.catch((e) => e);
		expect(err).toMatchObject({ code: "conflict" });
		expect(String(err.text.es)).toContain("ningún módulo está activo");
		// The new one never runs without its file, closing or not.
		expect(w.t.extensions.status()).toEqual({ state: "none" });
		expect(readFileSync(w.file)).toEqual(before);
		expect((await license.status()).module).toMatchObject({
			version: "1.0.0",
			state: "inactive",
			problem: "load_failed",
		});
		expect(lines.join("\n")).toContain("was not turned on again");
	});

	it("a data volume that cannot be written: nothing activated, nothing changed", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		const dir = join(w.t.config.dataDir, MODULE_DIR);
		const { mkdirSync } = await import("node:fs");
		mkdirSync(dir, { mode: 0o700, recursive: true });
		chmodSync(dir, 0o500);
		try {
			const err = await w.license
				.installModule(w.admin, w.mod())
				.catch((e) => e);
			expect(err).toMatchObject({ code: "conflict" });
			expect(w.t.extensions.status().state).toBe("none");
		} finally {
			chmodSync(dir, 0o700);
		}
		expect(readdirSync(dir)).toEqual([]);
	});

	it("removing the module deactivates it, deletes the file and keeps its data", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		await w.license.installModule(w.admin, w.mod({ table: true }));
		await w.keep();
		const status = await w.license.removeModule(w.admin);
		expect(status.module).toBeNull();
		expect(status.license).not.toBeNull();
		expect(existsSync(w.file)).toBe(false);
		expect(w.t.extensions.status()).toEqual({ state: "none" });
		expect(await w.rows()).toBe(1);
		// A second time there is nothing to do.
		expect((await w.license.removeModule(w.admin)).module).toBeNull();
	});
});

describe("LicenseManager.boot (a restart)", { timeout: 60_000 }, () => {
	it("activates the saved module, and a temporary file left by a power cut is removed", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		await w.license.installModule(w.admin, w.mod());
		const orphan = join(
			w.t.config.dataDir,
			MODULE_DIR,
			".module-00000000-0000-4000-8000-000000000000.tmp",
		);
		writeFileSync(orphan, "a medias");
		const again = await w.restart();
		expect(again.host.status()).toMatchObject({
			state: "active",
			id: "sample",
		});
		expect((await again.license.status()).module).toMatchObject({
			state: "active",
		});
		expect(existsSync(orphan)).toBe(false);
	});

	it("a key saved in plain before is encrypted at boot, and still turns the module on", async () => {
		const w = await world();
		await w.license.installModule(w.admin, w.mod());
		await w.t.ctx.db
			.insert(instanceSettings)
			.values({ key: "license_key", value: KEY });
		const again = await w.restart();
		const [row] = await w.t.ctx.db
			.select({ value: instanceSettings.value })
			.from(instanceSettings)
			.where(eq(instanceSettings.key, "license_key"));
		expect(row?.value?.includes(KEY)).toBe(false);
		expect(await readLicenseKey(w.t.ctx)).toBe(KEY);
		expect(again.host.status()).toMatchObject({ state: "active" });
		expect((await again.license.status()).license?.last6).toBe(KEY.slice(-6));
		expect(again.lines.join("\n").includes(KEY.slice(-7))).toBe(false);
	});

	it("a plain key the database cannot rewrite at boot: said without it, and Ocicat starts with it", async () => {
		const w = await world();
		await w.license.installModule(w.admin, w.mod());
		await w.t.ctx.db
			.insert(instanceSettings)
			.values({ key: "license_key", value: KEY });
		const sealed = await w.t.ctx.secrets.encrypt(KEY);
		const undo = await refuseWritesTo(w.t.ctx, "instance_settings");
		let again: Awaited<ReturnType<typeof w.restart>>;
		try {
			again = await w.restart();
		} finally {
			await undo();
		}
		const said = again.lines.join("\n");
		expect(said).toContain("license key could not be encrypted");
		for (const secret of [KEY, KEY.slice(-7), sealed, sealed.slice(-12)])
			expect(said.includes(secret), "it names the key").toBe(false);
		expect(again.host.status()).toMatchObject({ state: "active" });
	});

	it("a key this secret.key cannot read is no key: the module stays inactive (no_license)", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		await w.license.installModule(w.admin, w.mod());
		await w.t.ctx.db
			.update(instanceSettings)
			.set({ value: "v1:b3Ryby1zZWNyZXQ:bm8tc2UtbGVl" })
			.where(eq(instanceSettings.key, "license_key"));
		const again = await w.restart();
		expect(again.host.status().state).toBe("none");
		const status = await again.license.status();
		expect(status.license).toBeNull();
		expect(status.module).toMatchObject({
			state: "inactive",
			problem: "no_license",
		});
		expect(w.t.ctx.warnings.join("\n")).toContain("secret.key");
	});

	it("after an update to another minor: inactive (other_version), its data kept, Ocicat starts", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		await w.license.installModule(w.admin, w.mod({ table: true }));
		await w.keep();
		const again = await w.restart({}, "0.1.0");
		expect(again.host.status().state).toBe("none");
		expect((await again.license.status()).module).toMatchObject({
			state: "inactive",
			problem: "other_version",
		});
		expect(await w.rows()).toBe(1);
		expect(again.lines.join("\n")).toContain("other_version");
	});

	it("OCICAT_EXTENSION_DISABLED: never loaded, shown disabled", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		await w.license.installModule(w.admin, w.mod());
		const again = await w.restart({ extensionDisabled: true });
		expect(again.host.status().state).toBe("none");
		expect((await again.license.status()).module).toMatchObject({
			id: "sample",
			state: "disabled",
			problem: null,
		});
		expect(again.lines.join("\n")).not.toContain("mark setup");
	});

	it("a cut-short file or another build's keys: Ocicat starts without it, inactive and said", async () => {
		const w = await world();
		await w.license.setKey(w.admin, KEY);
		await w.license.installModule(w.admin, w.mod());
		const bytes = readFileSync(w.file);
		writeFileSync(w.file, bytes.subarray(0, bytes.length / 2));
		const again = await w.restart();
		expect(again.host.status().state).toBe("none");
		expect((await again.license.status()).module).toEqual({
			id: null,
			version: null,
			ocicat: null,
			publishedAt: null,
			state: "inactive",
			problem: "malformed",
			detail: null,
		});
	});

	it.each([
		["setup", { setupThrows: true }],
		["start", { startThrows: true }],
	] as const)(
		"a module whose %s throws at boot: Ocicat starts, the module inactive with the reason",
		async (what, options) => {
			const w = await world();
			await w.license.setKey(w.admin, KEY);
			// A file whose activation fails cannot be saved through the API: write
			// it as a restore would.
			const bad = w.mod(options);
			const { mkdirSync } = await import("node:fs");
			mkdirSync(join(w.t.config.dataDir, MODULE_DIR), { recursive: true });
			writeFileSync(w.file, bad);
			const again = await w.restart();
			expect(again.host.status().state).toBe("failed");
			expect((await again.license.status()).module).toMatchObject({
				state: "inactive",
				problem: "load_failed",
				detail: `${what} failed on purpose`,
			});
			// Removing it clears the host's failure too (C7).
			await again.license.removeModule(w.admin);
			expect(again.host.status()).toEqual({ state: "none" });
			expect((await again.license.status()).module).toBeNull();
		},
	);

	it("a key that would activate the module while Ocicat is closing: refused before saving (503 upstream) (ronda 1)", async () => {
		const w = await world();
		await w.license.installModule(w.admin, w.mod());
		w.t.extensions.close();
		await expect(w.license.setKey(w.admin, KEY)).rejects.toBeInstanceOf(
			HostClosingError,
		);
		expect(await readLicenseKey(w.t.ctx)).toBeNull();
		// Removing a key still works while closing.
		expect((await w.license.removeKey(w.admin)).license).toBeNull();
		// No upload is taken either, not even one kept inactive; nothing written.
		const before = readFileSync(w.file);
		await expect(
			w.license.installModule(w.admin, w.mod({ version: "1.0.1" })),
		).rejects.toBeInstanceOf(HostClosingError);
		expect(readFileSync(w.file)).toEqual(before);
	});

	it("a failure after the key was saved does not hide it: the answer is the status, which says why (ronda 1)", async () => {
		const w = await world();
		await w.license.installModule(w.admin, w.mod());
		w.t.extensions.activate = async () => {
			throw new Error("unexpected failure on activation");
		};
		const status = await w.license.setKey(w.admin, KEY);
		expect(await readLicenseKey(w.t.ctx)).toBe(KEY);
		expect(status.license?.last6).toBe(KEY.slice(-6));
		expect(status.module).toMatchObject({
			state: "inactive",
			problem: "load_failed",
			detail: "unexpected failure on activation",
		});
	});

	it("trusted keys that are not valid (a build's mistake) never throw: no_trusted_keys", async () => {
		const w = await world();
		const broken = {
			license: [{ kid: "AAAAAAAAAAAAAAAA", publicKey: keys.license.publicKey }],
			module: [{ kid: "AAAAAAAAAAAAAAAA", publicKey: keys.module.publicKey }],
		};
		const lines: string[] = [];
		const license = createLicenseManager({
			ctx: w.t.ctx,
			config: w.t.config,
			host: w.t.extensions,
			keys: broken,
			warn: (m) => lines.push(m),
		});
		expect((await refused(license.setKey(w.admin, KEY))).problem).toBe(
			"no_trusted_keys",
		);
		expect(
			(await refused(license.installModule(w.admin, w.mod()))).problem,
		).toBe("no_trusted_keys");
		expect(lines.join("\n")).toContain("are not valid");
	});

	it("with this build's own key lists, a test key and a test module are refused", async () => {
		// no_trusted_keys while the lists are empty; unknown_key once a release lists its keys.
		const expected = (list: readonly unknown[]) =>
			list.length ? "unknown_key" : "no_trusted_keys";
		const w = await bootWork();
		expect((await refused(w.t.license.setKey(w.admin, KEY))).problem).toBe(
			expected(TRUSTED_KEYS.license),
		);
		expect(
			(
				await refused(
					w.t.license.installModule(w.admin, testModuleFile(keys.module)),
				)
			).problem,
		).toBe(expected(TRUSTED_KEYS.module));
	});
});
