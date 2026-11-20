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
import {
	installationId,
	purgeOrphanFiles,
	setup,
} from "@cactusdeck/pulso-core";
import { describe, expect, it } from "vitest";
import type { Config } from "./config";
import { buildCtx } from "./ctx";
import { DATABASE_MARK, settleDatabaseMark } from "./databaseMark";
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
	writeFileSync(file, "adjunto");
	const then = (Date.now() - 2 * DAY) / 1000;
	utimesSync(file, then, then);
	return file;
}

/** Removes the SQLite database (with its WAL), as if it never existed. */
function dropDatabase(config: Config): void {
	for (const suffix of ["", "-wal", "-shm"])
		rmSync(join(config.dataDir, `pulso.db${suffix}`), { force: true });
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

	it("SQLite over a data directory of a PostgreSQL installation refuses before creating pulso.db, and the files stay", async () => {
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
		expect(message).toContain("PULSO_DATABASE_URL");
		expect(message).toContain("PULSO_ADOPT_DATABASE=1");
		expect(message).toMatch(/otra carpeta de datos/);
		expect(existsSync(join(config.dataDir, "pulso.db"))).toBe(false);
		expect(existsSync(file)).toBe(true);
	});

	it("another SQLite database put in place of this one refuses at boot, and the sweep never runs", async () => {
		const { config, file } = await sqliteInstallation();
		// Someone else's pulso.db: a database with an installation id of its own.
		const other = testConfig();
		await sqliteInstallation(other);
		for (const suffix of ["", "-wal", "-shm"]) {
			const from = join(other.dataDir, `pulso.db${suffix}`);
			const to = join(config.dataDir, `pulso.db${suffix}`);
			rmSync(to, { force: true });
			if (existsSync(from)) writeFileSync(to, readFileSync(from));
		}
		const { opened, refusal } = await boot(config);
		await opened.close();
		expect(refusal).toContain(config.dataDir);
		expect(refusal).toMatch(/otra base de datos/);
		expect(refusal).toContain("PULSO_ADOPT_DATABASE=1");
		expect(existsSync(file)).toBe(true);
	});

	it("a new, empty database over a data directory that has files refuses at boot", async () => {
		const { config, file } = await sqliteInstallation();
		const before = markOf(config);
		dropDatabase(config);
		const { opened, refusal } = await boot(config);
		await opened.close();
		expect(refusal).toMatch(/vacía/);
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

	it("PULSO_ADOPT_DATABASE=1 hands the data directory to the database it opens, saying so", async () => {
		const { config } = await sqliteInstallation();
		dropDatabase(config);
		const adopting = { ...config, adoptDatabase: true };
		const log: string[] = [];
		const { opened, ctx, refusal } = await boot(adopting, log);
		try {
			expect(refusal).toBeNull();
			expect(log).toHaveLength(1);
			expect(log[0]).toContain("PULSO_ADOPT_DATABASE");
			expect(markOf(config).installationId).toBe(await installationId(ctx));
		} finally {
			await opened.close();
		}
		// Without the variable, the next boot is an ordinary one.
		const again = await boot(config);
		expect(again.refusal).toBeNull();
		await again.opened.close();
	});

	it("PULSO_ADOPT_DATABASE=1 also lets SQLite take a data directory marked PostgreSQL", async () => {
		const config = { ...testConfig(), adoptDatabase: true };
		mkdirSync(config.dataDir, { recursive: true });
		writeFileSync(
			join(config.dataDir, DATABASE_MARK),
			JSON.stringify({ dialect: "postgres", installationId: "x" }),
		);
		const { opened, refusal } = await boot(config);
		await opened.close();
		expect(refusal).toBeNull();
		expect(markOf(config).dialect).toBe("sqlite");
	});

	it("an unreadable mark refuses, naming the file and the way out", async () => {
		const config = testConfig();
		mkdirSync(config.dataDir, { recursive: true });
		writeFileSync(join(config.dataDir, DATABASE_MARK), "{roto");
		const message = await refusalOf(openDatabase(config));
		expect(message).toContain(join(config.dataDir, DATABASE_MARK));
		expect(message).toContain("PULSO_ADOPT_DATABASE=1");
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
				url: `postgres://pulso:${PASSWORD}@127.0.0.1:9/tablero`,
				pool: 2,
			},
		});

	it("PostgreSQL over a SQLite installation from before the mark refuses before connecting, and the files stay", async () => {
		const { config, file } = await sqliteInstallation();
		rmSync(join(config.dataDir, DATABASE_MARK));
		const started = Date.now();
		const message = await refusalOf(openDatabase(pg(config.dataDir)));
		expect(Date.now() - started).toBeLessThan(1000);
		expect(message).toContain("pulso.db");
		expect(message).toContain("127.0.0.1:9/tablero");
		expect(message).toContain("PULSO_ADOPT_DATABASE=1");
		expect(message).not.toContain(PASSWORD);
		expect(existsSync(file)).toBe(true);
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
	"the data directory mark on a real PostgreSQL (needs PULSO_TEST_PG_URL)",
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
			expect(b.refusal).toMatch(/vacía/);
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
	},
);
