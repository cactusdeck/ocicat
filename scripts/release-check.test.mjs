import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PRODUCT } from "./product.mjs";
import { identityHash } from "./release-check.mjs";

const script = fileURLToPath(new URL("./release-check.mjs", import.meta.url));
const realKeys = readFileSync(
	new URL("../apps/server/src/license/keys.ts", import.meta.url),
	"utf8",
);

// Built at run time: this file must not hold what the rules look for.
const PRIVATE_NAME = [PRODUCT.slug, "pro"].join("-");
const DIGEST = `@sha256:${"a".repeat(64)}`;
const RULES = "-".repeat(5);
const pemHeader = `${RULES}BEGIN ${"PRIVATE"} KEY${RULES}`;
const pemFooter = `${RULES}END ${"PRIVATE"} KEY${RULES}`;
const throwaway = () => generateKeyPairSync("ed25519");
const pemBody = () =>
	throwaway()
		.privateKey.export({ format: "der", type: "pkcs8" })
		.toString("base64");

const PACKAGES = [
	"package.json",
	"apps/server/package.json",
	"apps/web/package.json",
	"packages/core/package.json",
	"packages/shared/package.json",
	"packages/mcp-bridge/package.json",
	"apps/demo/package.json",
];

const temps = [];
after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

const IDENTITY = "Release Test <release@example.com>";
/** The personal identity of these tests: what release-identities.json denies, hashed. */
const PERSONAL = { name: "Personal Person", mail: "personal@example.org" };
const identitiesFile = (denied) =>
	`${JSON.stringify({ denied }, null, "\t")}\n`;
const DENIED = [identityHash("personal person"), identityHash(PERSONAL.mail)];

const git = (dir, args, identity = IDENTITY) => {
	const [, name, email] = identity.match(/^(.*) <(.*)>$/);
	return execFileSync("git", args, {
		cwd: dir,
		stdio: "pipe",
		env: {
			...process.env,
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_AUTHOR_NAME: name,
			GIT_AUTHOR_EMAIL: email,
			GIT_COMMITTER_NAME: name,
			GIT_COMMITTER_EMAIL: email,
		},
	});
};

function write(dir, name, content) {
	mkdirSync(dirname(join(dir, name)), { recursive: true });
	writeFileSync(join(dir, name), content);
}

function commit(dir, message = "chore: change", identity) {
	git(dir, ["add", "-A"], identity);
	git(dir, ["commit", "-q", "--allow-empty", "-m", message], identity);
}

/** keys.ts as it is in the repository, with these lists in TRUSTED_KEYS. */
function keysWith({ license = [], module = [] }) {
	const list = (entries) => `Object.freeze(${JSON.stringify(entries)})`;
	const block =
		/export const TRUSTED_KEYS: TrustedKeys = Object\.freeze\(\{[\s\S]*?\n\}\);/;
	assert.match(realKeys, block);
	return realKeys.replace(
		block,
		`export const TRUSTED_KEYS: TrustedKeys = Object.freeze({\n\tlicense: ${list(license)},\n\tmodule: ${list(module)},\n});`,
	);
}

async function trustedEntry() {
	const { kidOf } = await import(
		new URL("../apps/server/src/license/keys.ts", import.meta.url)
	);
	const publicKey = throwaway().publicKey.export({ format: "jwk" }).x;
	return { kid: kidOf(publicKey), publicKey };
}

/** A repository that passes every rule in candidate mode. */
function makeRepo({ version = "1.0.0-rc.1", keys, files = {} } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "release-check-"));
	temps.push(dir);
	git(dir, ["init", "-q", "-b", "main"]);
	for (const name of PACKAGES)
		write(
			dir,
			name,
			JSON.stringify(
				{
					version,
					...(name.startsWith("apps/server") && { type: "module" }),
				},
				null,
				"\t",
			),
		);
	const all = {
		"CHANGELOG.md": `# Changelog\n\n## ${version}\n\n- First.\n`,
		"README.md": "# Boards\n",
		"docs/install/README.md": "Run the published image.\n",
		"apps/server/src/license/keys.ts": keys ?? keysWith({}),
		Dockerfile: `ARG NODE_IMAGE=node:22${DIGEST}\nFROM \${NODE_IMAGE} AS build\nFROM build AS again\nFROM \${NODE_IMAGE}\n`,
		"deploy/docker-compose.yml": `services:\n  app:\n    image: \${OCICAT_IMAGE:-${PRODUCT.image}:latest}\n  caddy:\n    image: caddy:2${DIGEST}\n`,
		"scripts/release-identities.json": identitiesFile(DENIED),
		...files,
	};
	for (const [name, content] of Object.entries(all)) write(dir, name, content);
	commit(dir);
	return dir;
}

