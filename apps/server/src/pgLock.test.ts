import postgres from "postgres";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "./db";
import {
	type LockHold,
	type LockOpen,
	PG_LOCK_CHECK_MS,
	PG_LOCK_KEY,
	takeLockAgain,
	watchLock,
} from "./pgLock";
import { PG_TEST_URL, tempPgDatabase, testConfig } from "./testing";

/** A lock client stand-in: answers `pg_backend_pid()` with `pid()`, or fails. */
function fakeClient(pid: () => number | Error) {
	const statements: string[] = [];
	let ended = 0;
	const client = {
		unsafe: async (text: string) => {
			statements.push(text);
			const now = pid();
			if (now instanceof Error) throw now;
			return [{ pid: now }];
		},
		end: async () => {
			ended++;
		},
	} as unknown as postgres.Sql;
	return { client, statements, ended: () => ended };
}

const hold = (pid: number, current: () => number | Error = () => pid) => {
	const fake = fakeClient(current);
	return { hold: { client: fake.client, pid } as LockHold, fake };
};

const refused = () =>
	Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });

describe("the lock's key", () => {
	it("is the product's name in ASCII, a safe integer that splits into two 32-bit halves", () => {
		expect(Buffer.from(PG_LOCK_KEY.toString(16), "hex").toString("ascii")).toBe(
			"Ocicat",
		);
		expect(Number.isSafeInteger(PG_LOCK_KEY)).toBe(true);
		expect(Math.floor(PG_LOCK_KEY / 2 ** 32)).toBeLessThan(2 ** 31);
	});
});

