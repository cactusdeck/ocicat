// What the release pipeline must keep: the workflows, the Dockerfile's version argument, and
// the helper that turns a tag into image tags and release notes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PRODUCT } from "./product.mjs";
import { releaseCheck } from "./release-check.mjs";
import { releaseMeta } from "./release-meta.mjs";

const root = new URL("../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");
const release = read(".github/workflows/release.yml");
const ci = read(".github/workflows/ci.yml");
const dockerfile = read("Dockerfile");
const job = (workflow, name) => {
	const start = workflow.indexOf(`\n  ${name}:`);
	assert.notEqual(start, -1, `no ${name} job`);
	const next = workflow.slice(start + 1).search(/\n {2}[\w-]+:\n/);
	return workflow.slice(start, next === -1 ? undefined : start + 1 + next);
};

const CHANGELOG = `# Changelog

## 1.2.0 - 2027-01-01

- New.

### Deployment notes

- None.

## 1.1.0

- Old.
`;

test("a tag gives the version, the three image tags and that version's notes", () => {
	const meta = releaseMeta("v1.2.0", "1.2.0", CHANGELOG);
	assert.equal(meta.version, "1.2.0");
	assert.deepEqual(meta.tags, [
		`${PRODUCT.image}:1.2.0`,
		`${PRODUCT.image}:1.2`,
		`${PRODUCT.image}:latest`,
	]);
	assert.equal(meta.title, `${PRODUCT.name} 1.2.0`);
	assert.equal(meta.notes, "- New.\n\n### Deployment notes\n\n- None.\n");
});

test("latest goes only to the highest version: a 1.0.x after 1.1 keeps 1.0 and its own tag", () => {
	const notes = "## 1.0.4\n\n- Fix.\n";
	assert.deepEqual(
		releaseMeta("v1.0.4", "1.0.4", notes, ["1.0.3", "1.1.0", "1.0.4"]).tags,
		[`${PRODUCT.image}:1.0.4`, `${PRODUCT.image}:1.0`],
	);
	assert.deepEqual(
		releaseMeta("v1.0.4", "1.0.4", notes, ["1.0.3", "1.0.4", "0.9.10"]).tags,
		[
			`${PRODUCT.image}:1.0.4`,
			`${PRODUCT.image}:1.0`,
			`${PRODUCT.image}:latest`,
		],
	);
	// 1.10 is higher than 1.9 (numbers, not text).
	assert.ok(
		!releaseMeta("v1.9.0", "1.9.0", "## 1.9.0\n- A.\n", ["1.10.0"]).tags.some(
			(t) => t.endsWith(":latest"),
		),
	);
});

// Candidates are never published: no image tag of one may exist.
test("a version with a suffix is refused", () => {
	assert.throws(
		() => releaseMeta("v1.2.0-rc.1", "1.2.0-rc.1", "## 1.2.0-rc.1\n- A.\n"),
		/candidate/,
	);
});

test("a tag that is not the version, or a version with no notes, is refused", () => {
	assert.throws(() => releaseMeta("v1.2.1", "1.2.0", CHANGELOG), /v1\.2\.0/);
	assert.throws(() => releaseMeta("v9.0.0", "9.0.0", CHANGELOG), /CHANGELOG/);
});

