// The e2e's image mode (e2e/image.mjs): which specs leave the image and why, the container's
// command line and environment, and the network a container of the run is on.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	assertRun,
	checkPublished,
	checkReference,
	containerArgs,
	containerEnv,
	fromServer,
	IMAGE_EXCLUDED_SPECS,
	imageOf,
	networkFor,
	RUN_LABEL,
} from "../e2e/image.mjs";
import { PRODUCT } from "./product.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The specs of the other configs: the budgets (playwright.perf.config.ts) and the demo's. */
const OTHER_CONFIGS = /^(perf(\..+)?|demo)\.spec\.ts$/;

/** What `playwright test --list` of the e2e config says in image mode: each test's file and project. */
function listedInImageMode() {
	const cli = createRequire(join(root, "package.json")).resolve(
		"@playwright/test/cli",
	);
	const listed = spawnSync(
		process.execPath,
		[
			cli,
			"test",
			"--list",
			"--reporter=json",
			"-c",
			"e2e/playwright.config.ts",
		],
		{
			cwd: root,
			encoding: "utf8",
			maxBuffer: 64 * 1024 * 1024,
			env: {
				...process.env,
				OCICAT_E2E_IMAGE: "ocicat:listing",
				OCICAT_E2E_DB: "all",
				// Only its presence counts: the license servers are listed.
				OCICAT_E2E_LICENSE_DIR: "/nonexistent",
				TEST_WORKER_INDEX: "",
			},
		},
	);
	assert.equal(listed.status, 0, listed.stderr);
	const report = JSON.parse(listed.stdout);
	const runsOn = new Map(
		report.config.projects.map((p) => [p.name, p.metadata.runsOn]),
	);
	const tests = [];
	const walk = (suite) => {
		for (const spec of suite.specs ?? [])
			for (const test of spec.tests)
				tests.push({ file: spec.file, runsOn: runsOn.get(test.projectName) });
		for (const child of suite.suites ?? []) walk(child);
	};
	for (const suite of report.suites) walk(suite);
	return tests;
}

describe("the e2e on an image", () => {
	const tests = listedInImageMode();
	const files = (where) =>
		[
			...new Set(tests.filter((t) => where(t.runsOn)).map((t) => t.file)),
		].sort();

	it("runs every spec of e2e/ on the image but the excluded ones, which run on the e2e entry", () => {
		const specs = readdirSync(join(root, "e2e"))
			.filter((name) => name.endsWith(".spec.ts") && !OTHER_CONFIGS.test(name))
			.sort();
		assert.deepEqual(
			files(() => true),
			specs,
			"a spec of e2e/ that no project of playwright.config.ts runs",
		);
		assert.deepEqual(
			files((on) => on === "image"),
			specs.filter((name) => !IMAGE_EXCLUDED_SPECS.includes(name)),
		);
		assert.deepEqual(
			files((on) => on === "entry"),
			[...IMAGE_EXCLUDED_SPECS],
		);
		assert.deepEqual(
			files((on) => on === "source"),
			[],
		);
	});

	it("leaves out only the license spec, which needs keys the image never trusts", () => {
		assert.deepEqual(IMAGE_EXCLUDED_SPECS, ["license.spec.ts"]);
	});
});