function run(dir, args = [], env = {}) {
	const r = spawnSync(process.execPath, [script, "--root", dir, ...args], {
		encoding: "utf8",
		env: { ...process.env, CI: "", ...env },
	});
	return {
		code: r.status,
		out: r.stdout,
		err: r.stderr,
		broken: r.stderr.split("\n").filter(Boolean),
		rules: [
			...new Set(
				r.stderr
					.split("\n")
					.filter(Boolean)
					.map((l) => l.split(":")[0]),
			),
		],
	};
}

test("a clean candidate passes and only informs about identities", () => {
	const r = run(makeRepo());
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(r.broken, []);
	assert.match(r.out, /identities: .*Release Test <release@example\.com>/);
});

test("a clean 1.0.0 with trusted keys passes with --production", async () => {
	const keys = keysWith({
		license: [await trustedEntry()],
		module: [await trustedEntry()],
	});
	const r = run(makeRepo({ version: "1.0.0", keys }), ["--production"]);
	assert.equal(r.code, 0, r.err);
});

test("versions: one package with another version fails, named", () => {
	const dir = makeRepo();
	write(dir, "apps/web/package.json", '{"version":"1.0.0-rc.2"}');
	commit(dir);
	const r = run(dir);
	assert.equal(r.code, 1);
	assert.deepEqual(r.rules, ["versions"]);
	assert.match(r.err, /apps\/web\/package\.json/);
});

test("versions: the changelog needs a heading for exactly that version", () => {
	const dir = makeRepo({
		files: { "CHANGELOG.md": "## 1.0.0-rc.10\n\n- Later.\n" },
	});
	const r = run(dir);
	assert.deepEqual(r.rules, ["versions"]);
	assert.match(r.err, /CHANGELOG\.md/);
});

test("versions: a candidate needs -rc.N and a release forbids it", async () => {
	const plain = run(makeRepo({ version: "1.0.0" }));
	assert.deepEqual(plain.rules, ["versions"]);
	assert.match(plain.err, /rc/);

	const keys = keysWith({
		license: [await trustedEntry()],
		module: [await trustedEntry()],
	});
	const production = run(makeRepo({ keys }), ["--production"]);
	assert.deepEqual(production.rules, ["versions"]);
});

test("trusted_keys: empty lists pass as a candidate and fail with --production", () => {
	const dir = makeRepo({ version: "1.0.0" });
	const r = run(dir, ["--production"]);
	assert.equal(r.code, 1);
	assert.deepEqual(r.rules, ["trusted_keys"]);
	assert.match(r.err, /license/);
	assert.match(r.err, /module/);
});

test("trusted_keys: a kid that is not its public key's fails with --production", async () => {
	const keys = keysWith({
		license: [{ ...(await trustedEntry()), kid: "A".repeat(16) }],
		module: [await trustedEntry()],
	});
	const r = run(makeRepo({ version: "1.0.0", keys }), ["--production"]);
	assert.deepEqual(r.rules, ["trusted_keys"]);
	assert.match(r.err, /license/);
});

for (const [name, file, phrase] of [
	["a guide", "docs/install/platforms.md", "while it is NOT PUBLISHED YET"],
	["a README", "README.es.md", "Nothing is released yet."],
	["the status line", "README.md", "Status: under construction."],
	["the installer", "deploy/install.sh", "the image is not published"],
	[
		"a Spanish guide",
		"docs/es/install/README.md",
		"Todavía no está publicada.",
	],
	["a Spanish guide (while)", "docs/es/a.md", "mientras no esté publicada"],
	["a Spanish guide (none)", "docs/es/b.md", "No hay ninguna publicada."],
])
	test(`docs_unreleased: ${name} that says it is not released fails`, () => {
		const r = run(makeRepo({ files: { [file]: `# T\n\n${phrase}\n` } }));
		assert.deepEqual(r.rules, ["docs_unreleased"]);
		assert.ok(r.err.includes(`${file}:3`), r.err);
	});

