import { describe, expect, it } from "vitest";
import { mcpUrl, parseArgs, UsageError } from "./args";

describe("mcpUrl", () => {
	it("accepts the full /mcp URL and a bare origin without doubling /mcp", () => {
		expect(mcpUrl("https://ocicat.example.com/mcp").href).toBe(
			"https://ocicat.example.com/mcp",
		);
		expect(mcpUrl("https://ocicat.example.com").href).toBe(
			"https://ocicat.example.com/mcp",
		);
		expect(mcpUrl("https://ocicat.example.com/").href).toBe(
			"https://ocicat.example.com/mcp",
		);
		expect(mcpUrl("https://ocicat.example.com/mcp/").href).toBe(
			"https://ocicat.example.com/mcp",
		);
		expect(mcpUrl("https://x.test/ocicat").href).toBe(
			"https://x.test/ocicat/mcp",
		);
	});

	it("allows plain http only for loopback", () => {
		expect(mcpUrl("http://localhost:8787/mcp").href).toBe(
			"http://localhost:8787/mcp",
		);
		expect(mcpUrl("http://127.0.0.1:1").href).toBe("http://127.0.0.1:1/mcp");
		expect(() => mcpUrl("http://ocicat.example.com/mcp")).toThrow(UsageError);
	});

	it("rejects junk, other schemes and credentials in the URL", () => {
		for (const bad of ["nope", "ftp://x.test/mcp", "https://u:p@x.test/mcp"])
			expect(() => mcpUrl(bad)).toThrow(UsageError);
	});

	it("rejects a query or fragment (a token pasted there would be lost) and a path with /mcp in the middle", () => {
		expect(() => mcpUrl("https://x.test/mcp?token=abc")).toThrow(/query/);
		expect(() => mcpUrl("https://x.test/mcp#frag")).toThrow(UsageError);
		expect(() => mcpUrl("https://x.test/mcp/sse")).toThrow(/\/mcp/);
		try {
			mcpUrl("https://x.test/mcp?token=ocicat_pat_secret");
		} catch (e) {
			expect(String(e)).not.toContain("ocicat_pat_secret");
		}
	});

	it("allows plain http to other hosts only with allowHttp", () => {
		expect(mcpUrl("http://ocicat.lan/mcp", true).href).toBe(
			"http://ocicat.lan/mcp",
		);
	});

	it("never echoes a password from the URL in the error", () => {
		try {
			mcpUrl("https://u:hunter2@x.test/mcp");
		} catch (e) {
			expect(String(e)).not.toContain("hunter2");
		}
	});
});

describe("parseArgs", () => {
	it("reads --url and --token in both spellings", () => {
		const a = parseArgs(["--url", "https://x.test", "--token", "T1"], {});
		expect(a).toMatchObject({ token: "T1", help: false });
		expect(a.url.href).toBe("https://x.test/mcp");
		const b = parseArgs(["--url=https://x.test/mcp", "--token=T2"], {});
		expect(b.token).toBe("T2");
	});

	it("falls back to OCICAT_TOKEN, the argument wins, empty means none", () => {
		const env = { OCICAT_TOKEN: "ENV" };
		expect(parseArgs(["--url", "https://x.test"], env).token).toBe("ENV");
		expect(
			parseArgs(["--url", "https://x.test", "--token", "A"], env).token,
		).toBe("A");
		expect(
			parseArgs(["--url", "https://x.test"], { OCICAT_TOKEN: "  " }).token,
		).toBeNull();
	});

	it("--allow-http is a flag, and a stray value is never repeated back", () => {
		const a = parseArgs(["--url", "http://ocicat.lan", "--allow-http"], {});
		expect(a.insecureHttp).toBe(true);
		expect(parseArgs(["--url", "https://x.test"], {}).insecureHttp).toBe(false);
		try {
			parseArgs(
				["--url", "https://x.test", "ocicat_pat_abcd1234_secretsecret"],
				{},
			);
			expect.unreachable();
		} catch (e) {
			expect(String(e)).not.toContain("ocicat_pat_");
		}
		try {
			parseArgs(["--ocicat_pat_abcd1234_secretsecret=1"], {});
			expect.unreachable();
		} catch (e) {
			expect(String(e)).not.toContain("secretsecret");
		}
	});

	it("needs --url, rejects unknown flags and a flag without value", () => {
		expect(() => parseArgs([], {})).toThrow(/--url/);
		expect(() => parseArgs(["--url", "https://x.test", "--wat"], {})).toThrow(
			UsageError,
		);
		expect(() => parseArgs(["--url"], {})).toThrow(UsageError);
		expect(parseArgs(["--help"], {}).help).toBe(true);
	});
});
