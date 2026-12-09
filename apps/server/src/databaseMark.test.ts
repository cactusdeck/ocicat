import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { installationId, purgeOrphanFiles, setup } from "@ocicat/core";
import { describe, expect, it } from "vitest";
import { createBackup, restoreBackup } from "./backup";
import type { Config } from "./config";
import { buildCtx } from "./ctx";
import { ADOPT_NONCE, DATABASE_MARK, settleDatabaseMark } from "./databaseMark";
import { BootError, databaseWhere, openDatabase } from "./db";
import { PG_TEST_URL, tempPgDatabase, testConfig } from "./testing";
import { SETUP_BODY } from "./testing/client";

// The data directory holds the files of ONE database (attachments, logos,
// backgrounds): opened with another one, the orphan sweep would delete them
// all. `database.json` records which database it belongs to.

const DAY = 24 * 3600_000;
const FILE_KEY = "ab000000-0000-4000-8000-000000000001";

/** Opens the database of `config` and settles the mark, like the server's boot. */
async function boot(config: Config, log: string[] = []) {
	const opened = await openDatabase(config);
	const ctx = buildCtx(config, opened);
	const refusal = await settleDatabaseMark(ctx, config, {
		where: databaseWhere(config.database),
		log: (l) => log.push(l),
	});
	return { opened, ctx, refusal };
}

/** A stored file written two days ago (old enough for the orphan sweep). */
function oldFile(config: Config, key = FILE_KEY): string {
	const dir = join(config.dataDir, "files", key.slice(0, 2));
	mkdirSync(dir, { recursive: true });
	const file = join(dir, key);
	writeFileSync(file, "attachment");
	const then = (Date.now() - 2 * DAY) / 1000;
	utimesSync(file, then, then);
	return file;
}

/** Removes the SQLite database (with its WAL), as if it never existed. */
function dropDatabase(config: Config): void {
	for (const suffix of ["", "-wal", "-shm"])
		rmSync(join(config.dataDir, `ocicat.db${suffix}`), { force: true });
}

/** Runs the initial setup on the database of `config` (somebody is in it). */
async function setupIn(config: Config): Promise<void> {
	const opened = await openDatabase({ ...config, adoptDatabase: null });
	try {
		await setup(buildCtx(config, opened), SETUP_BODY);
	} finally {
		await opened.close();
	}
}

const markOf = (config: Config) =>
	JSON.parse(readFileSync(join(config.dataDir, DATABASE_MARK), "utf8"));

/** A SQLite installation that is in use: set up, with one stored file and its mark. */
async function sqliteInstallation(config = testConfig()) {
	const { opened, ctx, refusal } = await boot(config);
	expect(refusal).toBeNull();
	await setup(ctx, SETUP_BODY);
	await opened.close();
	const file = oldFile(config);
	return { config, file };
}

/** The one-shot code a refusal asks OCICAT_ADOPT_DATABASE to carry. */
function codeIn(message: string | null): string {
	const code = /OCICAT_ADOPT_DATABASE=([0-9a-f]{12})\b/.exec(
		message ?? "",
	)?.[1];
	if (!code) throw new Error(`no adoption code in: ${message}`);
	return code;
}

/** PostgreSQL that is never reached (port 9): only the refusal before opening can answer. */
const unreachablePg = (dataDir: string, adoptDatabase: string | null) =>
	testConfig({
		dataDir,
		adoptDatabase,
		database: {
			dialect: "postgres",
			url: "postgres://ocicat:secret@127.0.0.1:9/board",
			pool: 2,
		},
	});

/**
 * After an adoption with `code`, the same value left in the environment must
 * not let any later refusal through: an empty database over the files, or the
 * other dialect.
 */
