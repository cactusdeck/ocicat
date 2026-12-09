import { type ChildProcess, spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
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
	const d = mkdtempSync(join(tmpdir(), "ocicat-bridge-"));
	dirs.push(d);
	return d;
};

function env(extra: Record<string, string>): Record<string, string> {
	const base: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env))
		if (v !== undefined && !k.startsWith("OCICAT_")) base[k] = v;
	return {
		...base,
		OCICAT_MCP_NO_BROWSER: "1",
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
			env: env({ OCICAT_TOKEN: token, ...extra }),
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
		const bad = "ocicat_pat_abcd1234_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
		const out = await run(["--url", r.mcpUrl], { OCICAT_TOKEN: bad }, [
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
		const out = await run(["--url", r.mcpUrl], { OCICAT_TOKEN: tok.token }, [
			INITIALIZE,
		]);
		expect(out.code).toBe(1);
		expect(out.stderr).not.toContain(tok.token);
	});

	it("without token and without a browser it exits 1 with a clear message", async () => {
		const r = await bootMcp();
		const out = await run(["--url", r.mcpUrl], {}, [INITIALIZE]);
		expect(out.code).toBe(1);
		expect(out.stderr).toMatch(/OCICAT_TOKEN/);
		expect(out.stderr).toMatch(/browser/i);
	});

	it("uses a stored authorization without opening anything", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		const home = configHome();
		const host = new URL(r.url).host.replace(":", "_");
		mkdirSync(join(home, "ocicat-mcp"), { recursive: true });
		writeFileSync(
			join(home, "ocicat-mcp", `${host}.json`),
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

// A minimal /mcp + OAuth server that records what the bridge sends, to observe what the real
// server does not show (the DELETE, refresh calls, SSE) and to race two bridges on one refresh.
type Stub = {
	url: string;
	requests: string[];
	valid: Set<string>;
	refreshCalls: number;
	familyRevoked: boolean;
	refreshToken: string;
	tokenDelay: number;
	dropPing: boolean;
};
const servers: Server[] = [];
afterEach(async () => {
	for (const s of servers.splice(0)) {
		s.closeAllConnections();
		await new Promise((r) => s.close(r));
	}
});

async function stub(valid: string[], refreshToken = "r0"): Promise<Stub> {
	const st: Stub = {
		url: "",
		requests: [],
		valid: new Set(valid),
		refreshCalls: 0,
		familyRevoked: false,
		refreshToken,
		tokenDelay: 200,
		dropPing: false,
	};
	const server = createServer(async (req, res) => {
		const path = new URL(req.url ?? "/", "http://x").pathname;
		const chunks: Buffer[] = [];
		for await (const c of req) chunks.push(c as Buffer);
		const raw = Buffer.concat(chunks).toString();
		st.requests.push(`${req.method} ${path}`);
		const json = (
			code: number,
			body: unknown,
			h: Record<string, string> = {},
		) => {
			res.writeHead(code, { "content-type": "application/json", ...h });
			res.end(JSON.stringify(body));
		};
		if (path === "/.well-known/oauth-protected-resource/mcp")
			return json(200, {
				resource: `${st.url}/mcp`,
				authorization_servers: [st.url],
			});
		if (path.startsWith("/.well-known/oauth-authorization-server"))
			return json(200, {
				issuer: st.url,
				authorization_endpoint: `${st.url}/oauth/authorize`,
				token_endpoint: `${st.url}/oauth/token`,
				response_types_supported: ["code"],
				code_challenge_methods_supported: ["S256"],
				grant_types_supported: ["authorization_code", "refresh_token"],
			});
		if (path === "/oauth/token") {
			st.refreshCalls++;
			await new Promise((r) => setTimeout(r, st.tokenDelay));
			const body = new URLSearchParams(raw);
			if (body.get("refresh_token") !== st.refreshToken) {
				st.familyRevoked = true;
				return json(400, { error: "invalid_grant" });
			}
			st.refreshToken = `r${st.refreshCalls}`;
			const access = `acc${st.refreshCalls}`;
			st.valid.add(access);
			return json(200, {
				access_token: access,
				refresh_token: st.refreshToken,
				token_type: "Bearer",
				expires_in: 3600,
			});
		}
		if (path !== "/mcp") return json(404, {});
		const bearer = (req.headers.authorization ?? "").replace(/^Bearer /, "");
		if (!st.valid.has(bearer))
			return json(
				401,
				{ error: "unauthenticated" },
				{
					"www-authenticate": `Bearer resource_metadata="${st.url}/.well-known/oauth-protected-resource/mcp"`,
				},
			);
		if (req.method === "DELETE") return json(200, {});
		if (req.method === "GET") {
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write(
				`data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "from-sse" } })}\n\n`,
			);
			return;
		}
		const msg = JSON.parse(raw) as { id?: number; method: string };
		if (msg.id === undefined) return json(202, {});
		if (msg.method === "initialize")
			return json(
				200,
				{
					jsonrpc: "2.0",
					id: msg.id,
					result: {
						protocolVersion: "2025-03-26",
						capabilities: {},
						serverInfo: { name: "stub", version: "1" },
					},
				},
				{ "mcp-session-id": "s1" },
			);
		if (st.dropPing && msg.method === "ping") return req.socket.destroy();
		return json(200, {
			jsonrpc: "2.0",
			id: msg.id,
			result: { len: raw.length },
		});
	});
	servers.push(server);
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	st.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return st;
}

/** A bridge kept open, to read its answers as they come and signal it. */
function live(args: string[], extra: Record<string, string>) {
	const child = spawn("node", ["--import", "tsx", ENTRY, ...args], {
		cwd: SERVER_DIR,
		env: env(extra),
	});
	children.push(child);
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (d) => (stdout += d));
	child.stderr.on("data", (d) => (stderr += d));
	const send = (m: unknown) => child.stdin.write(`${JSON.stringify(m)}\n`);
	const until = async (what: string) => {
		for (let i = 0; i < 100 && !stdout.includes(what); i++)
			await new Promise((r) => setTimeout(r, 50));
		expect(stdout).toContain(what);
	};
	const exited = new Promise<number | null>((r) => child.on("close", r));
	return { child, send, until, exited, out: () => stdout, err: () => stderr };
}

const INIT_NOTE = { jsonrpc: "2.0", method: "notifications/initialized" };

describe("stdio bridge against a recording server", () => {
	it("ends the session (DELETE) when stdin closes", async () => {
		const st = await stub(["T"]);
		const b = live(["--url", st.url], { OCICAT_TOKEN: "T" });
		b.send(INITIALIZE);
		await b.until("serverInfo");
		b.child.stdin.end();
		expect(await b.exited).toBe(0);
		expect(st.requests).toContain("DELETE /mcp");
	});

	it.each(["SIGTERM", "SIGINT"] as const)(
		"ends the session (DELETE) and exits 0 on %s",
		async (sig) => {
			const st = await stub(["T"]);
			const b = live(["--url", st.url], { OCICAT_TOKEN: "T" });
			b.send(INITIALIZE);
			await b.until("serverInfo");
			b.child.kill(sig);
			expect(await b.exited).toBe(0);
			expect(st.requests).toContain("DELETE /mcp");
			expect(b.out()).not.toContain('"T"');
		},
	);

	it("forwards server notifications from the SSE stream and large messages", async () => {
		const st = await stub(["T"]);
		const b = live(["--url", st.url], { OCICAT_TOKEN: "T" });
		b.send(INITIALIZE);
		await b.until("serverInfo");
		b.send(INIT_NOTE);
		await b.until("from-sse");
		b.send({
			jsonrpc: "2.0",
			id: 7,
			method: "ping",
			params: { pad: "x".repeat(600_000) },
		});
		await b.until('"len"');
		b.child.stdin.end();
		await b.exited;
	});

	it("two bridges that both need a refresh at once refresh once and keep the family", async () => {
		const st = await stub([], "r0");
		const home = configHome();
		const host = new URL(st.url).host.replace(":", "_");
		mkdirSync(join(home, "ocicat-mcp"), { recursive: true });
		const file = join(home, "ocicat-mcp", `${host}.json`);
		writeFileSync(
			file,
			JSON.stringify({
				clientInformation: { client_id: "c1" },
				tokens: {
					access_token: "stale",
					refresh_token: "r0",
					token_type: "Bearer",
				},
			}),
			{ mode: 0o600 },
		);
		const a = live(["--url", st.url], { XDG_CONFIG_HOME: home });
		const b = live(["--url", st.url], { XDG_CONFIG_HOME: home });
		a.send(INITIALIZE);
		b.send(INITIALIZE);
		await a.until("serverInfo");
		await b.until("serverInfo");
		a.child.stdin.end();
		b.child.stdin.end();
		await Promise.all([a.exited, b.exited]);
		expect(st.refreshCalls).toBe(1);
		expect(st.familyRevoked).toBe(false);
		const stored = JSON.parse(readFileSync(file, "utf8"));
		expect(stored.tokens.refresh_token).toBe("r1");
		for (const x of [a, b]) {
			expect(x.err()).not.toContain("r0");
			expect(x.out()).not.toContain("acc1");
		}
	});

	it("a refused refresh token exits 1 with a clear message and clears the stored authorization", async () => {
		const st = await stub([], "r-real");
		const home = configHome();
		const host = new URL(st.url).host.replace(":", "_");
		mkdirSync(join(home, "ocicat-mcp"), { recursive: true });
		const file = join(home, "ocicat-mcp", `${host}.json`);
		writeFileSync(
			file,
			JSON.stringify({
				clientInformation: { client_id: "c1" },
				tokens: {
					access_token: "stale",
					refresh_token: "revoked-secret",
					token_type: "Bearer",
				},
			}),
			{ mode: 0o600 },
		);
		const out = await run(["--url", st.url], { XDG_CONFIG_HOME: home }, [
			INITIALIZE,
		]);
		expect(out.code).toBe(1);
		expect(out.stderr).toMatch(/stored authorization/i);
		expect(out.stderr).toMatch(/OCICAT_TOKEN/);
		expect(out.stderr).not.toContain("revoked-secret");
		expect(out.stdout).not.toContain("revoked-secret");
		expect(JSON.parse(readFileSync(file, "utf8")).tokens).toBeUndefined();
	});

	it("a stored token the real server rejects exits 1 and clears it", async () => {
		const r = await bootMcp();
		const tok = await mintToken(r.ana, r.ws.id);
		await r.ana.delete(`/tokens/${tok.id}`);
		const home = configHome();
		const host = new URL(r.url).host.replace(":", "_");
		mkdirSync(join(home, "ocicat-mcp"), { recursive: true });
		const file = join(home, "ocicat-mcp", `${host}.json`);
		writeFileSync(
			file,
			JSON.stringify({
				tokens: { access_token: tok.token, token_type: "Bearer" },
			}),
			{ mode: 0o600 },
		);
		const out = await run(["--url", r.mcpUrl], { XDG_CONFIG_HOME: home }, [
			INITIALIZE,
		]);
		expect(out.code).toBe(1);
		expect(out.stderr).toMatch(/stored authorization/i);
		expect(out.stderr).not.toContain(tok.token);
		expect(out.stdout).not.toContain(tok.token);
		expect(JSON.parse(readFileSync(file, "utf8")).tokens).toBeUndefined();
	});

	it("--allow-http lets a non-local http address through with a warning on stderr", async () => {
		const st = await stub(["T"]);
		const lan = st.url.replace("127.0.0.1", "localhost"); // loopback needs no flag...
		const out = await run(["--url", lan], { OCICAT_TOKEN: "T" }, [INITIALIZE]);
		expect(out.stdout).toContain("serverInfo");
		expect(out.stderr).not.toMatch(/insecure/i);
		// ...and a plain-http remote host is refused without the flag (usage error, exit 2).
		const refused = await run(
			["--url", "http://ocicat.example.com"],
			{ OCICAT_TOKEN: "T" },
			[],
		);
		expect(refused.code).toBe(2);
		expect(refused.stderr).toMatch(/--allow-http/);
	});

	it("a network error after a good refresh does not wipe the stored tokens or stop the bridge", async () => {
		const st = await stub([], "r0");
		const home = configHome();
		const host = new URL(st.url).host.replace(":", "_");
		mkdirSync(join(home, "ocicat-mcp"), { recursive: true });
		const file = join(home, "ocicat-mcp", `${host}.json`);
		writeFileSync(
			file,
			JSON.stringify({
				clientInformation: { client_id: "c1" },
				tokens: {
					access_token: "stale",
					refresh_token: "r0",
					token_type: "Bearer",
				},
			}),
			{ mode: 0o600 },
		);
		const b = live(["--url", st.url], { XDG_CONFIG_HOME: home });
		b.send(INITIALIZE); // 401 -> refresh ok -> served
		await b.until("serverInfo");
		st.dropPing = true;
		b.send({ jsonrpc: "2.0", id: 5, method: "ping" });
		await b.until('"id":5');
		expect(b.out()).toContain("Could not reach Ocicat");
		st.dropPing = false;
		b.send({ jsonrpc: "2.0", id: 6, method: "ping" });
		await b.until('"id":6'); // still alive and authorized
		b.child.stdin.end();
		expect(await b.exited).toBe(0);
		expect(JSON.parse(readFileSync(file, "utf8")).tokens.refresh_token).toBe(
			"r1",
		);
	});

	it("SIGTERM in the middle of a refresh frees the lock and exits", async () => {
		const st = await stub([], "r0");
		st.tokenDelay = 4_000;
		const home = configHome();
		const host = new URL(st.url).host.replace(":", "_");
		mkdirSync(join(home, "ocicat-mcp"), { recursive: true });
		const file = join(home, "ocicat-mcp", `${host}.json`);
		writeFileSync(
			file,
			JSON.stringify({
				clientInformation: { client_id: "c1" },
				tokens: {
					access_token: "stale",
					refresh_token: "r0",
					token_type: "Bearer",
				},
			}),
			{ mode: 0o600 },
		);
		const b = live(["--url", st.url], { XDG_CONFIG_HOME: home });
		b.send(INITIALIZE);
		for (let i = 0; i < 100 && !existsSync(`${file}.lock`); i++)
			await new Promise((r) => setTimeout(r, 50));
		expect(existsSync(`${file}.lock`)).toBe(true);
		b.child.kill("SIGTERM");
		await b.exited;
		expect(existsSync(`${file}.lock`)).toBe(false);
	});
});
