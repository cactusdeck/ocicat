// Bundles the server into dist/main.js and the `pulso` command line into
// dist/cli.js (beside main.js; `node scripts/build.mjs <main outfile>`).
// Workspace packages (@cactusdeck/*) and their pure-JS deps (zod) are inlined,
// so plain `node dist/main.js` needs no build step in core/shared. The
// server's own runtime dependencies stay external (they are installed next to
// it and some are native).
import { chmodSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { build } from "esbuild";

const pkg = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
const external = Object.keys(pkg.dependencies).filter(
	(d) => !d.startsWith("@cactusdeck/"),
);

const outfile = process.argv[2] ?? "dist/main.js";
const common = {
	define: { __PULSO_VERSION__: JSON.stringify(pkg.version) },
	bundle: true,
	platform: "node",
	target: "node22",
	format: "esm",
	sourcemap: true,
	external,
	logLevel: "info",
};

await build({ ...common, entryPoints: ["src/main.ts"], outfile });

// Linked as /usr/local/bin/pulso in the image: a shebang and the executable bit.
const cli = join(dirname(outfile), "cli.js");
await build({
	...common,
	entryPoints: ["src/cli.ts"],
	outfile: cli,
	banner: { js: "#!/usr/bin/env node" },
});
chmodSync(cli, 0o755);