async function leftoverAdoptsNothing(config: Config, code: string) {
	oldFile(config, "ab000000-0000-4000-8000-0000000000ff");
	const switched = await refusalOf(
		openDatabase(unreachablePg(config.dataDir, code)),
	);
	expect(switched).toMatch(/belongs to an Ocicat installation with SQLite/);
	expect(switched).toContain(`OCICAT_ADOPT_DATABASE=${code} is not`);
	const before = markOf(config);
	dropDatabase(config);
	const empty = await boot({ ...config, adoptDatabase: code });
	await empty.opened.close();
	expect(empty.refusal).toMatch(/or empty/);
	expect(empty.refusal).toContain(`OCICAT_ADOPT_DATABASE=${code} is not`);
	expect(markOf(config)).toEqual(before);
}

async function refusalOf(promise: Promise<unknown>): Promise<string> {
	const err = await promise.then(
		() => new Error("it opened"),
		(e: unknown) => e as Error,
	);
	expect(err).toBeInstanceOf(BootError);
	return err.message;
}

describe("the data directory mark (database.json)", () => {
	it("an existing SQLite installation without a mark gets one at boot, silently (upgrade)", async () => {
		const config = testConfig();
		const first = await openDatabase(config);
		await setup(buildCtx(config, first), SETUP_BODY);
		await first.close();
		oldFile(config);
		expect(existsSync(join(config.dataDir, DATABASE_MARK))).toBe(false);

		const log: string[] = [];
		const { opened, ctx, refusal } = await boot(config, log);
		try {
			expect(refusal).toBeNull();
			expect(log).toEqual([]);
			const mark = markOf(config);
			expect(mark).toEqual({
				dialect: "sqlite",
				installationId: await installationId(ctx),
			});
			expect(mark.installationId).toMatch(/^[0-9a-f-]{36}$/);
			expect(statSync(join(config.dataDir, DATABASE_MARK)).mode & 0o777).toBe(
				0o600,
			);
			// Nothing in it names where the database is, let alone a password.
			expect(Object.keys(mark).sort()).toEqual(["dialect", "installationId"]);
		} finally {
			await opened.close();
		}
		// The next boot finds its own database: nothing to say.
		const again = await boot(config, log);
		expect(again.refusal).toBeNull();
		expect(log).toEqual([]);
		await again.opened.close();
	});

	it("SQLite over a data directory of a PostgreSQL installation refuses before creating ocicat.db, and the files stay", async () => {
		const config = testConfig();
		mkdirSync(config.dataDir, { recursive: true });
		writeFileSync(
			join(config.dataDir, DATABASE_MARK),
			JSON.stringify({ dialect: "postgres", installationId: "x" }),
		);
		const file = oldFile(config);
		const message = await refusalOf(openDatabase(config));
		expect(message).toContain(config.dataDir);
		expect(message).toContain("PostgreSQL");
		expect(message).toContain("OCICAT_DATABASE_URL");
		// The way out is a one-shot code, not an id that ends up in the mark.
		expect(codeIn(message)).not.toBe("x");
		expect(message).toMatch(/another data folder/);
		expect(existsSync(join(config.dataDir, "ocicat.db"))).toBe(false);
		expect(existsSync(file)).toBe(true);
	});

	it("another SQLite database put in place of this one refuses at boot, and the sweep never runs", async () => {
		const { config, file } = await sqliteInstallation();
		// Someone else's ocicat.db: a database with an installation id of its own.
		const other = testConfig();
		await sqliteInstallation(other);
		for (const suffix of ["", "-wal", "-shm"]) {
			const from = join(other.dataDir, `ocicat.db${suffix}`);
			const to = join(config.dataDir, `ocicat.db${suffix}`);
			rmSync(to, { force: true });
			if (existsSync(from)) writeFileSync(to, readFileSync(from));
		}
		const { opened, refusal } = await boot(config);
		await opened.close();
		expect(refusal).toContain(config.dataDir);
		expect(refusal).toMatch(/another database/);
		expect(refusal).not.toContain(markOf(config).installationId);
		codeIn(refusal);
		expect(existsSync(file)).toBe(true);
	});

	it("a new, empty database over a data directory that has files refuses at boot", async () => {
		const { config, file } = await sqliteInstallation();
		const before = markOf(config);
		dropDatabase(config);
		const { opened, refusal } = await boot(config);
		await opened.close();
		expect(refusal).toMatch(/or empty/);
		expect(refusal).toContain(config.dataDir);
		expect(markOf(config)).toEqual(before);
		expect(existsSync(file)).toBe(true);
	});

	it("a new, empty database over a data directory without files takes it, silently", async () => {
		const config = testConfig();
		const first = await boot(config);
		await first.opened.close();
		const before = markOf(config);
		dropDatabase(config);
		const log: string[] = [];
		const { opened, ctx, refusal } = await boot(config, log);
		try {
			expect(refusal).toBeNull();
			expect(log).toEqual([]);
			expect(markOf(config).installationId).toBe(await installationId(ctx));
			expect(markOf(config).installationId).not.toBe(before.installationId);
		} finally {
			await opened.close();
		}
	});

	it("OCICAT_ADOPT_DATABASE with the code the refusal gives hands the directory to the database it opens, saying so", async () => {
		const { config } = await sqliteInstallation();
		const old = markOf(config).installationId;
		dropDatabase(config);
		const refused = await boot(config);
		await refused.opened.close();
		const code = codeIn(refused.refusal);
		const log: string[] = [];
		const { opened, ctx, refusal } = await boot(
			{ ...config, adoptDatabase: code },
			log,
		);
		try {
			expect(refusal).toBeNull();
			expect(log).toHaveLength(1);
			expect(log[0]).toContain("OCICAT_ADOPT_DATABASE");
			const now = await installationId(ctx);
			expect(markOf(config)).toEqual({
				dialect: "sqlite",
				installationId: now,
			});
			expect(now).not.toBe(old);
			// The code is not an id: it never ends up in the mark.
			expect(now).not.toBe(code);
		} finally {
			await opened.close();
		}
		await leftoverAdoptsNothing(config, code);
	});

	it("OCICAT_ADOPT_DATABASE with any other value (1 and the ids included) refuses and gives the code", async () => {
		const { config, file } = await sqliteInstallation();
		const old = markOf(config).installationId;
		dropDatabase(config);
		const refused = await boot(config);
		await refused.opened.close();
		const code = codeIn(refused.refusal);
		const own = await (async () => {
			const o = await openDatabase(config);
			try {
				return (await installationId(buildCtx(config, o))) as string;
			} finally {
				await o.close();
			}
		})();
		for (const value of ["1", "true", old, own, crypto.randomUUID()]) {
			const { opened, refusal } = await boot({
				...config,
				adoptDatabase: value,
			});
			await opened.close();
			expect(refusal).toContain(`OCICAT_ADOPT_DATABASE=${value} is not`);
			expect(codeIn((refusal ?? "").replace(`=${value} is not`, ""))).toBe(
				code,
			);
			expect(markOf(config).installationId).toBe(old);
			expect(existsSync(file)).toBe(true);
		}
	});

	it("a OCICAT_ADOPT_DATABASE left set does nothing once the mark matches, and says so", async () => {
		const { config } = await sqliteInstallation();
		dropDatabase(config);
		const refused = await boot(config);
		await refused.opened.close();
		const code = codeIn(refused.refusal);
		const first = await boot({ ...config, adoptDatabase: code });
		expect(first.refusal).toBeNull();
		const adopted = markOf(config).installationId;
		await first.opened.close();
		const log: string[] = [];
		const again = await boot({ ...config, adoptDatabase: code }, log);
		expect(again.refusal).toBeNull();
		await again.opened.close();
		expect(markOf(config).installationId).toBe(adopted);
		expect(log.join(" ")).toMatch(/does nothing any more/);
	});

	it("adopting a directory marked PostgreSQL: the code from the refusal before opening; left set, it adopts nothing more", async () => {
		const config = testConfig();
		mkdirSync(config.dataDir, { recursive: true });
		writeFileSync(
			join(config.dataDir, DATABASE_MARK),
			JSON.stringify({ dialect: "postgres", installationId: "x" }),
		);
		const first = await refusalOf(openDatabase(config));
		const code = codeIn(first);
		const wrong = await refusalOf(
			openDatabase({ ...config, adoptDatabase: "x" }),
		);
		expect(codeIn(wrong.replace("=x is not", ""))).toBe(code);
		const { opened, refusal } = await boot({ ...config, adoptDatabase: code });
		await opened.close();
		expect(refusal).toBeNull();
		expect(markOf(config).dialect).toBe("sqlite");
		await setupIn(config);
		await leftoverAdoptsNothing(config, code);
	});

	it("an unreadable mark refuses, naming the file and a code; adopted, the code left set adopts nothing more", async () => {
		const config = testConfig();
		mkdirSync(config.dataDir, { recursive: true });
		writeFileSync(join(config.dataDir, DATABASE_MARK), "{broken");
		const { opened, ctx, refusal } = await boot(config);
		const id = await installationId(ctx);
		await opened.close();
		expect(refusal).toContain(join(config.dataDir, DATABASE_MARK));
		const code = codeIn(refusal);
		expect(code).not.toBe(id);
		const again = await boot({ ...config, adoptDatabase: code });
		await again.opened.close();
		expect(again.refusal).toBeNull();
		expect(markOf(config).installationId).toBe(id);
		await setupIn(config);
		await leftoverAdoptsNothing(config, code);
	});

	it("another database put in place: adopted with its code, the code left set adopts nothing more", async () => {
		const { config } = await sqliteInstallation();
		const other = testConfig();
		await sqliteInstallation(other);
		for (const suffix of ["", "-wal", "-shm"]) {
			const from = join(other.dataDir, `ocicat.db${suffix}`);
			const to = join(config.dataDir, `ocicat.db${suffix}`);
			rmSync(to, { force: true });
			if (existsSync(from)) writeFileSync(to, readFileSync(from));
		}
		const refused = await boot(config);
		await refused.opened.close();
		const code = codeIn(refused.refusal);
		const adopted = await boot({ ...config, adoptDatabase: code });
		await adopted.opened.close();
		expect(adopted.refusal).toBeNull();
		await leftoverAdoptsNothing(config, code);
	});

	it("without a mark, an empty database over stored files refuses (a new install on the same files)", async () => {
		// A new data directory (no mark) whose store already holds files: the
		// same S3 bucket and prefix as another installation, or files restored
		// with --files-only before the database.
		const config = testConfig();
		const file = oldFile(config);
		const { opened, ctx, refusal } = await boot(config);
		const id = await installationId(ctx);
		await opened.close();
		expect(refusal).toMatch(/or empty/);
		expect(refusal).toContain(join(config.dataDir, "files"));
		expect(refusal).toContain("OCICAT_S3_PREFIX");
		// pg_restore and dropdb are for PostgreSQL refusals only.
		expect(refusal).not.toMatch(/pg_restore|dropdb/);
		expect(existsSync(join(config.dataDir, DATABASE_MARK))).toBe(false);
		expect(existsSync(file)).toBe(true);
		// The explicit way forward.
		const code = codeIn(refusal);
		expect(code).not.toBe(id);
		const adopting = await boot({ ...config, adoptDatabase: code });
		await adopting.opened.close();
		expect(adopting.refusal).toBeNull();
		expect(markOf(config).installationId).toBe(id);
		// Someone sets it up; the variable stays in the environment. Later, a
		// switch of dialect or an empty database is refused all the same.
		await setupIn(config);
		await leftoverAdoptsNothing(config, code);
	});

	it("without a mark, an empty database and no stored files starts as always, silently", async () => {
		const config = testConfig();
		const log: string[] = [];
		const { opened, ctx, refusal } = await boot(config, log);
		try {
			expect(refusal).toBeNull();
			expect(log).toEqual([]);
			expect(markOf(config).installationId).toBe(await installationId(ctx));
		} finally {
			await opened.close();
		}
	});

	it("the code mixes in a nonce kept in the data folder (0600) until adopting: stable between refusals, gone after", async () => {
		const config = testConfig();
		oldFile(config);
		const first = await boot(config);
		await first.opened.close();
		const nonce = join(config.dataDir, ADOPT_NONCE);
		expect(statSync(nonce).mode & 0o777).toBe(0o600);
		const again = await boot(config);
		await again.opened.close();
		expect(codeIn(again.refusal)).toBe(codeIn(first.refusal));
		const adopted = await boot({
			...config,
			adoptDatabase: codeIn(first.refusal),
		});
		await adopted.opened.close();
		expect(adopted.refusal).toBeNull();
		expect(existsSync(nonce)).toBe(false);
	});

	it("deleting database.json with the code left set: the same situation asks for a new code and refuses the old one", async () => {
		const config = testConfig();
		const file = oldFile(config);
		const refused = await boot(config);
		await refused.opened.close();
		const code = codeIn(refused.refusal);
		const adopted = await boot({ ...config, adoptDatabase: code });
		await adopted.opened.close();
		expect(adopted.refusal).toBeNull();
		// Same database (still empty), same files, the mark gone again.
		rmSync(join(config.dataDir, DATABASE_MARK));
		const later = await boot({ ...config, adoptDatabase: code });
		await later.opened.close();
		expect(later.refusal).toMatch(/or empty/);
		expect(later.refusal).toContain(`OCICAT_ADOPT_DATABASE=${code} is not`);
		expect(
			codeIn((later.refusal ?? "").replace(`=${code} is not`, "")),
		).not.toBe(code);
		expect(existsSync(join(config.dataDir, DATABASE_MARK))).toBe(false);
		expect(existsSync(file)).toBe(true);
	});

	it("ocicat restore with the code left set: putting the adopted database back is refused again", async () => {
		const { config, file } = await sqliteInstallation();
		const cli = {
			dataDir: config.dataDir,
			s3: null,
			database: config.database,
		};
		const backup = await createBackup(cli, { now: Date.UTC(2026, 10, 20) });
		// B's ocicat.db in place of A's: refused, adopted with its code, which stays set.
		const other = testConfig();
		await sqliteInstallation(other);
		const putB = () => {
			for (const suffix of ["", "-wal", "-shm"]) {
				const from = join(other.dataDir, `ocicat.db${suffix}`);
				const to = join(config.dataDir, `ocicat.db${suffix}`);
				rmSync(to, { force: true });
				if (existsSync(from)) writeFileSync(to, readFileSync(from));
			}
		};
		putB();
		const refused = await boot(config);
		await refused.opened.close();
		const code = codeIn(refused.refusal);
		const adopted = await boot({ ...config, adoptDatabase: code });
		await adopted.opened.close();
		expect(adopted.refusal).toBeNull();
		// Back to A with ocicat restore: its first boot marks the folder for A again.
		await restoreBackup(cli, backup.dir, { now: Date.UTC(2026, 10, 20, 1) });
		const restored = await boot({ ...config, adoptDatabase: code });
		await restored.opened.close();
		expect(restored.refusal).toBeNull();
		// B's database comes back by mistake: the old code adopts nothing.
		putB();
		const mistake = await boot({ ...config, adoptDatabase: code });
		await mistake.opened.close();
		expect(mistake.refusal).toMatch(/another database/);
		expect(mistake.refusal).toContain(`OCICAT_ADOPT_DATABASE=${code} is not`);
		expect(existsSync(file)).toBe(true);
	});

	it("a nonce that cannot be written refuses without any code (never a guessable one)", async () => {
		const config = testConfig();
		oldFile(config);
		mkdirSync(join(config.dataDir, ADOPT_NONCE), { recursive: true });
		const { opened, refusal } = await boot(config);
		await opened.close();
		expect(refusal).toContain(join(config.dataDir, ADOPT_NONCE));
		expect(refusal).not.toMatch(/OCICAT_ADOPT_DATABASE=[0-9a-f]{12}/);
	});

	it("the code for a mark of the other dialect is bound to the database it names: it does not adopt another one", async () => {
		const { config } = await sqliteInstallation();
		const pgAt = (db: string, adoptDatabase: string | null) =>
			testConfig({
				dataDir: config.dataDir,
				adoptDatabase,
				database: {
					dialect: "postgres",
					url: `postgres://ocicat:secret@127.0.0.1:9/${db}`,
					pool: 2,
				},
			});
		const c1 = codeIn(await refusalOf(openDatabase(pgAt("one", null))));
		const other = await refusalOf(openDatabase(pgAt("two", c1)));
		expect(other).toMatch(/belongs to an Ocicat installation with SQLite/);
		expect(other).toContain(`OCICAT_ADOPT_DATABASE=${c1} is not`);
		expect(other).not.toContain("secret");
	});

	it("with S3, the refusal names the bucket and prefix, never the keys", async () => {
		const config = testConfig({
			s3: {
				endpoint: "https://s3.example.com",
				bucket: "ocicat-files",
				region: "auto",
				accessKeyId: "AKIA-KEY",
				secretAccessKey: "s3-secret",
				prefix: "ocicat/",
				pathStyle: true,
			},
		});
		const opened = await openDatabase(config);
		const ctx = {
			...buildCtx(testConfig({ dataDir: config.dataDir }), opened),
			files: {
				list: async function* () {
					yield { key: FILE_KEY, modifiedAt: 0 };
				},
			},
		} as unknown as Parameters<typeof settleDatabaseMark>[0];
		const refusal = await settleDatabaseMark(ctx, config, {
			where: databaseWhere(config.database),
			log: () => {},
		});
		await opened.close();
		expect(refusal).toContain("ocicat-files");
		expect(refusal).toContain("ocicat/");
		expect(refusal).not.toContain("AKIA-KEY");
		expect(refusal).not.toContain("s3-secret");
	});
});

