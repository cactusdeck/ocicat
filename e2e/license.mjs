// What e2e/license.spec.ts needs, made by e2e/run.mjs for each run (and by nothing that ships):
// - e2e/.build/mainE2e.js: the server entry of apps/server/src/testing/mainE2e.ts, bundled as
//   scripts/build.mjs bundles main.ts, beside a link to the server's node_modules (its externals
//   resolve there). It trusts the keys of OCICAT_E2E_TRUSTED_KEYS. `buildE2eEntry()` builds it
//   alone, for a run that brings a module and keys of its own.
// - The sample module of e2e/fixtures/sample-module, compiled (one ESM per side, no bare
//   imports) and signed once per version, and a license key: in a temporary folder of this
//   machine (0700, files 0600), removed by `cleanup()`.
// The two Ed25519 pairs are made in memory here and never leave this process: what is handed on
// is their public halves (OCICAT_E2E_TRUSTED_KEYS) and what they signed (OCICAT_E2E_LICENSE_DIR).
// Nothing here prints a key.
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const server = join(root, "apps/server");
const fixture = join(root, "e2e/fixtures/sample-module");
/** Where the e2e entry is compiled (git-ignored and out of the image's context). */
export const BUILD_DIR = join(root, "e2e/.build");
export const E2E_ENTRY = join(BUILD_DIR, "mainE2e.js");
/** The versions of the sample module the spec uploads. */
export const SAMPLE_VERSIONS = ["1.0.0", "1.1.0"];
/** The sample module's file of `version` in OCICAT_E2E_LICENSE_DIR. */
export const moduleFileName = (version) => `sample-${version}.ocicatmod`;
export const LICENSE_FILE = "license.txt";

const pkg = JSON.parse(readFileSync(join(server, "package.json"), "utf8"));
const external = Object.keys(pkg.dependencies).filter(
	(d) => !d.startsWith("@ocicat/"),
);
/** The Ocicat a manifest is for: major.minor of the server that runs. */
const ocicatLine = pkg.version.split(".").slice(0, 2).join(".");

// esbuild as the server has it (the repository root does not depend on it).
async function esbuild() {
	const resolved = createRequire(join(server, "package.json")).resolve(
		"esbuild",
	);
	const mod = await import(pathToFileURL(resolved).href);
	return mod.build ? mod : mod.default;
}

/** The test signers of apps/server/src/license/testing.ts, bundled in memory and imported from it. */
async function signers(build) {
	const result = await build({
		entryPoints: [join(server, "src/license/testing.ts")],
		bundle: true,
		write: false,
		platform: "node",
		target: "node22",
		format: "esm",
		logLevel: "silent",
	});
	const code = Buffer.from(result.outputFiles[0].contents).toString("base64");
	return import(`data:text/javascript;base64,${code}`);
}

/** `react` and `react/jsx-runtime` of the chunk point at the module's own host files. */
const hostLibraries = {
	name: "host-libraries",
	setup(b) {
		const targets = {
			react: join(fixture, "web/host-react.ts"),
			"react/jsx-runtime": join(fixture, "web/host-jsx.ts"),
		};
		b.onResolve({ filter: /^react(\/jsx-runtime)?$/ }, (args) => ({
			path: targets[args.path],
		}));
	},
};

async function compiled(build, options) {
	const result = await build({
		bundle: true,
		write: false,
		format: "esm",
		target: "es2022",
		logLevel: "silent",
		...options,
	});
	return Buffer.from(result.outputFiles[0].contents).toString("utf8");
}

/** The e2e entry, bundled into e2e/.build/ with what it needs to resolve its externals. */
async function buildEntry(build) {
	mkdirSync(BUILD_DIR, { recursive: true });
	await build({
		entryPoints: [join(server, "src/testing/mainE2e.ts")],
		outfile: E2E_ENTRY,
		bundle: true,
		platform: "node",
		target: "node22",
		format: "esm",
		define: { __OCICAT_VERSION__: JSON.stringify(pkg.version) },
		external,
		logLevel: "silent",
	});
	// An ES module, as the server's own package says of dist/.
	writeFileSync(join(BUILD_DIR, "package.json"), '{ "type": "module" }\n');
	const modules = join(BUILD_DIR, "node_modules");
	if (!existsSync(modules))
		symlinkSync("../../apps/server/node_modules", modules, "dir");
}

/**
 * Builds the e2e entry alone (e2e/.build/mainE2e.js, git-ignored), for a run that brings its own
 * module and keys: `e2e/serve.mjs --entry` takes it, and OCICAT_E2E_TRUSTED_KEYS says whose
 * signatures it accepts.
 */
export async function buildE2eEntry() {
	const { build } = await esbuild();
	await buildEntry(build);
	return { entry: E2E_ENTRY };
}

/**
 * Builds the entry, the module of each version and a license key; returns the environment the
 * spec and its servers read, and `cleanup()`, which removes the signed files.
 */
export async function prepareLicenseRun({ versions = SAMPLE_VERSIONS } = {}) {
	const { build } = await esbuild();
	await buildEntry(build);
	const { makeTestKeys, packTestModule, signTestLicense } =
		await signers(build);
	const web = await compiled(build, {
		entryPoints: [join(fixture, "web/main.tsx")],
		platform: "browser",
		jsx: "automatic",
		plugins: [hostLibraries],
	});
	const servers = [];
	for (const version of versions)
		servers.push(
			await compiled(build, {
				entryPoints: [join(fixture, "server.ts")],
				platform: "node",
				define: { __SAMPLE_VERSION__: JSON.stringify(version) },
			}),
		);
	// From here to the return nothing waits: a signal is handled before the folder exists or
	// once the caller holds `cleanup()`, never in between (see e2e/run.mjs).
	const keys = makeTestKeys();
	const dir = mkdtempSync(join(tmpdir(), "ocicat-e2e-license-"));
	chmodSync(dir, 0o700);
	const write = (name, bytes) =>
		writeFileSync(join(dir, name), bytes, { mode: 0o600 });
	try {
		for (const [i, version] of versions.entries())
			write(
				moduleFileName(version),
				packTestModule(keys.module, {
					files: { "server.mjs": servers[i], "web/main.js": web },
					manifest: {
						id: "sample",
						version,
						ocicat: ocicatLine,
						publishedAt: "2026-11-01",
						web: "web/main.js",
					},
				}),
			);
		write(
			LICENSE_FILE,
			signTestLicense(keys.license, {
				id: "lic-e2e",
				buyer: "Test team",
				updatesUntil: "2099-12-31",
			}),
		);
	} catch (error) {
		rmSync(dir, { recursive: true, force: true });
		throw error;
	}
	return {
		env: {
			OCICAT_E2E_TRUSTED_KEYS: JSON.stringify(keys.trusted),
			OCICAT_E2E_LICENSE_DIR: dir,
		},
		cleanup: () => rmSync(dir, { recursive: true, force: true }),
	};
}
