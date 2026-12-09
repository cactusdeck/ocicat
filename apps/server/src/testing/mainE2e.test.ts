import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The end-to-end entry trusts keys from its environment: it must never reach
// what ships. `scripts/build.mjs` makes the `dist` the image copies (and
// nothing else of the server goes into it), so that `dist`, built here into a
// temporary folder, must hold none of it, and neither the build script nor
// the Dockerfile may name the entry. The same markers are looked for in a
// build of the entry itself, so the check is known to see them.

const server = new URL("../..", import.meta.url).pathname;
const repo = join(server, "../..");
const MARKERS = [
	"OCICAT_E2E_TRUSTED_KEYS",
	"mainE2e",
	"makeTestKeys",
	"signTestLicense",
	"packTestModule",
];

let scratch = "";
let production: { name: string; text: string }[] = [];

beforeAll(() => {
	scratch = mkdtempSync(join(server, ".tmp-maine2e-"));
	const dist = join(scratch, "dist");
	execFileSync("node", ["scripts/build.mjs", join(dist, "main.js")], {
		cwd: server,
		stdio: "pipe",
	});
	production = readdirSync(dist).map((name) => ({
		name,
		text: readFileSync(join(dist, name), "utf8"),
	}));
}, 60_000);

afterAll(() => {
	if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe("the end-to-end entry stays out of what ships", () => {
	it("is nowhere in the production dist (main, cli and their maps)", () => {
		expect(production.map((f) => f.name).sort()).toEqual([
			"cli.js",
			"cli.js.map",
			"main.js",
			"main.js.map",
		]);
		for (const file of production)
			for (const marker of MARKERS)
				expect(file.text, `${marker} in ${file.name}`).not.toContain(marker);
	});

	it("is named by neither the build script nor the Dockerfile, and stays out of the image's context", () => {
		const buildScript = readFileSync(join(server, "scripts/build.mjs"), "utf8");
		const dockerfile = readFileSync(join(repo, "Dockerfile"), "utf8");
		for (const text of [buildScript, dockerfile]) {
			expect(text).not.toMatch(/mainE2e/i);
			expect(text).not.toContain("OCICAT_E2E");
		}
		const ignored = readFileSync(join(repo, ".dockerignore"), "utf8")
			.split("\n")
			.map((line) => line.trim());
		expect(ignored).toContain("e2e/.build");
	});

	it("is what the markers see when it is built (so the check above can fail)", async () => {
		const pkg = JSON.parse(
			readFileSync(join(server, "package.json"), "utf8"),
		) as { dependencies: Record<string, string> };
		const result = await build({
			entryPoints: [join(server, "src/testing/mainE2e.ts")],
			bundle: true,
			write: false,
			platform: "node",
			target: "node22",
			format: "esm",
			define: { __OCICAT_VERSION__: JSON.stringify("0.0.0") },
			external: Object.keys(pkg.dependencies).filter(
				(d) => !d.startsWith("@ocicat/"),
			),
			logLevel: "silent",
		});
		const text = result.outputFiles.map((f) => f.text).join("\n");
		expect(text).toContain("OCICAT_E2E_TRUSTED_KEYS");
		expect(text).toContain("runOcicat");
	});
});
