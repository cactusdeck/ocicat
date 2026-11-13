import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { tempDir } from "./testing";

const root = new URL("..", import.meta.url).pathname;
const PUBLIC_URL = "https://tablero.example.com";
let child: ChildProcess | undefined;
let scratch: string | undefined;

afterEach(() => {
	child?.kill("SIGKILL");
	child = undefined;
	if (scratch) rmSync(scratch, { recursive: true, force: true });
	scratch = undefined;
});

function boot(outfile: string, dataDir: string, port: number) {
	child = spawn("node", [outfile], {
		cwd: scratch,
		env: {
			PATH: process.env.PATH,
			PULSO_PUBLIC_URL: PUBLIC_URL,
			PORT: String(port),
			PULSO_DATA_DIR: dataDir,
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	const proc = child;
	return new Promise<string>((resolve, reject) => {
		let text = "";
		const timer = setTimeout(
			() => reject(new Error(`timeout: ${text}`)),
			15000,
		);
		const onData = (chunk: Buffer) => {
			text += chunk.toString();
			// The token line is printed right after the listening line.
			if (text.includes("escuchando")) {
				setTimeout(() => {
					clearTimeout(timer);
					resolve(text);
				}, 150);
			}
		};
		proc.stdout?.on("data", onData);
		proc.stderr?.on("data", onData);
		proc.on("exit", () => {
			clearTimeout(timer);
			resolve(text);
		});
	});
}

it("a fresh instance on a public URL prints a setup link and demands its token", async () => {
	scratch = mkdtempSync(join(root, ".tmp-setup-token-"));
	const outfile = join(scratch, "app", "dist", "main.js");
	mkdirSync(join(scratch, "app", "dist"), { recursive: true });
	execFileSync("node", ["scripts/build.mjs", outfile], {
		cwd: root,
		stdio: "pipe",
	});
	const dataDir = tempDir();
	const port = 43000 + Math.floor(Math.random() * 2000);

	const output = await boot(outfile, dataDir, port);
	const line = output
		.split("\n")
		.find((l) => l.startsWith("Para configurar Pulso abre: "));
	expect(line).toBeDefined();
	const link = new URL(
		(line ?? "").replace("Para configurar Pulso abre: ", ""),
	);
	expect(`${link.origin}${link.pathname}`).toBe(`${PUBLIC_URL}/setup`);
	const token = link.searchParams.get("token") ?? "";
	expect(token.length).toBeGreaterThanOrEqual(32);

	const base = `http://127.0.0.1:${port}/api/v1`;
	const body = {
		instanceName: "Prueba",
		workspaceName: "Equipo",
		name: "Ana",
		email: "ana@example.com",
		password: "una contraseña larga",
	};
	const post = (extra: object) =>
		fetch(`${base}/setup`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: PUBLIC_URL },
			body: JSON.stringify({ ...body, ...extra }),
		});
	const info = (await (await fetch(`${base}/instance`)).json()) as {
		setupTokenRequired: boolean;
	};
	expect(info.setupTokenRequired).toBe(true);
	expect((await post({})).status).toBe(403);
	expect((await post({ setupToken: "wrong" })).status).toBe(403);
	expect((await post({ setupToken: token })).status).toBe(201);
	expect((await post({ setupToken: token })).status).toBe(409);

	// A restart of a configured instance needs no token and prints no link.
	child?.kill("SIGKILL");
	await new Promise((r) => setTimeout(r, 200));
	const again = await boot(outfile, dataDir, port);
	expect(again).toContain("escuchando");
	expect(again).not.toContain("Para configurar Pulso");
}, 60000);
