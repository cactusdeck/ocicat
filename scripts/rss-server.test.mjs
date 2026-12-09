import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
	budgetVerdict,
	dockerRunArgs,
	MEMORY_ENV,
	removeContainerArgs,
	rssTarget,
	vmRssKb,
} from "./rss-server.mjs";

test("rssTarget: the local process by default, the project's image with --docker", () => {
	assert.deepEqual(rssTarget([]), { kind: "local", postgres: false });
	assert.deepEqual(rssTarget(["--docker"]), {
		kind: "docker",
		image: "ocicat:check",
		postgres: false,
	});
	assert.deepEqual(rssTarget(["--docker=ocicat:dev"]), {
		kind: "docker",
		image: "ocicat:dev",
		postgres: false,
	});
	assert.throws(() => rssTarget(["--docker="]), /image/);
	assert.throws(() => rssTarget(["--fast"]), /--fast/);
});

test("rssTarget: --postgres measures the server on PostgreSQL, locally or in the image", () => {
	assert.deepEqual(rssTarget(["--postgres"]), {
		kind: "local",
		postgres: true,
	});
	assert.deepEqual(rssTarget(["--docker", "--postgres"]), {
		kind: "docker",
		image: "ocicat:check",
		postgres: true,
	});
	assert.deepEqual(rssTarget(["--postgres", "--docker=ocicat:dev"]), {
		kind: "docker",
		image: "ocicat:dev",
		postgres: true,
	});
	assert.throws(() => rssTarget(["--postgres=x"]), /--postgres/);
});

test("dockerRunArgs: on PostgreSQL it joins the network and takes the URL from the environment", () => {
	const sqlite = dockerRunArgs({
		name: "ocicat-rss-1",
		port: 4000,
		image: "ocicat:check",
		root: "/repo",
	});
	assert.ok(!sqlite.includes("--network"));
	assert.ok(!sqlite.some((a) => a.startsWith("OCICAT_DATABASE_URL")));
	const pg = dockerRunArgs({
		name: "ocicat-rss-1",
		port: 4000,
		image: "ocicat:check",
		root: "/repo",
		network: "ocicat-rss-net",
	});
	assert.deepEqual(
		pg.slice(pg.indexOf("--network"), pg.indexOf("--network") + 2),
		["--network", "ocicat-rss-net"],
	);
	// The URL (and its password) never goes on the command line.
	assert.ok(pg.includes("OCICAT_DATABASE_URL"));
	assert.ok(!pg.some((a) => a.startsWith("OCICAT_DATABASE_URL=")));
	assert.ok(pg.includes("127.0.0.1:4000:3000"));
	assert.deepEqual(pg.slice(-5), [
		"node",
		"--expose-gc",
		"--require",
		"/check/rss-gc.cjs",
		"dist/main.js",
	]);
});

test("vmRssKb reads VmRSS from /proc/<pid>/status", () => {
	const status = [
		"Name:\tnode",
		"VmPeak:\t 1234567 kB",
		"VmRSS:\t  187436 kB",
		"RssAnon:\t  150000 kB",
	].join("\n");
	assert.equal(vmRssKb(status), 187436);
	assert.throws(() => vmRssKb("Name:\tnode\n"), /VmRSS/);
});

test("budgetVerdict: over the limit fails on Linux and in the image, informs on macOS", () => {
	const limitKb = 300 * 1024;
	const over = 320 * 1024;
	const under = 280 * 1024;
	assert.deepEqual(
		budgetVerdict({
			peakKb: under,
			limitKb,
			platform: "darwin",
			kind: "local",
		}),
		{ fails: false, note: null },
	);
	assert.deepEqual(
		budgetVerdict({ peakKb: over, limitKb, platform: "linux", kind: "local" }),
		{ fails: true, note: null },
	);
	assert.deepEqual(
		budgetVerdict({
			peakKb: over,
			limitKb,
			platform: "darwin",
			kind: "docker",
		}),
		{ fails: true, note: null },
	);
	const mac = budgetVerdict({
		peakKb: over,
		limitKb,
		platform: "darwin",
		kind: "local",
	});
	assert.equal(mac.fails, false);
	assert.match(mac.note, /macOS/);
	assert.match(mac.note, /pnpm check:rss --docker/);
});

test("the local server runs with the image's memory settings (the Dockerfile sets the same)", () => {
	const dockerfile = readFileSync(
		new URL("../Dockerfile", import.meta.url),
		"utf8",
	);
	assert.deepEqual(Object.keys(MEMORY_ENV).sort(), [
		"MALLOC_ARENA_MAX",
		"MALLOC_MMAP_THRESHOLD_",
		"NODE_OPTIONS",
	]);
	// V8's old space is capped, so its heap grows by ~1.4x the live data
	// between full collections instead of up to 4x on a host with lots of memory.
	assert.equal(MEMORY_ENV.NODE_OPTIONS, "--max-old-space-size=512");
	const literal = (s) => s.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
	for (const [name, value] of Object.entries(MEMORY_ENV))
		assert.match(
			dockerfile,
			new RegExp(`^\\s*${literal(name)}=${literal(value)}(?:\\s*\\\\)?$`, "m"),
			name,
		);
});

test("the container is removed with its anonymous /data volume", () => {
	assert.deepEqual(removeContainerArgs("ocicat-rss-1-4000"), [
		"rm",
		"-f",
		"-v",
		"ocicat-rss-1-4000",
	]);
});
