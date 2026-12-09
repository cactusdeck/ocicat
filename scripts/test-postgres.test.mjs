import assert from "node:assert/strict";
import { test } from "node:test";
import {
	databaseUrl,
	e2eDatabases,
	PG_IMAGE,
	postgresRunArgs,
	removeArgs,
} from "./test-postgres.mjs";

test("the throwaway PostgreSQL is postgres:16 (Debian: it sorts text by the language)", () => {
	assert.equal(PG_IMAGE, "postgres:16");
});

test("postgresRunArgs: the password comes from the environment, never from the command line", () => {
	const args = postgresRunArgs({ name: "ocicat-pg-1", port: 0 });
	assert.ok(args.includes("POSTGRES_PASSWORD"));
	assert.ok(!args.some((a) => a.startsWith("POSTGRES_PASSWORD=")));
	assert.deepEqual(args.slice(0, 4), ["run", "-d", "--name", "ocicat-pg-1"]);
	// Published only on the loopback, on a port Docker picks.
	assert.ok(args.includes("127.0.0.1::5432"));
	// Data in memory: no volume is left behind.
	assert.ok(args.includes("/var/lib/postgresql/data"));
	assert.equal(args.at(-3), PG_IMAGE);
	assert.deepEqual(args.slice(-2), ["-c", "max_connections=300"]);
});

test("postgresRunArgs: on a Docker network it publishes nothing", () => {
	const args = postgresRunArgs({ name: "ocicat-pg-2", network: "ocicat-net" });
	assert.ok(args.includes("--network"));
	assert.ok(args.includes("ocicat-net"));
	assert.ok(!args.includes("-p"));
});

test("removeArgs removes the container with its anonymous volumes", () => {
	assert.deepEqual(removeArgs("ocicat-pg-1"), [
		"rm",
		"-f",
		"-v",
		"ocicat-pg-1",
	]);
});

test("databaseUrl swaps the database of a server URL and keeps the rest", () => {
	assert.equal(
		databaseUrl(
			"postgres://u:p%40ss@127.0.0.1:5433/postgres?sslmode=disable",
			"ocicat_e2e_4316",
		),
		"postgres://u:p%40ss@127.0.0.1:5433/ocicat_e2e_4316?sslmode=disable",
	);
	assert.throws(() => databaseUrl("postgres://h/x", "bad name"), /name/);
});

test("e2eDatabases: all when PostgreSQL can be had, SQLite with a note when not", () => {
	assert.deepEqual(
		e2eDatabases({ asked: undefined, url: false, docker: true }),
		{
			db: "all",
			note: null,
		},
	);
	assert.deepEqual(e2eDatabases({ asked: "", url: true, docker: false }), {
		db: "all",
		note: null,
	});
	const none = e2eDatabases({ asked: undefined, url: false, docker: false });
	assert.equal(none.db, "sqlite");
	assert.match(none.note, /Docker/);
	assert.match(none.note, /OCICAT_TEST_PG_URL/);
	assert.deepEqual(
		e2eDatabases({ asked: "sqlite", url: false, docker: false }),
		{
			db: "sqlite",
			note: null,
		},
	);
	assert.deepEqual(
		e2eDatabases({ asked: "postgres", url: false, docker: true }),
		{
			db: "postgres",
			note: null,
		},
	);
	// Asked for explicitly, PostgreSQL that cannot be had is an error, not a skip.
	assert.throws(
		() => e2eDatabases({ asked: "postgres", url: false, docker: false }),
		/OCICAT_TEST_PG_URL/,
	);
	assert.throws(
		() => e2eDatabases({ asked: "mysql", url: true, docker: true }),
		/sqlite\|postgres\|all/,
	);
});

test("core declares the postgres-js the server pins, so test:postgres tests that version", async () => {
	const { readFileSync } = await import("node:fs");
	const { createRequire } = await import("node:module");
	const root = new URL("..", import.meta.url);
	const pkg = (dir) =>
		JSON.parse(readFileSync(new URL(`${dir}/package.json`, root), "utf8"));
	const pinned = pkg("apps/server").dependencies.postgres;
	assert.match(pinned, /^\d+\.\d+\.\d+$/);
	assert.equal(pkg("packages/core").devDependencies?.postgres, pinned);
	// What core itself resolves (and drizzle-orm/postgres-js with it).
	const fromCore = createRequire(new URL("packages/core/package.json", root));
	const viaDrizzle = createRequire(fromCore.resolve("drizzle-orm/postgres-js"));
	for (const resolved of [
		fromCore.resolve("postgres"),
		viaDrizzle.resolve("postgres"),
	])
		assert.match(
			resolved,
			new RegExp(`/postgres@${pinned.replaceAll(".", "\\.")}/`),
		);
});