for (const [name, files] of [
	["a FROM by tag", { Dockerfile: "FROM node:22 AS build\n" }],
	[
		"a FROM through an ARG by tag",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: a Dockerfile or compose variable, not a template
		{ Dockerfile: "ARG BASE=node:22\nFROM ${BASE}\n" },
	],
	[
		"a compose image by tag",
		{
			"deploy/docker-compose.x.yml":
				"services:\n  db:\n    image: postgres:16\n",
		},
	],
	[
		"a default in a compose variable by tag",
		{
			"deploy/docker-compose.x.yml":
				// biome-ignore lint/suspicious/noTemplateCurlyInString: a Dockerfile or compose variable, not a template
				"services:\n  db:\n    image: ${DB:-postgres:16}\n",
		},
	],
	[
		"an image that only starts like the product's",
		{
			"deploy/docker-compose.x.yml": `services:\n  x:\n    image: ${PRODUCT.image}-other:1\n`,
		},
	],
])
	test(`digests: ${name} fails`, () => {
		const r = run(makeRepo({ files }));
		assert.deepEqual(r.rules, ["digests"]);
		assert.equal(r.broken.length, 1, r.err);
	});

test("history_private: a private name added and later removed still fails", () => {
	const dir = makeRepo();
	write(dir, "src/a.ts", `import x from "${PRIVATE_NAME}";\n`);
	commit(dir);
	rmSync(join(dir, "src/a.ts"));
	commit(dir);
	const r = run(dir);
	assert.equal(r.code, 1);
	assert.deepEqual(r.rules, ["history_private"]);
	assert.match(r.err, /src\/a\.ts/);
	assert.ok(!r.err.includes(PRIVATE_NAME), "the match itself is not printed");
});

test("history_private: a commit on another branch and a commit message count", () => {
	const side = makeRepo();
	git(side, ["checkout", "-q", "-b", "side"]);
	write(side, "n.md", `${PRIVATE_NAME}\n`);
	commit(side);
	git(side, ["checkout", "-q", "main"]);
	assert.deepEqual(run(side).rules, ["history_private"]);

	const message = makeRepo();
	commit(message, `chore: sync with ${PRIVATE_NAME}`);
	assert.deepEqual(run(message).rules, ["history_private"]);
});

test("history_private: the paths the tree check skips are skipped in the history too", () => {
	const dir = makeRepo({
		files: {
			"scripts/check-no-private.mjs": `const WORDS = "${PRIVATE_NAME}";\n`,
			"pnpm-lock.yaml": `${PRIVATE_NAME}\n`,
		},
	});
	const r = run(dir);
	assert.equal(r.code, 0, r.err);
});

