import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { resolveSession, runTx, schema, setup } from "@cactusdeck/pulso-core";
import { PulsoError } from "@cactusdeck/pulso-shared";
import { eq, inArray, type SQL, sql } from "drizzle-orm";
import postgres from "postgres";
import { describe, expect, it, onTestFinished } from "vitest";
import { buildCtx } from "./ctx";
import { BootError, openDatabase, type PgConnect } from "./db";
import { PG_TEST_URL, tempPgDatabase, testConfig } from "./testing";
import { SETUP_BODY } from "./testing/client";

const PASSWORD = "s3cr3t-Cl4ve";
const URL_ = `postgres://pulso:${PASSWORD}@db.internal:6543/tablero`;

/** A Config on PostgreSQL at `url` (the fake one unless given). */
function pgConfig(url = URL_, pool = 10) {
	return testConfig({ database: { dialect: "postgres", url, pool } });
}

type Script = {
	/** What each lock-connection attempt fails with, in order; then it connects. */
	connectErrors?: unknown[];
	locked?: boolean;
	version?: string;
	/** The first statement on the pool fails with this. */
	poolError?: Error;
};

/**
 * A stand-in for postgres-js: the lock client (`max: 1`) answers the lock and
 * the version; the pool fails its first statement (the fake goes no further).
 */
function fakePostgres(script: Script) {
	const errors = [...(script.connectErrors ?? [])];
	const made: {
		url: string;
		options: Record<string, unknown>;
		statements: string[];
		ended: number;
	}[] = [];
	const connect = ((url: string, options: Record<string, unknown>) => {
		const client = { url, options, statements: [] as string[], ended: 0 };
		made.push(client);
		const isLock = options.max === 1;
		const failure = isLock ? errors.shift() : undefined;
		return {
			options: { parsers: {}, serializers: {} },
			unsafe: async (text: string) => {
				client.statements.push(text);
				if (failure !== undefined) throw failure;
				if (!isLock) throw script.poolError ?? new Error("no pool in the fake");
				if (/pg_try_advisory_lock/i.test(text))
					return [{ locked: script.locked ?? true }];
				if (/server_version_num/i.test(text))
					return [{ server_version_num: script.version ?? "160004" }];
				throw new Error(`unexpected: ${text}`);
			},
			end: async () => {
				client.ended++;
			},
		};
	}) as unknown as PgConnect;
	const sleeps: number[] = [];
	const sleep = async (ms: number) => {
		sleeps.push(ms);
	};
	return { connect, made, sleeps, sleep };
}

const refused = () =>
	Object.assign(new Error(""), { code: "ECONNREFUSED" }) as Error;

async function failure(promise: Promise<unknown>): Promise<Error> {
	const err = await promise.then(
		() => new Error("it opened"),
		(e: unknown) => e as Error,
	);
	expect(err).toBeInstanceOf(BootError);
	expect(err.message).not.toContain(PASSWORD);
	expect(err.message).not.toContain(URL_);
	expect(err.message).not.toContain("\n");
	return err;
}

