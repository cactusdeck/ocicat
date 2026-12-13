// Which database the tests run on, read by the harness and by the Vitest configs of core and
// the server (so it imports nothing from Vitest).

/**
 * From `OCICAT_TEST_DB`: `pglite` → PostgreSQL in PGlite (in memory, no server);
 * `postgres` → a real PostgreSQL, the server of `OCICAT_TEST_PG_URL`, through
 * postgres-js like the server (CI's postgres job); anything else → SQLite.
 */
export function testEngine(): "sqlite" | "pglite" | "postgres" {
	const asked = process.env.OCICAT_TEST_DB;
	return asked === "pglite" || asked === "postgres" ? asked : "sqlite";
}

/**
 * Vitest `test` options for the engine. On a real server: postgres-js sends
 * every query from a `setImmediate`, so fake timers leave that one real (a
 * test with fake timers would otherwise never reach the database); and every
 * statement is a round trip over TCP, so a test that writes a few hundred rows
 * one by one gets 30 s instead of 5 (a timed-out test keeps running into the
 * next one's database).
 */
export function engineTestOptions() {
	// CI's private runners have two cores: PGlite and React tests that take 1-2 s here pass 5 s
	// there, so CI allows 20 s per test. Locally Vitest's defaults stay.
	if (testEngine() !== "postgres")
		return process.env.CI ? { testTimeout: 20_000, hookTimeout: 30_000 } : {};
	return {
		testTimeout: 30_000,
		hookTimeout: 60_000,
		fakeTimers: {
			toFake: [
				"setTimeout",
				"clearTimeout",
				"setInterval",
				"clearInterval",
				"Date",
			] as (
				| "setTimeout"
				| "clearTimeout"
				| "setInterval"
				| "clearInterval"
				| "Date"
			)[],
		},
	};
}