describe("the data directory mark with PostgreSQL (no server needed)", () => {
	const PASSWORD = "s3cr3t-Cl4ve";
	const pg = (dataDir: string): Config =>
		testConfig({
			dataDir,
			database: {
				dialect: "postgres",
				// Port 9: nothing is ever reached; the refusal comes first.
				url: `postgres://ocicat:${PASSWORD}@127.0.0.1:9/board`,
				pool: 2,
			},
		});

	it("PostgreSQL over a marked SQLite installation refuses before connecting, without the password", async () => {
		const { config, file } = await sqliteInstallation();
		const message = await refusalOf(openDatabase(pg(config.dataDir)));
		expect(message).toContain("SQLite");
		expect(message).toContain("COMPOSE_FILE");
		expect(message).not.toContain(PASSWORD);
		expect(existsSync(file)).toBe(true);
	});

	it("the orphan sweep of an empty PostgreSQL-like database leaves another installation's files alone", async () => {
		// Defense in depth: even without the mark, an empty database never sweeps.
		const config = testConfig();
		const opened = await openDatabase(config);
		const file = oldFile(config);
		try {
			expect(await purgeOrphanFiles(buildCtx(config, opened))).toBe(0);
			expect(existsSync(file)).toBe(true);
		} finally {
			await opened.close();
		}
	});
});

