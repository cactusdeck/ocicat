// Starts one isolated Pulso for an e2e project: fresh temp data dir, removed on exit.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const port = process.argv[2];
const dataDir = join(tmpdir(), `pulso-e2e-${port}`);
rmSync(dataDir, { recursive: true, force: true });
mkdirSync(dataDir, { recursive: true });

const child = spawn(
	process.execPath,
	[
		join(dirname(fileURLToPath(import.meta.url)), "../scripts/start.mjs"),
		"--no-build",
	],
	{
		stdio: "inherit",
		env: {
			...process.env,
			PORT: port,
			PULSO_PUBLIC_URL: `http://localhost:${port}`,
			PULSO_DATA_DIR: dataDir,
		},
	},
);

function cleanup() {
	rmSync(dataDir, { recursive: true, force: true });
}
for (const signal of ["SIGINT", "SIGTERM"]) {
	process.on(signal, () => child.kill(signal));
}
child.on("exit", (code) => {
	cleanup();
	process.exit(code ?? 0);
});
