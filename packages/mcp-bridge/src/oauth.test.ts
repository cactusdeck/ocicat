import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { canOpenBrowser, FileOAuthProvider } from "./oauth";
import { readStore } from "./store";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const provider = () => {
	const d = mkdtempSync(join(tmpdir(), "pulso-oauth-"));
	dirs.push(d);
	const file = join(d, "cfg", "h.json");
	return { file, p: new FileOAuthProvider(file, () => {}, {}, "darwin") };
};

describe("canOpenBrowser", () => {
	it("is false over SSH, in CI, when switched off, or on Linux without a display", () => {
		expect(canOpenBrowser({}, "darwin")).toBe(true);
		expect(canOpenBrowser({ SSH_CONNECTION: "1" }, "darwin")).toBe(false);
		expect(canOpenBrowser({ CI: "true" }, "darwin")).toBe(false);
		expect(canOpenBrowser({ PULSO_MCP_NO_BROWSER: "1" }, "darwin")).toBe(false);
		expect(canOpenBrowser({}, "linux")).toBe(false);
		expect(canOpenBrowser({ DISPLAY: ":0" }, "linux")).toBe(true);
	});
});

describe("FileOAuthProvider", () => {
	it("keeps the refresh token when a refresh answer omits it, in a 600 file", async () => {
		const { file, p } = provider();
		await p.saveTokens({
			access_token: "a1",
			refresh_token: "r1",
			token_type: "Bearer",
		});
		await p.saveTokens({ access_token: "a2", token_type: "Bearer" });
		const stored = await readStore(file);
		expect(stored.tokens).toMatchObject({
			access_token: "a2",
			refresh_token: "r1",
		});
		expect(statSync(file).mode & 0o777).toBe(0o600);
	});

	it("clears credentials on request and registers a loopback redirect", async () => {
		const { file, p } = provider();
		await p.saveTokens({ access_token: "a", token_type: "Bearer" });
		await p.invalidateCredentials("tokens");
		expect((await readStore(file)).tokens).toBeUndefined();
		await p.listen();
		try {
			expect(p.redirectUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
			expect(p.clientMetadata.token_endpoint_auth_method).toBe("none");
		} finally {
			p.close();
		}
	});
});
