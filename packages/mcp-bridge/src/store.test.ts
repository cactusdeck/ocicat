import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readStore, storePath, writeStore } from "./store";

const dirs: string[] = [];
const tmp = () => {
	const d = mkdtempSync(join(tmpdir(), "ocicat-mcp-"));
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("store", () => {
	it("names the file after the host (port included), under XDG_CONFIG_HOME or ~/.config", () => {
		const url = new URL("http://127.0.0.1:8787/mcp");
		expect(storePath(url, { XDG_CONFIG_HOME: "/cfg" }, "/home/u")).toMatch(
			/^\/cfg\/ocicat-mcp\/127\.0\.0\.1_8787@[0-9a-f]{32}\.json$/,
		);
		expect(
			storePath(new URL("https://p.example.com/mcp"), {}, "/home/u"),
		).toMatch(
			/^\/home\/u\/\.config\/ocicat-mcp\/p\.example\.com@[0-9a-f]{32}\.json$/,
		);
	});

	it("keeps a separate store per scheme, port and path of the /mcp address", () => {
		const at = (u: string) => storePath(new URL(u), {}, "/home/u");
		const names = [
			"https://p.example.com/mcp",
			"http://p.example.com/mcp",
			"https://p.example.com:8443/mcp",
			"https://p.example.com/a/mcp",
			"https://p.example.com/b/mcp",
			"https://p.example.com/a_b/mcp",
			"https://p.example.com/a/b/mcp",
		].map(at);
		expect(new Set(names).size).toBe(names.length);
		// The same address always finds its store; the default port is the same address.
		expect(at("https://p.example.com:443/mcp")).toBe(
			at("https://p.example.com/mcp"),
		);
	});

	it("keeps the file name short for a very long host, and still one per address", () => {
		const long = `${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}`;
		const one = storePath(new URL(`https://${long}.example/mcp`), {}, "/h");
		const two = storePath(new URL(`https://${long}.example.org/mcp`), {}, "/h");
		for (const file of [one, two]) {
			const name = file.slice(file.lastIndexOf("/") + 1);
			expect(name.length).toBeLessThanOrEqual(64 + 1 + 32 + 5);
			expect(name).toMatch(/^a{60}\.bbb@[0-9a-f]{32}\.json$/);
		}
		expect(one).not.toBe(two);
	});

	it("never reads a store named after the host alone (written by 1.0.0)", () => {
		for (const u of [
			"https://p.example.com/mcp",
			"http://127.0.0.1:8787/mcp",
		]) {
			const url = new URL(u);
			const old = `/cfg/ocicat-mcp/${url.host.replace(/[^A-Za-z0-9.-]/g, "_")}.json`;
			expect(storePath(url, { XDG_CONFIG_HOME: "/cfg" }, "/home/u")).not.toBe(
				old,
			);
		}
	});

	it("tightens an existing config directory to 700 and does not follow a planted temp link", async () => {
		const root = tmp();
		const dir = join(root, "ocicat-mcp");
		mkdirSync(dir, { mode: 0o755 });
		chmodSync(dir, 0o755);
		const victim = join(root, "victim");
		writeFileSync(victim, "keep");
		const file = join(dir, "h.json");
		symlinkSync(victim, `${file}.${process.pid}.tmp`);
		await writeStore(file, {
			tokens: { access_token: "a", token_type: "Bearer" },
		});
		expect(statSync(dir).mode & 0o777).toBe(0o700);
		expect(readFileSync(victim, "utf8")).toBe("keep");
		expect((await readStore(file)).tokens?.access_token).toBe("a");
	});

	it("round-trips with mode 600 and reads nothing from a missing or broken file", async () => {
		const file = join(tmp(), "d", "h.json");
		expect(await readStore(file)).toEqual({});
		await writeStore(file, {
			tokens: { access_token: "a", token_type: "Bearer" },
		});
		expect((await readStore(file)).tokens?.access_token).toBe("a");
		expect(statSync(file).mode & 0o777).toBe(0o600);
		await writeStore(file, {});
		expect(statSync(file).mode & 0o777).toBe(0o600);
	});
});
