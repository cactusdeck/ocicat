// Builds the workspace (unless --no-build) and runs the server serving the built web app.
// Needs OCICAT_PUBLIC_URL; PORT and OCICAT_DATA_DIR are passed through.
import { spawn, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

if (!process.argv.includes("--no-build")) {
	const build = spawnSync("pnpm", ["-r", "build"], {
		cwd: root,
		stdio: "inherit",
	});
	if (build.status !== 0) process.exit(build.status ?? 1);
}

const child = spawn(
	process.execPath,
	[join(root, "apps/server/dist/main.js")],
	{
		cwd: root,
		stdio: "inherit",
		env: {
			...process.env,
			OCICAT_WEB_DIR: process.env.OCICAT_WEB_DIR ?? join(root, "apps/web/dist"),
		},
	},
);
for (const signal of ["SIGINT", "SIGTERM"]) {
	process.on(signal, () => child.kill(signal));
}
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