describe("openDatabase on PostgreSQL (fake client)", () => {
	it("takes the advisory lock on its own long-lived connection, then checks the version, then opens the pool", async () => {
		const fake = fakePostgres({ poolError: new Error("stop here") });
		const log: string[] = [];
		await failure(
			openDatabase(pgConfig(URL_, 7), {
				connect: fake.connect,
				sleep: fake.sleep,
				log: (l) => log.push(l),
			}),
		);
		const [lock, pool] = fake.made;
		expect(fake.made).toHaveLength(2);
		expect(lock?.url).toBe(URL_);
		expect(lock?.options).toMatchObject({
			max: 1,
			max_lifetime: null,
			idle_timeout: 0,
			connect_timeout: 3,
		});
		expect(lock?.statements[0]).toMatch(/pg_try_advisory_lock\(\d+\)/);
		expect(lock?.statements[1]).toMatch(/server_version_num/i);
		expect(pool?.options).toMatchObject({ max: 7 });
		expect(pool?.options.max_lifetime).toBeUndefined();
		// bigint (int8, oid 20) arrives as a number, never as a string
		const types = pool?.options.types as {
			bigint: { from: number[]; parse(v: string): unknown };
			bool: {
				from: number[];
				serialize(v: unknown): string;
				parse(v: string): unknown;
			};
		};
		expect(types.bigint.from).toEqual([20]);
		expect(types.bigint.parse("1767225600000")).toBe(1767225600000);
		// The services write booleans as SQLite does (1/0): 1 must be stored as true.
		const bool = types.bool;
		expect(bool.from).toEqual([16]);
		expect([1, true, 0, false].map((v) => bool.serialize(v))).toEqual([
			"t",
			"t",
			"f",
			"f",
		]);
		expect([bool.parse("t"), bool.parse("f")]).toEqual([true, false]);
		// the NOTICE of CREATE TABLE IF NOT EXISTS stays out of the log
		expect(typeof pool?.options.onnotice).toBe("function");
		expect(typeof lock?.options.onnotice).toBe("function");
		// a failure closes both, the pool first
		expect(pool?.ended).toBe(1);
		expect(lock?.ended).toBe(1);
		expect(log).toEqual([]);
	});

	it("retries a server that does not answer: 3 attempts within 10 s, then a clear error", async () => {
		const fake = fakePostgres({
			connectErrors: [
				refused(),
				Object.assign(new Error("write CONNECT_TIMEOUT db.internal:6543"), {
					code: "CONNECT_TIMEOUT",
				}),
				refused(),
			],
		});
		const err = await failure(
			openDatabase(pgConfig(), { connect: fake.connect, sleep: fake.sleep }),
		);
		expect(fake.made).toHaveLength(3);
		for (const c of fake.made) expect(c.ended).toBe(1);
		const timeouts = fake.made.map((c) => Number(c.options.connect_timeout));
		const worst =
			timeouts.reduce((a, b) => a + b * 1000, 0) +
			fake.sleeps.reduce((a, b) => a + b, 0);
		expect(worst).toBeLessThanOrEqual(10_000);
		expect(err.message).toContain("db.internal:6543/tablero");
		expect(err.message).toContain("3 attempts");
		expect(err.message).toContain("ECONNREFUSED");
		expect(err.message).toContain("PULSO_DATABASE_URL");
	});

	it("connects on the second attempt when the server comes up", async () => {
		const fake = fakePostgres({
			connectErrors: [refused()],
			poolError: new Error("stop here"),
		});
		await failure(
			openDatabase(pgConfig(), { connect: fake.connect, sleep: fake.sleep }),
		);
		// attempt 1 failed, attempt 2 took the lock, then the pool
		expect(fake.made.map((c) => c.options.max)).toEqual([1, 1, 10]);
		expect(fake.sleeps).toHaveLength(1);
	});

	it("does not retry what PostgreSQL itself refused (bad password, unknown database)", async () => {
		const fake = fakePostgres({
			connectErrors: [
				new postgres.PostgresError({
					code: "28P01",
					message: `password authentication failed for user "pulso"`,
				} as never),
			],
		});
		const err = await failure(
			openDatabase(pgConfig(), { connect: fake.connect, sleep: fake.sleep }),
		);
		expect(fake.made).toHaveLength(1);
		expect(fake.sleeps).toEqual([]);
		expect(err.message).toContain("db.internal:6543/tablero");
		expect(err.message).toContain("password authentication failed");
		expect(err.message).toContain("28P01");
		expect(err.message).toContain("PULSO_DATABASE_URL");
	});

	it("refuses to start while another Pulso holds the lock", async () => {
		const fake = fakePostgres({ locked: false });
		const err = await failure(
			openDatabase(pgConfig(), { connect: fake.connect, sleep: fake.sleep }),
		);
		expect(err.message).toContain("Another Pulso");
		expect(err.message).toContain("db.internal:6543/tablero");
		expect(fake.made).toHaveLength(1);
		expect(fake.made[0]?.ended).toBe(1);
	});

	it("refuses PostgreSQL older than 14", async () => {
		const fake = fakePostgres({ version: "130011" });
		const err = await failure(
			openDatabase(pgConfig(), { connect: fake.connect, sleep: fake.sleep }),
		);
		expect(err.message).toContain("PostgreSQL 13.11");
		expect(err.message).toContain("14");
		expect(fake.made).toHaveLength(1);
		expect(fake.made[0]?.ended).toBe(1);
	});

	it("only warns on a version newer than 17", async () => {
		const fake = fakePostgres({
			version: "180007",
			poolError: new Error("stop here"),
		});
		const log: string[] = [];
		await failure(
			openDatabase(pgConfig(), {
				connect: fake.connect,
				sleep: fake.sleep,
				log: (l) => log.push(l),
			}),
		);
		expect(fake.made).toHaveLength(2);
		expect(log).toHaveLength(1);
		expect(log[0]).toContain("PostgreSQL 18.7");
		expect(log[0]).toContain("14 to 17");
	});

	it("says it ignores a pulso.db left in the data directory of a PostgreSQL installation", async () => {
		const config = pgConfig();
		mkdirSync(config.dataDir, { recursive: true });
		writeFileSync(join(config.dataDir, "pulso.db"), "");
		// The directory says it belongs to PostgreSQL (without the mark: see databaseMark.test.ts).
		writeFileSync(
			join(config.dataDir, "database.json"),
			JSON.stringify({ dialect: "postgres", installationId: "x" }),
		);
		const fake = fakePostgres({ poolError: new Error("stop here") });
		const log: string[] = [];
		await failure(
			openDatabase(config, {
				connect: fake.connect,
				sleep: fake.sleep,
				log: (l) => log.push(l),
			}),
		);
		expect(log).toHaveLength(1);
		expect(log[0]).toContain("pulso.db");
		expect(log[0]).toContain("ignoring");
	});

	it("never repeats the password, even when an error carries it", async () => {
		const fake = fakePostgres({
			poolError: new Error(
				`could not connect to ${URL_} (password ${PASSWORD}, ${encodeURIComponent(PASSWORD)})`,
			),
		});
		const err = await failure(
			openDatabase(pgConfig(), { connect: fake.connect, sleep: fake.sleep }),
		);
		expect(err.message).toContain("db.internal:6543/tablero");
		expect(err.message).not.toContain(encodeURIComponent(PASSWORD));
	});

	it("reads the CA file sslrootcert names and hands it to TLS, never to PostgreSQL", async () => {
		const config = pgConfig();
		mkdirSync(config.dataDir, { recursive: true });
		const ca = join(config.dataDir, "ca.pem");
		writeFileSync(ca, "-----BEGIN CERTIFICATE-----\nfake\n");
		const url = `${URL_}?sslmode=verify-full&sslrootcert=${encodeURIComponent(ca)}`;
		const fake = fakePostgres({ poolError: new Error("stop here") });
		await failure(
			openDatabase(pgConfig(url), { connect: fake.connect, sleep: fake.sleep }),
		);
		expect(fake.made).toHaveLength(2);
		for (const client of fake.made) {
			// postgres-js would send an unknown parameter as a server setting (FATAL).
			expect(client.url).not.toContain("sslrootcert");
			expect(client.url).toContain("sslmode=verify-full");
			expect(client.options.ssl).toEqual({
				ca: "-----BEGIN CERTIFICATE-----\nfake\n",
			});
		}
	});

	it("takes sslrootcert=system as full verification with the system's authorities", async () => {
		const fake = fakePostgres({ poolError: new Error("stop here") });
		await failure(
			openDatabase(pgConfig(`${URL_}?sslrootcert=system`), {
				connect: fake.connect,
				sleep: fake.sleep,
			}),
		);
		for (const client of fake.made) {
			expect(client.url).not.toContain("sslrootcert");
			expect(client.options.ssl).toBe("verify-full");
		}
	});

	it("drops channel_binding (Neon's default URL) with a warning: postgres-js would send it to PostgreSQL as a setting", async () => {
		const fake = fakePostgres({ poolError: new Error("stop here") });
		const log: string[] = [];
		await failure(
			openDatabase(
				pgConfig(`${URL_}?sslmode=require&channel_binding=require`),
				{ connect: fake.connect, sleep: fake.sleep, log: (l) => log.push(l) },
			),
		);
		expect(fake.made).toHaveLength(2);
		for (const client of fake.made) {
			expect(client.url).not.toContain("channel_binding");
			expect(client.url).toContain("sslmode=require");
		}
		expect(log).toHaveLength(1);
		expect(log[0]).toContain("channel_binding");
		expect(log[0]).not.toContain(PASSWORD);
	});

	it("drops channel_binding=disable without a word", async () => {
		const fake = fakePostgres({ poolError: new Error("stop here") });
		const log: string[] = [];
		await failure(
			openDatabase(pgConfig(`${URL_}?channel_binding=disable`), {
				connect: fake.connect,
				sleep: fake.sleep,
				log: (l) => log.push(l),
			}),
		);
		for (const client of fake.made)
			expect(client.url).not.toContain("channel_binding");
		expect(log).toEqual([]);
	});

	it("names the URL parameter PostgreSQL does not know, instead of blaming the password", async () => {
		const fake = fakePostgres({
			connectErrors: [
				new postgres.PostgresError({
					code: "42704",
					message: `unrecognized configuration parameter "gssencmode"`,
				} as never),
			],
		});
		const err = await failure(
			openDatabase(pgConfig(`${URL_}?gssencmode=disable`), {
				connect: fake.connect,
				sleep: fake.sleep,
			}),
		);
		expect(err.message).toContain("gssencmode");
		expect(err.message).toContain("PULSO_DATABASE_URL");
		expect(err.message).not.toMatch(/password/);
	});

	it("refuses to start when the sslrootcert file cannot be read", async () => {
		const fake = fakePostgres({});
		const err = await failure(
			openDatabase(pgConfig(`${URL_}?sslrootcert=/no/such/ca.pem`), {
				connect: fake.connect,
				sleep: fake.sleep,
			}),
		);
		expect(err.message).toContain("/no/such/ca.pem");
		expect(err.message).toContain("sslrootcert");
		expect(fake.made).toHaveLength(0);
	});

	it("still refuses a data directory a restore left half-way (secret.key and files/ live there)", async () => {
		const config = pgConfig();
		mkdirSync(config.dataDir, { recursive: true });
		writeFileSync(join(config.dataDir, ".restore-in-progress"), "{}");
		const fake = fakePostgres({});
		const err = await failure(
			openDatabase(config, { connect: fake.connect, sleep: fake.sleep }),
		);
		expect(err.message).toContain("restore");
		expect(fake.made).toHaveLength(0);
	});
});