describe("watchLock (the lock of one Ocicat per database, while it runs)", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("takes the lock again on a fresh connection as soon as its connection closes", async () => {
		const first = hold(100);
		const second = hold(200);
		const relock = vi.fn(async () => second.hold);
		const log: string[] = [];
		const onTaken = vi.fn();
		const watch = watchLock({
			hold: first.hold,
			relock,
			log: (l) => log.push(l),
			onTaken,
			where: "db:5432/ocicat",
		});
		watch.closed(first.hold.client);
		await vi.advanceTimersByTimeAsync(0);
		expect(relock).toHaveBeenCalledTimes(1);
		expect(relock).toHaveBeenCalledWith(100);
		expect(first.fake.ended()).toBe(1);
		expect(onTaken).not.toHaveBeenCalled();
		expect(log.join("\n")).toMatch(/was cut/i);
		expect(log.at(-1)).toMatch(/lock back/);
		expect(log.join("\n")).toContain("db:5432/ocicat");
		// The old client closing late is not the new one: nothing happens.
		watch.closed(first.hold.client);
		await vi.advanceTimersByTimeAsync(0);
		expect(relock).toHaveBeenCalledTimes(1);
		expect(await watch.stop()).toBe(second.hold);
	});

	it("checks every 30 s that its session is still the one holding the lock", async () => {
		let pid: number | Error = 100;
		const first = hold(100, () => pid);
		const relock = vi.fn(async () => hold(300).hold);
		const watch = watchLock({
			hold: first.hold,
			relock,
			log: () => {},
			onTaken: vi.fn(),
			where: "db:5432/ocicat",
		});
		await vi.advanceTimersByTimeAsync(PG_LOCK_CHECK_MS - 1);
		expect(first.fake.statements).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(first.fake.statements).toEqual(["SELECT pg_backend_pid() AS pid"]);
		expect(relock).not.toHaveBeenCalled();
		// postgres-js reconnected under the hood: another session, without the lock.
		pid = 101;
		await vi.advanceTimersByTimeAsync(PG_LOCK_CHECK_MS);
		expect(relock).toHaveBeenCalledTimes(1);
		await watch.stop();
	});

	it("a connection that closes while a check is answering is taken again at once, not 30 s later", async () => {
		let answer: (rows: unknown[]) => void = () => {};
		const client = {
			unsafe: () =>
				new Promise((r) => {
					answer = r;
				}),
			end: async () => {},
		} as unknown as postgres.Sql;
		const relock = vi.fn(async () => hold(200).hold);
		const watch = watchLock({
			hold: { client, pid: 100 },
			relock,
			log: () => {},
			onTaken: vi.fn(),
			where: "db:5432/ocicat",
		});
		await vi.advanceTimersByTimeAsync(PG_LOCK_CHECK_MS);
		// The check is out; the connection closes; then the (stale) answer arrives.
		watch.closed(client);
		answer([{ pid: 100 }]);
		await vi.advanceTimersByTimeAsync(0);
		expect(relock).toHaveBeenCalledTimes(1);
		await watch.stop();
	});

	it("a check that fails or never answers counts as a lost connection", async () => {
		const first = hold(100, () => refused());
		const relock = vi.fn(async () => hold(200).hold);
		const watch = watchLock({
			hold: first.hold,
			relock,
			log: () => {},
			onTaken: vi.fn(),
			where: "db:5432/ocicat",
		});
		await vi.advanceTimersByTimeAsync(PG_LOCK_CHECK_MS);
		expect(relock).toHaveBeenCalledTimes(1);
		await watch.stop();

		const stuck = {
			hold: {
				client: {
					unsafe: () => new Promise(() => {}),
					end: async () => {},
				} as unknown as postgres.Sql,
				pid: 100,
			},
		};
		const again = vi.fn(async () => hold(200).hold);
		const second = watchLock({
			hold: stuck.hold,
			relock: again,
			log: () => {},
			onTaken: vi.fn(),
			where: "db:5432/ocicat",
		});
		await vi.advanceTimersByTimeAsync(PG_LOCK_CHECK_MS);
		expect(again).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(5_000);
		expect(again).toHaveBeenCalledTimes(1);
		await second.stop();
	});

	it("keeps retrying with growing waits while PostgreSQL does not answer, saying so", async () => {
		const first = hold(100);
		let fails = 4;
		const relock = vi.fn(async () => {
			if (fails-- > 0) throw refused();
			return hold(200).hold;
		});
		const log: string[] = [];
		const onTaken = vi.fn();
		const watch = watchLock({
			hold: first.hold,
			relock,
			log: (l) => log.push(l),
			onTaken,
			where: "db:5432/ocicat",
		});
		watch.closed(first.hold.client);
		const at: number[] = [];
		relock.mockImplementation(async () => {
			at.push(Date.now());
			if (fails-- > 0) throw refused();
			return hold(200).hold;
		});
		const start = Date.now();
		await vi.advanceTimersByTimeAsync(60_000);
		const waits = at.map(
			(t, i) => t - (i === 0 ? start : (at[i - 1] as number)),
		);
		expect(waits).toEqual([0, 1_000, 2_000, 4_000, 8_000]);
		const failures = log.filter((l) => l.includes("ECONNREFUSED"));
		expect(failures).toHaveLength(4);
		expect(failures[0]).toMatch(/retrying in 1 s/i);
		expect(log.at(-1)).toMatch(/lock back/);
		expect(onTaken).not.toHaveBeenCalled();
		await watch.stop();
	});

	it("the waits stop growing at 30 s", async () => {
		const first = hold(100);
		const at: number[] = [];
		const relock = vi.fn(async () => {
			at.push(Date.now());
			throw refused();
		});
		const watch = watchLock({
			hold: first.hold,
			relock,
			log: () => {},
			onTaken: vi.fn(),
			where: "db:5432/ocicat",
		});
		watch.closed(first.hold.client);
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		const waits = at.slice(1).map((t, i) => t - (at[i] as number));
		expect(Math.max(...waits)).toBe(PG_LOCK_CHECK_MS);
		await watch.stop();
	});

	it("when another Ocicat took the lock meanwhile, says so once and stops watching", async () => {
		const first = hold(100);
		const relock = vi.fn(async () => null);
		const log: string[] = [];
		const onTaken = vi.fn();
		const watch = watchLock({
			hold: first.hold,
			relock,
			log: (l) => log.push(l),
			onTaken,
			where: "db:5432/ocicat",
		});
		watch.closed(first.hold.client);
		await vi.advanceTimersByTimeAsync(0);
		expect(onTaken).toHaveBeenCalledTimes(1);
		expect(onTaken.mock.calls[0]?.[0]).toMatch(/Another Ocicat/);
		expect(onTaken.mock.calls[0]?.[0]).toContain("db:5432/ocicat");
		await vi.advanceTimersByTimeAsync(10 * PG_LOCK_CHECK_MS);
		expect(relock).toHaveBeenCalledTimes(1);
		expect(onTaken).toHaveBeenCalledTimes(1);
		await watch.stop();
	});

	it("stop() ends the checks; closing the client afterwards is not a lost lock", async () => {
		const first = hold(100);
		const relock = vi.fn(async () => hold(200).hold);
		const watch = watchLock({
			hold: first.hold,
			relock,
			log: () => {},
			onTaken: vi.fn(),
			where: "db:5432/ocicat",
		});
		expect(await watch.stop()).toBe(first.hold);
		watch.closed(first.hold.client);
		await vi.advanceTimersByTimeAsync(10 * PG_LOCK_CHECK_MS);
		expect(first.fake.statements).toEqual([]);
		expect(relock).not.toHaveBeenCalled();
	});
});

