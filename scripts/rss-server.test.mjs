import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
	budgetVerdict,
	MALLOC_ENV,
	removeContainerArgs,
	rssTarget,
	vmRssKb,
} from "./rss-server.mjs";

test("rssTarget: the local process by default, the project's image with --docker", () => {
	assert.deepEqual(rssTarget([]), { kind: "local" });
	assert.deepEqual(rssTarget(["--docker"]), {
		kind: "docker",
		image: "pulso:check",
	});
	assert.deepEqual(rssTarget(["--docker=pulso:dev"]), {
		kind: "docker",
		image: "pulso:dev",
	});
	assert.throws(() => rssTarget(["--docker="]), /image/);
	assert.throws(() => rssTarget(["--fast"]), /--fast/);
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

test("the local server runs with the image's allocator settings (the Dockerfile sets the same)", () => {
	const dockerfile = readFileSync(
		new URL("../Dockerfile", import.meta.url),
		"utf8",
	);
	assert.deepEqual(Object.keys(MALLOC_ENV).sort(), [
		"MALLOC_ARENA_MAX",
		"MALLOC_MMAP_THRESHOLD_",
	]);
	for (const [name, value] of Object.entries(MALLOC_ENV))
		assert.match(dockerfile, new RegExp(`\\b${name}=${value}\\b`), name);
});

test("the container is removed with its anonymous /data volume", () => {
	assert.deepEqual(removeContainerArgs("pulso-rss-1-4000"), [
		"rm",
		"-f",
		"-v",
		"pulso-rss-1-4000",
	]);
});
