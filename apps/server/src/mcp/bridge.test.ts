import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";
import { mintToken } from "../testing/bearer";
import { bootMcp, call, INITIALIZE } from "../testing/mcp";

// The stdio bridge (packages/mcp-bridge) against a real server, as a real child process.
const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ENTRY = join(
	SERVER_DIR,
	"..",
	"..",
	"packages",
	"mcp-bridge",
	"src",
	"index.ts",
);

const dirs: string[] = [];
const clients: Client[] = [];
const children: ChildProcess[] = [];
afterEach(async () => {
	for (const c of clients.splice(0)) await c.close().catch(() => {});
	for (const p of children.splice(0)) p.kill();
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const configHome = () => {
	const d = mkdtempSync(join(tmpdir(), "pulso-bridge-"));
	dirs.push(d);
	return d;
};

function env(extra: Record<string, string>): Record<string, string> {
	const base: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env))
		if (v !== undefined && !k.startsWith("PULSO_")) base[k] = v;
	return {
		...base,
		PULSO_MCP_NO_BROWSER: "1",
		XDG_CONFIG_HOME: configHome(),
		...extra,
	};
}

/** Runs the bridge, writes `lines` to its stdin and collects everything until it exits. */
function run(args: string[], extra: Record<string, string>, lines: unknown[]) {
	const child = spawn("node", ["--import", "tsx", ENTRY, ...args], {
		cwd: SERVER_DIR,
		env: env(extra),
	});
	children.push(child);
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (d) => {
		stdout += d;
	});
	child.stderr.on("data", (d) => {
		stderr += d;
	});
	for (const l of lines) child.stdin.write(`${JSON.stringify(l)}\n`);
	// Closing stdin is how a pipe says "that is all": the bridge still answers first.
	child.stdin.end();
	return new Promise<{ code: number | null; stdout: string; stderr: string }>(
		(resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("bridge hung")), 15_000);
			child.on("close", (code) => {
				clearTimeout(timer);
				resolve({ code, stdout, stderr });
			});
		},
	);
}

async function viaBridge(url: string, token: string, extra = {}) {
	const client = new Client({ name: "stdio test", version: "1" });
	await client.connect(
		new StdioClientTransport({
			command: "node",
			args: ["--import", "tsx", ENTRY, "--url", url],
			cwd: SERVER_DIR,
			env: env({ PULSO_TOKEN: token, ...extra }),
			stderr: "pipe",
		}),
	);
	clients.push(client);
	return client;
}

describe("stdio bridge", () => {
	it("lists tools and calls search_issues through the bridge (full /mcp URL and bare origin)", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		for (const url of [r.mcpUrl, r.url]) {
			const client = await viaBridge(url, tok.token);
			const tools = await client.listTools();
			expect(tools.tools.map((t) => t.name)).toContain("search_issues");
			const res = await call(client, "search_issues", {});
			expect(res.isError).toBe(false);
			expect(Array.isArray(res.data.items ?? res.data.issues ?? [])).toBe(true);
		}
	});

	it("takes the token from --token as well", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const out = await run(["--url", r.mcpUrl, "--token", tok.token], {}, [
			INITIALIZE,
		]);
		expect(out.stdout).toContain('"serverInfo"');
		expect(out.stdout).not.toContain(tok.token);
		expect(out.stderr).not.toContain(tok.token);
	});

	it("an invalid token: clear message on stderr, exit 1, nothing secret on stdout", async () => {
		const r = await bootMcp();
		const bad = "pulso_pat_abcd1234_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
		const out = await run(["--url", r.mcpUrl], { PULSO_TOKEN: bad }, [
			INITIALIZE,
		]);
		expect(out.code).toBe(1);
		expect(out.stderr).toMatch(/token/i);
		expect(out.stderr).toMatch(/401|rejected/i);
		expect(out.stderr).not.toContain(bad);
		expect(out.stdout).not.toContain(bad);
		// stdout stays protocol only: every line is JSON-RPC.
		for (const line of out.stdout.split("\n").filter(Boolean))
			expect(JSON.parse(line).jsonrpc).toBe("2.0");
	});

	it("a revoked token is refused the same way", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		await r.ana.delete(`/tokens/${tok.id}`);
		const out = await run(["--url", r.mcpUrl], { PULSO_TOKEN: tok.token }, [
			INITIALIZE,
		]);
		expect(out.code).toBe(1);
		expect(out.stderr).not.toContain(tok.token);
	});

	it("without token and without a browser it exits 1 with a clear message", async () => {
		const r = await bootMcp();
		const out = await run(["--url", r.mcpUrl], {}, [INITIALIZE]);
		expect(out.code).toBe(1);
		expect(out.stderr).toMatch(/PULSO_TOKEN/);
		expect(out.stderr).toMatch(/browser/i);
	});

	it("uses a stored authorization without opening anything", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const home = configHome();
		const host = new URL(r.url).host.replace(":", "_");
		mkdirSync(join(home, "pulso-mcp"), { recursive: true });
		writeFileSync(
			join(home, "pulso-mcp", `${host}.json`),
			JSON.stringify({
				tokens: { access_token: tok.token, token_type: "Bearer" },
			}),
			{ mode: 0o600 },
		);
		const out = await run(["--url", r.mcpUrl], { XDG_CONFIG_HOME: home }, [
			INITIALIZE,
		]);
		expect(out.stdout).toContain('"serverInfo"');
		expect(out.stderr).not.toContain(tok.token);
	});

	it("usage errors go to stderr with exit 2", async () => {
		const out = await run([], {}, []);
		expect(out.code).toBe(2);
		expect(out.stdout).toBe("");
		expect(out.stderr).toMatch(/--url/);
	});
});