describe.skipIf(!PG_TEST_URL)(
	"the lock on a real PostgreSQL (needs OCICAT_TEST_PG_URL)",
	() => {
		const admin = () =>
			postgres(PG_TEST_URL as string, { max: 1, onnotice: () => {} });
		const holderOf = async (sql: postgres.Sql, name: string) => {
			const rows = await sql`
				SELECT l.pid FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
				WHERE l.locktype = 'advisory' AND l.granted AND a.datname = ${name}`;
			return rows.map((r) => r.pid as number);
		};
		const until = async (what: () => Promise<boolean> | boolean) => {
			const deadline = Date.now() + 10_000;
			while (!(await what())) {
				if (Date.now() > deadline) throw new Error("timed out");
				await new Promise((r) => setTimeout(r, 25));
			}
		};

		it("a lock connection cut from outside is taken again at once, and a second Ocicat is still refused", async () => {
			const url = await tempPgDatabase();
			const name = new URL(url).pathname.slice(1);
			const config = testConfig({
				database: { dialect: "postgres", url, pool: 2 },
			});
			const log: string[] = [];
			const onLockTaken = vi.fn();
			const opened = await openDatabase(config, {
				log: (l) => log.push(l),
				onLockTaken,
			});
			const sql = admin();
			try {
				const [before] = await holderOf(sql, name);
				expect(before).toBeTypeOf("number");
				await sql`SELECT pg_terminate_backend(${before as number})`;
				await until(() => log.some((l) => /lock back/.test(l)));
				const after = await holderOf(sql, name);
				expect(after).toHaveLength(1);
				expect(after[0]).not.toBe(before);
				expect(onLockTaken).not.toHaveBeenCalled();
				await expect(openDatabase(config)).rejects.toThrow(/Another Ocicat/);
			} finally {
				await opened.close();
				await sql.end();
			}
		});

		it("when another process takes the lock while the connection is cut, onLockTaken says so", async () => {
			const url = await tempPgDatabase();
			const name = new URL(url).pathname.slice(1);
			const config = testConfig({
				database: { dialect: "postgres", url, pool: 2 },
			});
			const onLockTaken = vi.fn();
			const opened = await openDatabase(config, {
				log: () => {},
				onLockTaken,
			});
			const other = postgres(url, { max: 1, onnotice: () => {} });
			const sql = admin();
			try {
				const [before] = await holderOf(sql, name);
				// Waits inside PostgreSQL: it gets the lock the moment the session ends.
				await other`SELECT 1`;
				const taking = other.unsafe(`SELECT pg_advisory_lock(${PG_LOCK_KEY})`);
				await new Promise((r) => setTimeout(r, 100));
				// No new connection meanwhile, so Ocicat cannot win the race to the lock
				// (its attempts fail and it retries, as when PostgreSQL does not answer).
				await sql.unsafe(`ALTER DATABASE "${name}" ALLOW_CONNECTIONS false`);
				try {
					await sql`SELECT pg_terminate_backend(${before as number})`;
					await taking;
				} finally {
					await sql.unsafe(`ALTER DATABASE "${name}" ALLOW_CONNECTIONS true`);
				}
				await until(() => onLockTaken.mock.calls.length > 0);
				expect(onLockTaken.mock.calls[0]?.[0]).toMatch(/Another Ocicat/);
			} finally {
				await opened.close();
				await other.end();
				await sql.end();
			}
		});

		it("takeLockAgain ends its own session left from before the cut, not someone else's", async () => {
			const url = await tempPgDatabase();
			const open: LockOpen = (options) =>
				postgres(url, { onnotice: () => {}, ...options });
			// The session of before the cut, still alive in PostgreSQL.
			const stale = postgres(url, { max: 1, onnotice: () => {} });
			const [row] = await stale.unsafe(
				`SELECT pg_try_advisory_lock(${PG_LOCK_KEY}) AS locked, pg_backend_pid() AS pid`,
			);
			expect(row?.locked).toBe(true);
			const stalePid = row?.pid as number;
			try {
				// Someone else's session: left alone, and the lock is not ours.
				expect(await takeLockAgain(open, stalePid + 100_000)).toBeNull();
				const again = await takeLockAgain(open, stalePid);
				expect(again).not.toBeNull();
				expect(again?.pid).not.toBe(stalePid);
				await again?.client.end();
			} finally {
				await stale.end({ timeout: 0 }).catch(() => {});
			}
		});
	},
);