describe.skipIf(!PG_TEST_URL)(
	"the data directory mark on a real PostgreSQL (needs OCICAT_TEST_PG_URL)",
	() => {
		const pgAt = (dataDir: string, url: string): Config =>
			testConfig({ dataDir, database: { dialect: "postgres", url, pool: 2 } });

		it("a PostgreSQL installation marks its data directory; another, empty PostgreSQL database is refused", async () => {
			const first = pgAt(testConfig().dataDir, await tempPgDatabase());
			const a = await boot(first);
			try {
				expect(a.refusal).toBeNull();
				expect(markOf(first)).toEqual({
					dialect: "postgres",
					installationId: await installationId(a.ctx),
				});
				await setup(a.ctx, SETUP_BODY);
			} finally {
				await a.opened.close();
			}
			const file = oldFile(first);
			const second = pgAt(first.dataDir, await tempPgDatabase());
			const b = await boot(second);
			await b.opened.close();
			expect(b.refusal).toMatch(/or empty/);
			// A PostgreSQL refusal says how to restore a dump into it.
			expect(b.refusal).toMatch(/dropdb/);
			expect(b.refusal).not.toContain(
				new URL(
					second.database.dialect === "postgres" ? second.database.url : "",
				).password,
			);
			expect(existsSync(file)).toBe(true);
			// The right database again: it starts.
			const back = await boot(first);
			expect(back.refusal).toBeNull();
			await back.opened.close();
		});

		it("PostgreSQL over a SQLite installation from before the mark refuses, and the files stay", async () => {
			const { config, file } = await sqliteInstallation();
			rmSync(join(config.dataDir, DATABASE_MARK));
			const url = await tempPgDatabase();
			const pg = pgAt(config.dataDir, url);
			const { opened, ctx, refusal } = await boot(pg);
			const id = await installationId(ctx);
			await opened.close();
			expect(refusal).toContain("ocicat.db");
			expect(refusal).not.toContain(new URL(url).password);
			expect(existsSync(join(config.dataDir, DATABASE_MARK))).toBe(false);
			expect(existsSync(file)).toBe(true);
			const code = codeIn(refusal);
			expect(code).not.toBe(id);
			// Adopted on purpose, then the value stays in the environment.
			const adopted = await boot({ ...pg, adoptDatabase: code });
			await adopted.opened.close();
			expect(adopted.refusal).toBeNull();
			expect(markOf(config)).toEqual({
				dialect: "postgres",
				installationId: id,
			});
			// The .env loses OCICAT_DATABASE_URL: SQLite is refused before opening.
			const back = await refusalOf(
				openDatabase({ ...config, adoptDatabase: code }),
			);
			expect(back).toMatch(/belongs to an Ocicat installation with PostgreSQL/);
			expect(back).toContain(`OCICAT_ADOPT_DATABASE=${code} is not`);
			// Another, empty PostgreSQL database over the same files: refused too.
			const other = await boot({
				...pgAt(config.dataDir, await tempPgDatabase()),
				adoptDatabase: code,
			});
			await other.opened.close();
			expect(other.refusal).toMatch(/or empty/);
			expect(markOf(config).installationId).toBe(id);
			expect(existsSync(file)).toBe(true);
		});

		it("PostgreSQL adopts over a SQLite mark; with the code left set, ocicat restore of SQLite and PostgreSQL again is refused", async () => {
			const { config, file } = await sqliteInstallation();
			const cli = {
				dataDir: config.dataDir,
				s3: null,
				database: config.database,
			};
			const backup = await createBackup(cli, { now: Date.UTC(2026, 10, 20) });
			const p = pgAt(config.dataDir, await tempPgDatabase());
			const c1 = codeIn(await refusalOf(openDatabase(p)));
			const adopted = await boot({ ...p, adoptDatabase: c1 });
			expect(adopted.refusal).toBeNull();
			await setup(adopted.ctx, SETUP_BODY);
			await adopted.opened.close();
			expect(markOf(config).dialect).toBe("postgres");
			// Back to SQLite, with C1 still in the .env: refused before opening.
			const back = await refusalOf(
				openDatabase({ ...config, adoptDatabase: c1 }),
			);
			expect(back).toMatch(/belongs to an Ocicat installation with PostgreSQL/);
			// ocicat restore of A puts it back; its first boot marks the folder for A.
			await restoreBackup(cli, backup.dir, { now: Date.UTC(2026, 10, 20, 1) });
			const restored = await boot({ ...config, adoptDatabase: c1 });
			await restored.opened.close();
			expect(restored.refusal).toBeNull();
			expect(markOf(config).dialect).toBe("sqlite");
			// COMPOSE_FILE comes back: the same PostgreSQL, or any other, is refused.
			for (const url of [p, pgAt(config.dataDir, await tempPgDatabase())]) {
				const again = await refusalOf(
					openDatabase({ ...url, adoptDatabase: c1 }),
				);
				expect(again).toMatch(/belongs to an Ocicat installation with SQLite/);
				expect(again).toContain(`OCICAT_ADOPT_DATABASE=${c1} is not`);
			}
			expect(markOf(config).dialect).toBe("sqlite");
			expect(existsSync(file)).toBe(true);
		});
	},
);
