import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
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
import { PINNED } from "./third-party-pinned.mjs";

const script = fileURLToPath(new URL("./third-party.mjs", import.meta.url));

const temps = [];
after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function write(root, name, content) {
	mkdirSync(dirname(join(root, name)), { recursive: true });
	writeFileSync(
		join(root, name),
		typeof content === "string" ? content : JSON.stringify(content),
	);
}

/**
 * A repository with `web/` and `server/`, each with its node_modules. `web` and `server` are
 * maps of package name to `{ manifest, files }`; every one is a direct dependency.
 */
function fixture({ web = {}, server = {} }) {
	const root = mkdtempSync(join(tmpdir(), "third-party-"));
	temps.push(root);
	for (const [side, packages] of Object.entries({ web, server })) {
		const dependencies = {};
		for (const [name, { manifest = {}, files = {} }] of Object.entries(
			packages,
		)) {
			dependencies[name] = "*";
			write(root, `${side}/node_modules/${name}/package.json`, {
				name,
				version: "1.0.0",
				...manifest,
			});
			for (const [file, text] of Object.entries(files))
				write(root, `${side}/node_modules/${name}/${file}`, text);
		}
		write(root, `${side}/package.json`, { name: side, dependencies });
		mkdirSync(join(root, side, "node_modules"), { recursive: true });
	}
	mkdirSync(join(root, "web/dist"), { recursive: true });
	return root;
}

const mit = (who = "A") => ({
	manifest: { license: "MIT" },
	files: { LICENSE: `MIT text of ${who}\n` },
});

function run(root, extra = []) {
	const r = spawnSync(
		process.execPath,
		[script, ...extra, "--web", "web/dist", "--server", "server/node_modules"],
		{ cwd: root, encoding: "utf8" },
	);
	return { code: r.status, err: r.stderr };
}
const web = (root) =>
	readFileSync(join(root, "web/dist/THIRD-PARTY.txt"), "utf8");
const server = (root) => readFileSync(join(root, "THIRD-PARTY.txt"), "utf8");

test("all with text: name, version, license and text of each, sorted, per side", () => {
	const root = fixture({
		web: { zeta: mit("zeta"), alpha: mit("alpha"), "@s/beta": mit("beta") },
		server: { gamma: mit("gamma") },
	});
	const r = run(root);
	assert.equal(r.code, 0, r.err);
	const headings = web(root).match(/^\S+ 1\.0\.0 \(MIT\)$/gm);
	assert.deepEqual(headings, [
		"@s/beta 1.0.0 (MIT)",
		"alpha 1.0.0 (MIT)",
		"zeta 1.0.0 (MIT)",
	]);
	assert.match(web(root), /MIT text of alpha/);
	assert.match(server(root), /gamma 1\.0\.0 \(MIT\)[\s\S]*MIT text of gamma/);
	assert.ok(!server(root).includes("alpha"));
});

test("pnpm's `--` is accepted", () => {
	const root = fixture({ web: { a: mit() } });
	assert.equal(run(root, ["--"]).code, 0);
});

for (const [what, entry, reason] of [
	[
		"a GPL-3.0 package",
		{ manifest: { license: "GPL-3.0-only" }, files: { LICENSE: "x" } },
		/GPL-3\.0-only/,
	],
	["one with no license", { files: { LICENSE: "x" } }, /no license/],
	[
		"an MIT one with no license file",
		{ manifest: { license: "MIT" } },
		/no license text/,
	],
	[
		"an AND with one side not allowed",
		{
			manifest: { license: "(MIT AND GPL-2.0-only)" },
			files: { LICENSE: "x" },
		},
		/GPL-2\.0-only/,
	],
])
	test(`${what} fails, named, and nothing is written`, () => {
		const root = fixture({ web: { ok: mit() }, server: { bad: entry } });
		const r = run(root);
		assert.equal(r.code, 1);
		assert.match(r.err, /bad@1\.0\.0/);
		assert.match(r.err, reason);
		assert.equal(existsSync(join(root, "THIRD-PARTY.txt")), false);
		assert.equal(existsSync(join(root, "web/dist/THIRD-PARTY.txt")), false);
	});