const body = (n) => "Ab1".repeat(20).slice(0, n);
for (const [kind, secret] of [
	["a webhook secret", () => `whsec_${body(32)}`],
	["a GitHub token", () => `ghp_${body(36)}`],
	["a fine-grained GitHub token", () => `github_pat_${body(40)}`],
	["an npm token", () => `npm_${body(36)}`],
	["a live payment key", () => `sk_live_${body(30)}`],
	["an AWS key id", () => `AKIA${"Q7".repeat(8)}`],
	["a GitHub app token", () => `ghs_${body(36)}`],
	["a GitHub OAuth token", () => `gho_${body(36)}`],
	["a Polar organization token", () => `polar_oat_${body(40)}`],
	["a Google client secret", () => `GOCSPX-${body(28)}`],
	[
		"a PEM escaped twice, as JSON inside JSON",
		() => `{"c":"{\\\\"k\\\\":\\\\"${pemHeader}\\\\n${pemBody()}\\\\n"}`,
	],
	["a private PEM", () => `${pemHeader}\n${pemBody()}\n${pemFooter}`],
	[
		"a PEM split into joined strings",
		() => `"${pemHeader}\\n" +\n\t"${pemBody()}\\n" +`,
	],
	["a PEM inside a string", () => `const k = "${pemHeader}\\n${pemBody()}";`],
])
	test(`history_secrets: ${kind} added and removed fails without printing it`, () => {
		const value = secret();
		const dir = makeRepo();
		write(dir, "config/x.txt", `${value}\n`);
		commit(dir);
		rmSync(join(dir, "config/x.txt"));
		commit(dir);
		const r = run(dir);
		assert.equal(r.code, 1);
		assert.deepEqual(r.rules, ["history_secrets"]);
		assert.match(r.err, /config\/x\.txt/);
		const shown = r.out + r.err;
		for (const part of value.split(/\n|\\n|"/).filter((p) => p.length > 20))
			assert.equal(
				shown.includes(part) && !part.startsWith(RULES),
				false,
				"a secret was printed",
			);
	});

test("history_secrets: bare prefixes and a PEM header with no body pass", () => {
	const dir = makeRepo({
		files: {
			"src/prefixes.ts": [
				'const PREFIX = "whsec_";',
				'const sample = "whsec_abc123";',
				"process.env.npm_config_user_agent;",
				'const t = "ghp_… github_pat_ sk_live_ AKIA";',
				`if (text.includes("${pemHeader}")) refuse();`,
				`${pemHeader} is the first line of a private key file and nothing more`,
				"which we never accept however it is that you send it to us here",
				"",
			].join("\n"),
		},
	});
	const r = run(dir);
	assert.equal(r.code, 0, r.err);
});

test("history rules fail on a shallow clone instead of passing on part of the history", () => {
	const origin = makeRepo();
	commit(origin);
	const dir = mkdtempSync(join(tmpdir(), "release-check-shallow-"));
	temps.push(dir);
	execFileSync("git", ["clone", "-q", "--depth", "1", `file://${origin}`, dir]);
	const r = run(dir);
	assert.equal(r.code, 1);
	assert.match(r.err, /history_private: .*shallow/);
	assert.match(r.err, /history_secrets: .*shallow/);
});

test("identities: a candidate only counts them, mail masked in CI", () => {
	const dir = makeRepo();
	commit(dir, "chore: two", "Another One <another@example.org>");
	commit(dir, "chore: three", "Another One <another@example.org>");
	const local = run(dir);
	assert.equal(local.code, 0, local.err);
	assert.match(
		local.out,
		/Another One <another@example\.org>: 2 authored, 2 committed/,
	);
	const ci = run(dir, [], { CI: "true" });
	assert.equal(ci.code, 0);
	assert.ok(!ci.out.includes("another@example.org"));
	assert.ok(!ci.out.includes("release@example.com"));
	assert.match(ci.out, /Another One <\*\*\*>: 2 authored/);
});

async function productionRepo() {
	const keys = keysWith({
		license: [await trustedEntry()],
		module: [await trustedEntry()],
	});
	return makeRepo({ version: "1.0.0", keys });
}

test("identities: with --production no personal identity on main (by name or by mail), never named", async () => {
	for (const who of [
		`${PERSONAL.name} <someone@example.net>`,
		`Another Name <${PERSONAL.mail.toUpperCase()}>`,
	]) {
		const dir = await productionRepo();
		commit(dir, "chore: two", who);
		const r = run(dir, ["--production"]);
		assert.equal(r.code, 1, who);
		assert.deepEqual(r.rules, ["identities"]);
		assert.match(
			r.err,
			/a personal identity of scripts\/release-identities\.json is on what is released \(1 authored, 1 committed\)/,
		);
		assert.ok(
			!r.err.includes("personal@example.org") &&
				!r.err.includes("Personal Person"),
		);
	}
	// Anyone else (a contributor, a bot) is fine.
	const dir = await productionRepo();
	commit(dir, "chore: contributor", "A Contributor <contrib@example.net>");
	commit(dir, "chore: web merge", "GitHub <noreply@github.com>");
	assert.equal(run(dir, ["--production"]).code, 0);
});

test("identities: a committer alone that is personal fails too", async () => {
	const dir = await productionRepo();
	write(dir, "x.txt", "x");
	git(dir, ["add", "-A"]);
	execFileSync("git", ["commit", "-q", "-m", "chore: x"], {
		cwd: dir,
		stdio: "pipe",
		env: {
			...process.env,
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_AUTHOR_NAME: "Release Test",
			GIT_AUTHOR_EMAIL: "release@example.com",
			GIT_COMMITTER_NAME: PERSONAL.name,
			GIT_COMMITTER_EMAIL: PERSONAL.mail,
		},
	});
	const r = run(dir, ["--production"]);
	assert.deepEqual(r.rules, ["identities"]);
	assert.match(r.err, /\(0 authored, 1 committed\)/);
});

test("identities: only what is released is judged: a side branch is not, a tag on it is", async () => {
	const dir = await productionRepo();
	git(dir, ["checkout", "-q", "-b", "cla-signatures"]);
	commit(dir, "chore: signatures", `${PERSONAL.name} <${PERSONAL.mail}>`);
	git(dir, ["checkout", "-q", "main"]);
	assert.equal(run(dir, ["--production"]).code, 0);
	git(dir, ["tag", "side", "cla-signatures"]);
	assert.deepEqual(run(dir, ["--production"]).rules, ["identities"]);
});

test("identities: the tagger of an annotated tag is checked too", async () => {
	const dir = await productionRepo();
	git(
		dir,
		["tag", "-a", "v1.0.0", "-m", "Release"],
		`${PERSONAL.name} <${PERSONAL.mail}>`,
	);
	const r = run(dir, ["--production"]);
	assert.deepEqual(r.rules, ["identities"]);
	assert.match(r.err, /\(0 authored, 0 committed, 1 tagged\)/);
	// A lightweight tag carries no identity.
	const light = await productionRepo();
	git(light, ["tag", "v1.0.0"], `${PERSONAL.name} <${PERSONAL.mail}>`);
	assert.equal(run(light, ["--production"]).code, 0);
});

test("identities: --production without a readable list fails", async () => {
	for (const content of [
		null,
		"not json",
		identitiesFile([]),
		identitiesFile(["Personal Person"]),
	]) {
		const dir = await productionRepo();
		if (content === null) rmSync(join(dir, "scripts/release-identities.json"));
		else write(dir, "scripts/release-identities.json", content);
		commit(dir, "chore: list");
		const r = run(dir, ["--production"]);
		assert.deepEqual(r.rules, ["identities"], String(content));
		assert.match(r.err, /release-identities\.json cannot be read/);
	}
});

test("a name is hashed lowercase and without accents", () => {
	assert.equal(identityHash(" Ångström "), identityHash("angstrom"));
});

test("the repository's list names nobody: hashes only", () => {
	const file = JSON.parse(
		readFileSync(new URL("./release-identities.json", import.meta.url), "utf8"),
	);
	assert.ok(file.denied.length >= 2);
	for (const hash of file.denied) assert.match(hash, /^[0-9a-f]{64}$/);
	assert.deepEqual(Object.keys(file).sort(), ["about", "denied"]);
});

// macOS's /tmp is a link: a gate that does nothing through one would read as green.
test("run through a linked path it still checks, and still fails", () => {
	const links = mkdtempSync(join(tmpdir(), "release-check-link-"));
	temps.push(links);
	const linked = join(links, "scripts");
	symlinkSync(dirname(script), linked);
	const r = spawnSync(
		process.execPath,
		[
			join(linked, "release-check.mjs"),
			"--root",
			makeRepo({ version: "1.0.0" }),
		],
		{ encoding: "utf8" },
	);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /^versions: /m);
});

test("digests: a syntax frontend by tag fails", () => {
	const r = run(
		makeRepo({
			files: {
				Dockerfile: `# syntax=docker/dockerfile:1\nFROM node:22${DIGEST}\n`,
			},
		}),
	);
	assert.deepEqual(r.rules, ["digests"]);
	assert.match(r.err, /Dockerfile:1 /);
});

test("history_private: the name of a binary file and an annotated tag count", () => {
	const binary = makeRepo();
	write(binary, `assets/${PRIVATE_NAME}.png`, Buffer.from([0, 1, 2, 0, 255]));
	commit(binary);
	const named = run(binary);
	assert.deepEqual(named.rules, ["history_private"]);
	assert.ok(!named.err.includes(PRIVATE_NAME));

	const tagged = makeRepo();
	git(tagged, ["tag", "-a", "v0", "-m", `notes\n\nfrom ${PRIVATE_NAME}`]);
	const r = run(tagged);
	assert.deepEqual(r.rules, ["history_private"]);
	assert.match(r.err, /tag v0/);
});

test("history rules see the first commit whatever git's log.showRoot says", () => {
	const dir = makeRepo({ files: { "a.md": `${PRIVATE_NAME}\n` } });
	git(dir, ["config", "log.showRoot", "false"]);
	assert.deepEqual(run(dir).rules, ["history_private"]);
});

test("an unknown option is refused", () => {
	const r = run(makeRepo(), ["--prodution"]);
	assert.notEqual(r.code, 0);
	assert.match(r.err, /--prodution/);
});
