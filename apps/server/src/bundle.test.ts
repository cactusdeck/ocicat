import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { tempDir } from "./testing";

const root = new URL("..", import.meta.url).pathname;
let child: ChildProcess | undefined;
let scratch: string | undefined;

afterEach(() => {
	child?.kill("SIGKILL");
	child = undefined;
	if (scratch) rmSync(scratch, { recursive: true, force: true });
	scratch = undefined;
});

it("the built bundle reports its version without a package.json next to dist/", async () => {
	// Inside apps/server so node_modules resolves, but with no package.json
	// beside the bundle's parent directory.
	scratch = mkdtempSync(join(root, ".tmp-bundle-"));
	const outfile = join(scratch, "app", "dist", "main.js");
	mkdirSync(join(scratch, "app", "dist"), { recursive: true });
	execFileSync("node", ["scripts/build.mjs", outfile], {
		cwd: root,
		stdio: "pipe",
	});
	const version = (
		JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
			version: string;
		}
	).version;

	const port = 41000 + Math.floor(Math.random() * 2000);
	child = spawn("node", [outfile], {
		cwd: scratch,
		env: {
			PATH: process.env.PATH,
			OCICAT_PUBLIC_URL: `http://localhost:${port}`,
			PORT: String(port),
			OCICAT_DATA_DIR: tempDir(),
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	const output = await new Promise<string>((resolve, reject) => {
		let text = "";
		const done = (chunk: Buffer) => {
			text += chunk.toString();
			if (text.includes("listening") || text.includes("rror")) resolve(text);
		};
		child?.stdout?.on("data", done);
		child?.stderr?.on("data", done);
		child?.on("exit", () => resolve(text));
		setTimeout(() => reject(new Error(`timeout: ${text}`)), 15000);
	});
	expect(output).toContain(`Ocicat ${version} listening`);
}, 30000);
