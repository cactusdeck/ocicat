// Bundles the bridge into dist/index.js (the `bin`). The MCP SDK stays external: it is a
// runtime dependency installed next to the package.
import { build } from "esbuild";

await build({
	entryPoints: ["src/index.ts"],
	outfile: "dist/index.js",
	bundle: true,
	platform: "node",
	target: "node22",
	format: "esm",
	banner: { js: "#!/usr/bin/env node" },
	external: ["@modelcontextprotocol/sdk"],
	logLevel: "info",
});