/**
 * A TCP server on 127.0.0.1 that answers every connection with `onSocket`
 * (no PostgreSQL behind it); closed after the test.
 */
async function tcpServer(onSocket: (socket: Socket) => void) {
	const sockets = new Set<Socket>();
	const server = createServer((socket) => {
		sockets.add(socket);
		socket.on("close", () => sockets.delete(socket));
		socket.on("error", () => {});
		onSocket(socket);
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const { port } = server.address() as { port: number };
	onTestFinished(async () => {
		for (const socket of sockets) socket.destroy();
		await new Promise((r) => server.close(r));
	});
	return port;
}

/** A PostgreSQL ErrorResponse ('E'): FATAL with `code` and `message`. */
function errorResponse(code: string, message: string): Buffer {
	const fields = Buffer.concat([
		Buffer.from(`SFATAL\0VFATAL\0C${code}\0M${message}\0`),
		Buffer.from([0]),
	]);
	const head = Buffer.alloc(5);
	head.write("E", 0);
	head.writeInt32BE(fields.length + 4, 1);
	return Buffer.concat([head, fields]);
}

/** Boots against `port`; the error, and how long the boot took. */
async function bootAgainst(port: number) {
	const url = `postgres://pulso:${PASSWORD}@127.0.0.1:${port}/pulso`;
	const started = Date.now();
	const err = await failure(openDatabase(pgConfig(url)));
	return { err, ms: Date.now() - started };
}

describe("openDatabase on PostgreSQL (real client, no server)", () => {
	// "3 attempts within 10 s" holds whatever the server does; a little slack
	// for a loaded machine, nowhere near the ~27 s of an unbounded client.
	const BOUND_MS = 10_500;

	it("gives up on a closed port after 3 attempts within 10 s", async () => {
		// A port that was free a moment ago: nothing listens there.
		const probe = createServer();
		await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
		const { port } = probe.address() as { port: number };
		await new Promise((r) => probe.close(r));
		const { err, ms } = await bootAgainst(port);
		expect(ms).toBeLessThan(BOUND_MS);
		expect(err.message).toContain(`127.0.0.1:${port}/pulso`);
		expect(err.message).toContain("3 attempts");
		expect(err.message).toContain("ECONNREFUSED");
	});

	it("gives up on a server that accepts and closes every connection within 10 s", async () => {
		let connections = 0;
		const port = await tcpServer((socket) => {
			connections++;
			socket.end();
		});
		const { err, ms } = await bootAgainst(port);
		expect(ms).toBeLessThan(BOUND_MS);
		expect(err.message).toContain("3 attempts");
		expect(connections).toBeGreaterThanOrEqual(3);
	}, 20_000);

	it("gives up on a server that is full (53300) within 10 s", async () => {
		const port = await tcpServer((socket) => {
			socket.once("data", () =>
				socket.end(errorResponse("53300", "sorry, too many clients already")),
			);
		});
		const { err, ms } = await bootAgainst(port);
		expect(ms).toBeLessThan(BOUND_MS);
		expect(err.message).toContain("3 attempts");
		expect(err.message).toContain("too many clients");
	}, 20_000);

	it("gives up on a server that never answers within 10 s", async () => {
		const port = await tcpServer(() => {});
		const { err, ms } = await bootAgainst(port);
		expect(ms).toBeLessThan(BOUND_MS);
		expect(err.message).toContain("3 attempts");
	}, 20_000);
});

describe.skipIf(!PG_TEST_URL)(
	"openDatabase on a real PostgreSQL (needs PULSO_TEST_PG_URL)",
	() => {
		it("migrates, reads instants as numbers and booleans as booleans", async () => {
			const config = pgConfig(await tempPgDatabase());
			const opened = await openDatabase(config);
			try {
				expect(opened.dialect).toBe("postgres");
				const ctx = buildCtx(config, opened);
				expect(ctx.dialect).toBe("postgres");
				await setup(ctx, SETUP_BODY);
				const [user] = await ctx.db.select().from(schema.users);
				expect(typeof user?.createdAt).toBe("number");
				expect(user?.isInstanceAdmin).toBe(true);
			} finally {
				await opened.close();
			}
			// Nothing pending the second time.
			const again = await openDatabase(config, {
				beforeMigrating: () => {
					throw new Error("nothing should be pending");
				},
			});
			await again.close();
		});

		// core's auth.test.ts skips this on PGlite (one session): here it runs on a real server.
		it("resolveSession (plain read) works while a transaction is open", async () => {
			const config = pgConfig(await tempPgDatabase());
			const opened = await openDatabase(config);
			try {
				const ctx = buildCtx(config, opened);
				const { sessionToken, user } = await setup(ctx, SETUP_BODY);
				let release: () => void = () => {};
				const gate = new Promise<void>((r) => {
					release = r;
				});
				const open = runTx(ctx, async (tx) => {
					await tx
						.insert(schema.instanceSettings)
						.values({ key: "k", value: "v" });
					await gate;
				});
				await new Promise((r) => setTimeout(r, 10));
				const seen = await resolveSession(ctx, sessionToken);
				expect(seen?.user.id).toBe(user.id);
				release();
				await open;
			} finally {
				await opened.close();
			}
		});

		it("prepares short statements with parameters on its connections, not long ones", async () => {
			const config = pgConfig(await tempPgDatabase());
			const opened = await openDatabase(config);
			try {
				const ctx = buildCtx(config, opened);
				const { user } = await setup(ctx, SETUP_BODY);
				const ids = Array.from({ length: 60 }, (_, i) => `x${i}`);
				const prepared = await runTx(ctx, async (tx) => {
					// A transaction keeps to one connection, where they are prepared.
					for (let i = 0; i < 2; i++) {
						await tx
							.select({ name: schema.users.name })
							.from(schema.users)
							.where(eq(schema.users.id, user.id));
						await tx
							.select({ id: schema.users.id })
							.from(schema.users)
							.where(inArray(schema.users.id, ids));
					}
					const pg = tx as unknown as { execute(q: SQL): Promise<unknown> };
					const rows = (await pg.execute(
						sql`SELECT statement FROM pg_prepared_statements WHERE NOT from_sql`,
					)) as { statement: string }[];
					return rows.map((r) => r.statement);
				});
				expect(
					prepared.some((q) =>
						q.startsWith('select "name" from "users" where "users"."id" = $1'),
					),
				).toBe(true);
				expect(prepared.filter((q) => q.includes("$60"))).toHaveLength(0);
			} finally {
				await opened.close();
			}
		});

		/** The SQL of the statements prepared on the connection of `tx`. */
		const preparedOn = async (tx: unknown) =>
			(
				(await (tx as { execute(q: SQL): Promise<unknown> }).execute(
					sql`SELECT statement FROM pg_prepared_statements WHERE NOT from_sql`,
				)) as { statement: string }[]
			).map((r) => r.statement);

		it("an IN list of 1 to 50 values on one connection never grows its prepared statements", async () => {
			const config = pgConfig(await tempPgDatabase());
			const opened = await openDatabase(config);
			try {
				const ctx = buildCtx(config, opened);
				await setup(ctx, SETUP_BODY);
				const counts = await runTx(ctx, async (tx) => {
					const seen: number[] = [];
					for (let n = 1; n <= 50; n++) {
						const ids = Array.from({ length: n }, (_, i) => `x${i}`);
						await tx
							.select({ id: schema.users.id })
							.from(schema.users)
							.where(inArray(schema.users.id, ids));
						seen.push((await preparedOn(tx)).length);
					}
					return seen;
				});
				expect(new Set(counts).size).toBe(1);
			} finally {
				await opened.close();
			}
		});

		it("?prepare=false in the URL prepares nothing (for poolers in transaction mode)", async () => {
			const url = new URL(await tempPgDatabase());
			url.searchParams.set("prepare", "false");
			const config = pgConfig(url.toString());
			const opened = await openDatabase(config);
			try {
				const ctx = buildCtx(config, opened);
				const { user } = await setup(ctx, SETUP_BODY);
				const prepared = await runTx(ctx, async (tx) => {
					for (let i = 0; i < 2; i++)
						await tx
							.select({ name: schema.users.name })
							.from(schema.users)
							.where(eq(schema.users.id, user.id));
					return preparedOn(tx);
				});
				expect(prepared).toEqual([]);
			} finally {
				await opened.close();
			}
		});

		it("refuses a second Pulso on the same database until the first one closes", async () => {
			const url = await tempPgDatabase();
			const first = await openDatabase(pgConfig(url));
			try {
				const err = await failure(openDatabase(pgConfig(url)));
				expect(err.message).toContain("Another Pulso");
			} finally {
				await first.close();
			}
			const second = await openDatabase(pgConfig(url));
			await second.close();
		});

		it("close() ends the pool and the lock connection", async () => {
			const url = await tempPgDatabase();
			const name = new URL(url).pathname.slice(1);
			const opened = await openDatabase(pgConfig(url));
			const admin = postgres(PG_TEST_URL as string, {
				max: 1,
				onnotice: () => {},
			});
			try {
				const count = async () =>
					Number(
						(
							await admin`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = ${name}`
						)[0]?.n,
					);
				expect(await count()).toBeGreaterThanOrEqual(2);
				await opened.close();
				await expect(opened.db.select().from(schema.users)).rejects.toThrow();
				expect(await count()).toBe(0);
			} finally {
				await admin.end();
			}
		});

		it("refuses a wrong password at once, without repeating it", async () => {
			const url = new URL(await tempPgDatabase());
			url.password = PASSWORD;
			const started = Date.now();
			const err = await failure(openDatabase(pgConfig(url.toString())));
			expect(Date.now() - started).toBeLessThan(3000);
			expect(err.message).toContain("28P01");
		});

		it("skips the pre-migration copy with a line in the log, and writes nothing to backups/", async () => {
			const url = await tempPgDatabase();
			const config = pgConfig(url);
			const a = { tag: "0000_a", sql: "CREATE TABLE a (id text)" };
			const b = { tag: "0001_b", sql: "CREATE TABLE b (id text)" };
			const log: string[] = [];
			const open = async (migrations: { tag: string; sql: string }[]) =>
				(
					await openDatabase(config, {
						migrations,
						log: (l) => log.push(l),
					})
				).close();
			await open([a]);
			expect(log).toEqual([]);
			await open([a, b]);
			expect(log).toHaveLength(1);
			expect(log[0]).toContain("without a prior backup");
			expect(log[0]).toContain("pg_dump");
			expect(log[0]).toContain("pulso backup --files-only");
			expect(log[0]).not.toContain(new URL(url).password);
			expect(existsSync(join(config.dataDir, "backups"))).toBe(false);
		});

		it("rejects a database from a newer version", async () => {
			const url = await tempPgDatabase();
			const a = { tag: "0000_a", sql: "CREATE TABLE a (id text)" };
			const b = { tag: "0001_b", sql: "CREATE TABLE b (id text)" };
			await (await openDatabase(pgConfig(url), { migrations: [a, b] })).close();
			const err = await openDatabase(pgConfig(url), { migrations: [a] }).catch(
				(e: unknown) => e,
			);
			expect(err).toBeInstanceOf(PulsoError);
			expect((err as PulsoError).message).toContain("newer version");
			// the failed boot let go of the lock
			await (await openDatabase(pgConfig(url), { migrations: [a, b] })).close();
		});
	},
);
