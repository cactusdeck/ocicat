import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	backupDirOf,
	composeArgs,
	DEV_ONLY_PACKAGES,
	imageBytes,
	isCheckName,
	parseMemUsage,
	parseSize,
	waitForHealthy,
} from "./check-docker.mjs";

test("parseSize reads the units docker prints, binary and decimal", () => {
	assert.equal(parseSize("0B"), 0);
	assert.equal(parseSize("512B"), 512);
	assert.equal(parseSize("1.5KiB"), 1536);
	assert.equal(parseSize("2kB"), 2000);
	assert.equal(parseSize("45.2MiB"), Math.round(45.2 * 1024 * 1024));
	assert.equal(parseSize("100MB"), 100_000_000);
	assert.equal(parseSize("7.6GiB"), Math.round(7.6 * 1024 ** 3));
	assert.equal(parseSize(" 1GB "), 1_000_000_000);
	assert.throws(() => parseSize("lots"), /size/);
	assert.throws(() => parseSize("12 parsecs"), /size/);
});

test("parseMemUsage takes the used part of docker stats' MemUsage", () => {
	assert.equal(parseMemUsage("45.2MiB / 7.6GiB"), Math.round(45.2 * 1024 ** 2));
	assert.equal(parseMemUsage("1.01GiB / 2GiB\n"), Math.round(1.01 * 1024 ** 3));
	assert.throws(() => parseMemUsage("--"), /size/);
});

test("imageBytes adds up the layer sizes of docker history", () => {
	assert.equal(imageBytes("266260000\n0\n12345\n\n"), 266_272_345);
	assert.equal(imageBytes(""), 0);
	assert.throws(() => imageBytes("12\nabc\n"), /layer size/);
});

test("backupDirOf finds the folder in the output of `ocicat backup`", () => {
	const out =
		"Backup created in /data/backups/20261115-211753 (492 KB).\nIncludes the database.\n";
	assert.equal(backupDirOf(out), "/data/backups/20261115-211753");
	assert.throws(() => backupDirOf("nothing"), /backup folder/);
});

/** A clock that only moves when the code sleeps. */
function fakeClock() {
	let t = 0;
	return {
		now: () => t,
		sleep: async (ms) => {
			t += ms;
		},
	};
}

test("waitForHealthy reports how long the container took to become healthy", async () => {
	const clock = fakeClock();
	const seen = ["starting", "starting", "starting", "healthy"];
	const r = await waitForHealthy({
		status: () => seen.shift() ?? "healthy",
		...clock,
		everyMs: 500,
		timeoutMs: 30_000,
	});
	assert.deepEqual(r, { healthy: true, ms: 1500, last: "healthy" });
});

test("waitForHealthy gives up at the deadline and says what it last saw", async () => {
	const clock = fakeClock();
	const r = await waitForHealthy({
		status: () => "starting",
		...clock,
		everyMs: 1000,
		timeoutMs: 30_000,
	});
	assert.equal(r.healthy, false);
	assert.equal(r.last, "starting");
	assert.ok(r.ms >= 30_000 && r.ms <= 31_000, String(r.ms));
});

test("waitForHealthy stops at once when the container exits or turns unhealthy", async () => {
	for (const end of ["exited", "unhealthy"]) {
		const clock = fakeClock();
		const seen = ["starting", end];
		const r = await waitForHealthy({
			status: () => seen.shift() ?? end,
			...clock,
			everyMs: 1000,
			timeoutMs: 30_000,
		});
		assert.deepEqual(r, { healthy: false, ms: 1000, last: end });
	}
});

test("isCheckName matches only what the check creates, never a look-alike", () => {
	for (const name of [
		"ocicat-check-solo",
		"ocicat-check-s3-ocicat",
		"ocicat-check_ocicat-data",
		"ocicat-check_default",
		"ocicat-check-ocicat-1",
	])
		assert.equal(isCheckName(name), true, name);
	for (const name of [
		"ocicat-checklist",
		"ocicat-check",
		"my-ocicat-check-solo",
		"ocicat-checks_data",
		"",
	])
		assert.equal(isCheckName(name), false, name);
});

test("the shipped Caddyfile never compresses /mcp, /api or /oauth (the server refuses to, BREACH)", () => {
	const caddy = readFileSync(
		fileURLToPath(new URL("../deploy/Caddyfile", import.meta.url)),
		"utf8",
	);
	const matcher = /^\s*@compress\s+not\s+path\s+(.+)$/m.exec(caddy);
	assert.ok(matcher, "no `@compress not path …` matcher in deploy/Caddyfile");
	const paths = matcher[1].trim().split(/\s+/);
	for (const p of ["/mcp*", "/api/*", "/oauth/*"])
		assert.ok(paths.includes(p), `@compress does not exclude ${p}`);
	assert.match(caddy, /^\s*encode\s+@compress\b/m);
});

test("the image build drops the development packages that ride in through optional peers, and fails if one stays", () => {
	// drizzle-orm's optional peer pulls core's PGlite into the server's production graph.
	assert.ok(DEV_ONLY_PACKAGES.includes("@electric-sql/pglite"));
	const dockerfile = readFileSync(
		fileURLToPath(new URL("../Dockerfile", import.meta.url)),
		"utf8",
	);
	const deploy =
		/^RUN pnpm --filter @ocicat\/server deploy[\s\S]*?[^\\]\n/m.exec(
			dockerfile,
		)?.[0];
	assert.ok(deploy, "no `pnpm … deploy` step in the Dockerfile");
	for (const name of DEV_ONLY_PACKAGES) {
		const [scope] = name.split("/");
		assert.ok(deploy.includes(`-name '${scope}'`), `${name} is not removed`);
		assert.ok(
			deploy.includes(`.pnpm/${name.replace("/", "+")}@*`),
			`the build does not fail when ${name} is left`,
		);
	}
});

test("the image build drops the workspace's own packages: dist/ has them inlined", () => {
	const dockerfile = readFileSync(
		fileURLToPath(new URL("../Dockerfile", import.meta.url)),
		"utf8",
	);
	const { name } = JSON.parse(
		readFileSync(
			fileURLToPath(new URL("../packages/core/package.json", import.meta.url)),
			"utf8",
		),
	);
	const [scope] = name.split("/");
	assert.match(
		dockerfile,
		new RegExp(`rm -rf ${scope} \\.pnpm/${scope}\\+\\* `),
		`${scope} is left in the image`,
	);
});

test("--postgres brings up docker-compose.postgres.yml as a check project of its own", () => {
	const args = composeArgs("/tmp/x/check.env", "postgres");
	assert.deepEqual(args.slice(0, 3), ["compose", "-p", "ocicat-check-pg"]);
	assert.equal(isCheckName("ocicat-check-pg_ocicat-pg"), true);
	const files = args.filter((_, i) => args[i - 1] === "-f");
	assert.equal(files.length, 2);
	assert.match(files[0], /deploy\/docker-compose\.postgres\.yml$/);
	assert.match(files[1], /deploy\/test\/docker-compose\.check\.yml$/);
	assert.deepEqual(args.slice(-2), ["--env-file", "/tmp/x/check.env"]);
	// The SQLite compose is unchanged.
	const sqlite = composeArgs("/tmp/x/check.env");
	assert.deepEqual(sqlite.slice(0, 3), ["compose", "-p", "ocicat-check"]);
	assert.match(sqlite[4], /deploy\/docker-compose\.yml$/);
});
