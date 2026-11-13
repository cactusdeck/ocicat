// Bundles the server into dist/main.js. Workspace packages (@cactusdeck/*) and
// their pure-JS deps (zod) are inlined, so plain `node dist/main.js` needs no
// build step in core/shared. The server's own runtime dependencies stay
// external (they are installed next to it and some are native).
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const pkg = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
const external = Object.keys(pkg.dependencies).filter(
	(d) => !d.startsWith("@cactusdeck/"),
);

await build({
	entryPoints: ["src/main.ts"],
	outfile: "dist/main.js",
	bundle: true,
	platform: "node",
	target: "node22",
	format: "esm",
	sourcemap: true,
	external,
	logLevel: "info",
});