test("release.yml runs on version tags with only the permissions it needs", () => {
	assert.match(
		release,
		/on:\n {2}push:\n(?: {4}#.*\n)* {4}tags: \["v\*\.\*\.\*", "!v\*\.\*\.\*-\*"\]\n/,
	);
	assert.ok(!release.includes("prerelease"));
	assert.match(
		release,
		/\npermissions:\n {2}contents: write\n {2}packages: write\n {2}id-token: write\n(?! )/,
	);
	assert.equal(release.match(/permissions:/g).length, 1);
});

test("one release at a time, and CI only reads the repository", () => {
	assert.match(
		release,
		/\nconcurrency:\n {2}group: release\n {2}cancel-in-progress: false\n/,
	);
	assert.match(ci, /\npermissions:\n {2}contents: read\n(?! )/);
	assert.equal(ci.match(/permissions:/g).length, 1);
});

// A tag can be moved to other code, which would then run with the publishing credentials.
test("every action is pinned to a commit, with its version beside it", () => {
	const folder = ".github/workflows";
	const files = readdirSync(new URL(`${folder}/`, root));
	let seen = 0;
	for (const file of files)
		for (const [line] of read(`${folder}/${file}`).matchAll(
			/^.*\buses:.*$/gm,
		)) {
			seen += 1;
			assert.match(
				line,
				/uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/,
				`${file}: ${line.trim()}`,
			);
		}
	assert.ok(seen > 10, String(seen));
});

test("release.yml checks the whole history before it builds anything", () => {
	assert.match(release, /fetch-depth: 0/);
	const check = release.indexOf("run: pnpm release:check --production");
	assert.ok(check > 0 && check < release.indexOf("docker/build-push-action"));
	assert.ok(release.indexOf("release-meta.mjs") < check);
});

test("the image builds its JavaScript once, on the builder's platform, and the native modules for each target", () => {
	// Under emulation (the arm64 half of a release on an amd64 runner) the web bundle alone ran
	// past the job's hour. Everything `pnpm -r build` makes is plain JavaScript.
	const stages = [...dockerfile.matchAll(/^FROM (.*)$/gm)].map((m) => m[1]);
	assert.deepEqual(stages, [
		// biome-ignore lint/suspicious/noTemplateCurlyInString: a Dockerfile variable, not a template
		"--platform=$BUILDPLATFORM ${NODE_IMAGE} AS assets",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: a Dockerfile variable, not a template
		"${NODE_IMAGE} AS build",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: a Dockerfile variable, not a template
		"${NODE_IMAGE}",
	]);
	const at = (text) => {
		const i = dockerfile.indexOf(text);
		assert.notEqual(i, -1, text);
		return i;
	};
	const build = at("AS build\n");
	assert.ok(at("RUN pnpm -r build") < build, "the packages build in assets");
	assert.ok(
		at("COPY --from=assets /src/apps/web/dist apps/web/dist\n") > build &&
			at("COPY --from=assets /src/apps/server/dist apps/server/dist\n") > build,
	);
	// The server's dependencies (some native), their notices and the deploy: for the target.
	assert.ok(
		dockerfile.lastIndexOf("RUN pnpm install --frozen-lockfile") > build,
	);
	assert.ok(at("RUN node scripts/third-party.mjs") > build);
	assert.ok(at("RUN pnpm --filter @ocicat/server deploy") > build);
});

test("release.yml builds both platforms, labeled with the commit, with an SBOM and no buildx provenance", () => {
	for (const line of [
		"context: .",
		"platforms: linux/amd64,linux/arm64",
		"push: true",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: a workflow expression, not a template
		"build-args: OCICAT_VERSION=${{ steps.meta.outputs.version }}",
		// buildx provenance carries the push event (the pusher's email) into the public image.
		"provenance: false",
		"sbom: true",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: a workflow expression, not a template
		"labels: org.opencontainers.image.revision=${{ github.sha }}",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: a workflow expression, not a template
		"tags: ${{ steps.meta.outputs.tags }}",
	])
		assert.ok(release.includes(`          ${line}\n`), line);
	// Nor in the metadata buildx prints to the run's log, public with the repository.
	assert.ok(
		release.includes("          BUILDX_METADATA_PROVENANCE: disabled\n"),
	);
	// The registry login names the organization, not the person who pushed the tag.
	assert.ok(
		// biome-ignore lint/suspicious/noTemplateCurlyInString: a workflow expression, not a template
		release.includes("          username: ${{ github.repository_owner }}\n"),
	);
	assert.ok(!release.includes("github.actor"));
	assert.ok(
		!release.includes(PRODUCT.image),
		"the image name comes from product.mjs",
	);
});

test("release.yml publishes the Release as a draft and nothing to npm (the bridge goes by hand)", () => {
	assert.match(
		release,
		/gh release create "\$GITHUB_REF_NAME" --verify-tag --draft /,
	);
	assert.doesNotMatch(
		release,
		/NPM_TOKEN|NODE_AUTH_TOKEN|npm publish|registry-url/,
	);
	// npm only makes provenance in CI: in the package it would break a publish by hand.
	const bridge = JSON.parse(read("packages/mcp-bridge/package.json"));
	assert.equal(bridge.publishConfig?.provenance, undefined);
});

test("the bridge's npm metadata is complete under its unscoped name", () => {
	const bridge = JSON.parse(read("packages/mcp-bridge/package.json"));
	// `private` stays true until the owner's first manual publish; that flip is the only change left.
	assert.equal(bridge.name, "ocicat-mcp");
	assert.deepEqual(Object.keys(bridge.bin), ["ocicat-mcp"]);
	assert.equal(bridge.publishConfig?.access, "public");
	assert.equal(bridge.engines?.node, ">=22");
	assert.equal(
		bridge.repository?.url,
		"git+https://github.com/cactusdeck/ocicat.git",
	);
	assert.equal(bridge.repository?.directory, "packages/mcp-bridge");
	assert.equal(bridge.homepage, `${PRODUCT.page}mcp/`);
	assert.deepEqual(bridge.files, ["dist"]);
	// npm adds README and LICENSE by itself: the package's page and its license text.
	assert.equal(
		read("packages/mcp-bridge/LICENSE"),
		read("LICENSE"),
		"the bridge's LICENSE is the repository's",
	);
	assert.match(read("packages/mcp-bridge/README.md"), /^# ocicat-mcp\n/);
	assert.match(read("packages/mcp-bridge/README.md"), /AGPL-3\.0-only/);
});

test("no workflow expands a value of the event inside a script", () => {
	for (const workflow of [release, ci])
		for (const [, script] of workflow.matchAll(
			/run: (\|\n(?: {10}.*\n| *\n)+|.*)/g,
		))
			assert.ok(!script.includes("${{"), script);
});

test("the docker job builds the canonical image, checks it and measures it", () => {
	const docker = job(ci, "docker");
	const at = [
		"run: docker build -t ocicat:check --build-arg OCICAT_VERSION=0.0.0-ci .\n",
		"run: pnpm check:docker --postgres\n",
		"run: pnpm check:rss --docker\n",
	].map((step) => docker.indexOf(step));
	assert.ok(
		at.every((i) => i > 0),
		String(at),
	);
	assert.deepEqual(
		at,
		[...at].sort((a, b) => a - b),
	);
});

test("core also runs on PostgreSQL 14 and 17, and the Spanish check stays", () => {
	const versions = job(ci, "postgres-versions");
	assert.match(versions, /postgres: \[14, 17\]/);
	assert.match(versions, /image: postgres:\$\{\{ matrix\.postgres \}\}/);
	assert.match(versions, /OCICAT_TEST_PG_URL: postgres:/);
	assert.deepEqual(
		[...versions.matchAll(/run: pnpm (?!install)(.+)/g)].map((m) => m[1]),
		["--filter @ocicat/core test:postgres --maxWorkers=50%"],
	);
	assert.match(job(ci, "ci"), /run: pnpm check:spanish\n/);
});

test("the image cannot be built without a version, and carries the notices", () => {
	assert.match(dockerfile, /\nARG OCICAT_VERSION\n/);
	assert.match(dockerfile, /RUN test -n "\$\{OCICAT_VERSION\}" \|\|/);
	assert.match(
		dockerfile,
		/RUN node scripts\/third-party\.mjs --web apps\/web\/dist --server apps\/server\/node_modules\n/,
	);
	assert.match(
		dockerfile,
		/COPY --from=build \/src\/THIRD-PARTY\.txt \.\/THIRD-PARTY\.txt\n/,
	);
	// The AGPL text in the image, and the label GHCR links the package to its repository by.
	assert.match(dockerfile, /\nCOPY --from=build \/src\/LICENSE \.\/LICENSE\n/);
	assert.match(
		dockerfile,
		new RegExp(
			`org\\.opencontainers\\.image\\.source="https://github\\.com/cactusdeck/${PRODUCT.slug}"`,
		),
	);
	assert.match(
		dockerfile,
		/org\.opencontainers\.image\.licenses="AGPL-3\.0-only"/,
	);
});

/** Builds written as a command line, and as the argument list a script spawns. */
const dockerBuilds = (text) => [
	...(text.match(/docker (?:buildx )?build [^\n`;)]*/g) ?? []),
	...[...text.matchAll(/\bdocker"?\s*[,(]\s*\[([^\]]*)\]/g)]
		.map(([, args]) => args)
		.filter((args) => /^\s*(?:"buildx",\s*)?"build"/.test(args)),
];

test("the guard sees every way of writing a build", () => {
	for (const text of [
		"docker build -t x .",
		"docker buildx build --platform linux/amd64 .",
		'inherit("docker", ["build", "-t", IMAGE, "."])',
		'inherit("docker", [\n\t"buildx",\n\t"build",\n\t".",\n])',
		'docker(["buildx", "build", "."])',
	])
		assert.equal(dockerBuilds(text).length, 1, text);
	assert.equal(dockerBuilds('docker(["run", "--rm", "x"])').length, 0);
});

test("every documented or scripted docker build passes the version", () => {
	const files = execFileSync(
		"git",
		["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
		{ cwd: fileURLToPath(root), encoding: "utf8" },
	)
		.split("\0")
		.filter((f) => f && !f.endsWith(".test.mjs"));
	const bare = [];
	for (const file of files) {
		let text;
		try {
			text = read(file);
		} catch {
			continue;
		}
		for (const command of dockerBuilds(text))
			if (!command.includes("OCICAT_VERSION="))
				bare.push(`${file}: ${command}`);
	}
	assert.deepEqual(bare, []);
});

test("every base image of this repository is pinned by digest", async () => {
	const broken = await releaseCheck({
		root: fileURLToPath(root),
		production: false,
	});
	assert.deepEqual(
		broken.filter((line) => line.startsWith("digests:")),
		[],
	);
});