for (const [expression, passes] of [
	["(GPL-3.0-only AND (MIT OR ISC))", false],
	["(MIT OR ISC) AND GPL-3.0-only", false],
	["(MIT OR (GPL-3.0-only AND ISC))", true],
	["MIT AND (GPL-3.0-only OR ISC)", true],
	["GPL-3.0-only OR MIT AND ISC", true],
	["Apache-2.0 WITH LLVM-exception", false],
	["(MIT OR ISC", false],
	["MIT ISC", false],
])
	test(`SPDX: ${expression} ${passes ? "passes" : "fails"}`, () => {
		const root = fixture({
			web: {
				a: { manifest: { license: expression }, files: { LICENSE: "x" } },
			},
		});
		assert.equal(run(root).code, passes ? 0 : 1);
	});

test("OFL-1.1, MIT-0, Unlicense and an OR with one allowed side pass", () => {
	const of = (license) => ({
		manifest: { license },
		files: { LICENSE: license },
	});
	const root = fixture({
		web: {
			font: of("OFL-1.1"),
			zero: of("MIT-0"),
			free: of("Unlicense"),
			either: of("(GPL-3.0-only OR Apache-2.0)"),
		},
	});
	const r = run(root);
	assert.equal(r.code, 0, r.err);
});

test("every license and notice file goes in", () => {
	const root = fixture({
		web: {
			dual: {
				manifest: { license: "Apache-2.0" },
				files: {
					"LICENSE.md": "first text\r\n",
					"LICENSE-MPL": "second text",
					NOTICE: "the notice",
					"license.js": "not a text",
				},
			},
		},
	});
	assert.equal(run(root).code, 0);
	for (const text of ["first text", "second text", "the notice"])
		assert.ok(web(root).includes(text), text);
	assert.ok(!web(root).includes("not a text"));
	assert.ok(!web(root).includes("\r"));
});

test("a package with no file passes when it is pinned at that version, and fails at another", () => {
	const [name, pin] = Object.entries(PINNED)[0];
	const at = (version) =>
		fixture({
			server: { [name]: { manifest: { version, license: pin.license } } },
		});
	const same = at(pin.version);
	const r = run(same);
	assert.equal(r.code, 0, r.err);
	assert.ok(server(same).includes(pin.copyright));
	const other = at("999.0.0");
	const refused = run(other);
	assert.equal(refused.code, 1);
	assert.match(refused.err, /pinned for/);
});

test("a pin does not cover a package that changed its license", () => {
	const [name, pin] = Object.entries(PINNED)[0];
	const root = fixture({
		server: {
			[name]: { manifest: { version: pin.version, license: "ISC" } },
		},
	});
	assert.equal(run(root).code, 1);
});

// The pnpm layout: a dependency's own dependencies sit beside its real folder, a workspace
// package is a link to a folder outside node_modules, and dev and optional-peer
// dependencies do not ship.
test("walks what ships: transitive, through workspace links, not dev or optional peers", () => {
	const root = fixture({});
	const store = "server/node_modules/.pnpm/a@1.0.0/node_modules";
	const pkg = (dir, name, more = {}) => {
		write(root, `${dir}/package.json`, {
			name,
			version: "1.0.0",
			license: "MIT",
			...more,
		});
		write(root, `${dir}/LICENSE`, `text of ${name}`);
	};
	pkg(`${store}/a`, "a", {
		dependencies: { child: "1" },
		optionalDependencies: { "not-on-this-platform": "1" },
		peerDependencies: { "optional-peer": "1" },
		peerDependenciesMeta: { "optional-peer": { optional: true } },
	});
	pkg(`${store}/child`, "child");
	pkg(`${store}/optional-peer`, "optional-peer");
	write(root, "packages/own/package.json", {
		name: "own",
		version: "1.0.0",
		dependencies: { inner: "1" },
		devDependencies: { tool: "1" },
	});
	pkg("packages/own/node_modules/inner", "inner");
	pkg("packages/own/node_modules/tool", "tool");
	symlinkSync(join(root, store, "a"), join(root, "server/node_modules/a"));
	symlinkSync(
		join(root, "packages/own"),
		join(root, "server/node_modules/own"),
	);
	write(root, "server/package.json", {
		dependencies: { a: "1", own: "workspace:*" },
	});
	const r = run(root);
	assert.equal(r.code, 0, r.err);
	assert.deepEqual(server(root).match(/^\S+ 1\.0\.0 \(MIT\)$/gm), [
		"a 1.0.0 (MIT)",
		"child 1.0.0 (MIT)",
		"inner 1.0.0 (MIT)",
	]);
});

test("a dependency that is not installed fails instead of being left out", () => {
	const root = fixture({});
	write(root, "web/package.json", { dependencies: { ghost: "1" } });
	const r = run(root);
	assert.equal(r.code, 1);
	assert.match(r.err, /ghost/);
});