describe("image.mjs", () => {
	it("reads the image from OCICAT_E2E_IMAGE, nothing when it is empty", () => {
		assert.equal(
			imageOf({ OCICAT_E2E_IMAGE: " ocicat:1.0.0 " }),
			"ocicat:1.0.0",
		);
		assert.equal(imageOf({ OCICAT_E2E_IMAGE: "  " }), null);
		assert.equal(imageOf({}), null);
	});

	it("bridges on Docker Desktop and uses the host's network elsewhere, unless asked", () => {
		assert.deepEqual(networkFor({ desktop: true }), {
			mode: "bridge",
			serverHost: "host.docker.internal",
		});
		assert.deepEqual(networkFor({ desktop: false }), {
			mode: "host",
			serverHost: "127.0.0.1",
		});
		assert.equal(
			networkFor({ desktop: false, asked: "bridge" }).mode,
			"bridge",
		);
		assert.throws(
			() => networkFor({ desktop: true, asked: "none" }),
			/bridge or host/,
		);
	});

	it("points a loopback address at the container's way to this machine, and nothing else", () => {
		const host = "host.docker.internal";
		assert.equal(
			fromServer(
				"postgres://u:p@127.0.0.1:5544/ocicat_e2e_1?sslmode=disable",
				host,
			),
			"postgres://u:p@host.docker.internal:5544/ocicat_e2e_1?sslmode=disable",
		);
		assert.equal(
			fromServer("http://localhost:4310/x", host),
			"http://host.docker.internal:4310/x",
		);
		assert.equal(
			fromServer("http://db.example:5432/", host),
			"http://db.example:5432/",
		);
		assert.equal(
			fromServer("http://127.0.0.1:9/", "127.0.0.1"),
			"http://127.0.0.1:9/",
		);
	});

	it("runs a labelled container on the loopback, with values only from the environment", () => {
		const args = containerArgs({
			image: "ocicat:1.0.0",
			name: "ocicat-e2e-4310-r1",
			port: 4310,
			network: "bridge",
			run: "r1",
			env: ["PORT", "OCICAT_DATABASE_URL"],
		});
		assert.deepEqual(args, [
			"run",
			"-d",
			"--name",
			"ocicat-e2e-4310-r1",
			"--label",
			`${RUN_LABEL}=r1`,
			"-p",
			"127.0.0.1:4310:4310",
			"--add-host",
			"host.docker.internal:host-gateway",
			"-e",
			"OCICAT_DATABASE_URL",
			"-e",
			"PORT",
			"ocicat:1.0.0",
		]);
		const onHost = containerArgs({
			image: "ocicat:1.0.0",
			name: "n",
			port: 4310,
			network: "host",
			run: "r1",
			volume: "v1",
			env: [],
		});
		assert.deepEqual(onHost.slice(6), [
			"--network",
			"host",
			"-v",
			"v1:/data",
			"ocicat:1.0.0",
		]);
		// No value ever on the command line: a database password stays in the environment.
		assert.ok(!args.some((a) => a.includes("=") && !a.startsWith(RUN_LABEL)));
	});

	it("gives the container its port, public address, database and the server's own variables", () => {
		assert.deepEqual(
			containerEnv({
				port: 4316,
				databaseUrl: "postgres://u:p@127.0.0.1:5544/d",
				serverHost: "host.docker.internal",
				extra: { OCICAT_MAIL_EVERY_MS: "1000", PORT: "1" },
			}),
			{
				OCICAT_MAIL_EVERY_MS: "1000",
				PORT: "4316",
				OCICAT_PUBLIC_URL: "http://localhost:4316",
				OCICAT_DATABASE_URL: "postgres://u:p@host.docker.internal:5544/d",
			},
		);
		assert.equal(
			containerEnv({ port: 1, databaseUrl: "", serverHost: "x" })
				.OCICAT_DATABASE_URL,
			"",
		);
	});
});

describe("which image a run takes", () => {
	const digest = "a".repeat(64);
	it("takes only the published image by digest; an Id, another name or a tag only for a local rehearsal", () => {
		const published = `${PRODUCT.image}@sha256:${digest}`;
		checkReference(published);
		for (const image of [
			`sha256:${digest}`,
			`ocicat@sha256:${digest}`,
			`ghcr.io/someone/ocicat@sha256:${digest}`,
			`${PRODUCT.image}:1.0.0`,
			"ocicat",
		])
			assert.throws(
				() => checkReference(image),
				/OCICAT_E2E_IMAGE_LOCAL=1/,
				image,
			);
		for (const image of [`sha256:${digest}`, "ocicat:rehearsal", published])
			checkReference(image, { local: true });
	});

	it("the digest must be one the image was pulled by, unless it is a rehearsal", () => {
		const published = `${PRODUCT.image}@sha256:${digest}`;
		checkPublished(published, [published]);
		assert.throws(() => checkPublished(published, []), /none: a local build/);
		assert.throws(
			() =>
				checkPublished(published, [
					`${PRODUCT.image}@sha256:${"b".repeat(64)}`,
				]),
			/docker pull/,
		);
		checkPublished("sha256:x", [], { local: true });
	});

	it("starts no container outside a run of e2e/run.mjs", () => {
		assert.throws(() => assertRun({}), /not a run of e2e\/run\.mjs/);
		assertRun({ OCICAT_E2E_RUN: "r1" });
		const served = spawnSync(
			process.execPath,
			[join(root, "e2e/serve.mjs"), "4398"],
			{
				cwd: root,
				encoding: "utf8",
				env: {
					...process.env,
					OCICAT_E2E_IMAGE: `sha256:${digest}`,
					OCICAT_E2E_RUN: "",
				},
			},
		);
		assert.equal(served.status, 2);
		assert.match(served.stderr, /not a run of e2e\/run\.mjs/);
	});
});
