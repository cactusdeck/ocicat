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

describe("refresh serialisation (I3)", () => {
	it("two providers on one file refresh once; the second reuses the first result and the family survives", async () => {
		const d = mkdtempSync(join(tmpdir(), "pulso-oauth-"));
		dirs.push(d);
		const file = join(d, "h.json");
		const { writeStore } = await import("./store");
		await writeStore(file, {
			clientInformation: { client_id: "c1" },
			tokens: {
				access_token: "old",
				refresh_token: "r0",
				token_type: "Bearer",
			},
		});
		let calls = 0;
		let revoked = false;
		let current = "r0";
		const upstream = async (_url: string | URL, init?: RequestInit) => {
			const body = new URLSearchParams(String(init?.body));
			calls++;
			await new Promise((r) => setTimeout(r, 100));
			if (body.get("refresh_token") !== current) {
				revoked = true;
				return Response.json({ error: "invalid_grant" }, { status: 400 });
			}
			current = `r${calls}`;
			return Response.json({
				access_token: `a${calls}`,
				refresh_token: current,
				token_type: "Bearer",
			});
		};
		const mk = () => new FileOAuthProvider(file, () => {}, {}, "darwin");
		const one = mk();
		const two = mk();
		const refresh = (p: FileOAuthProvider, rt: string) =>
			p.fetch(upstream)("https://x.test/oauth/token", {
				method: "POST",
				body: new URLSearchParams({
					grant_type: "refresh_token",
					refresh_token: rt,
					client_id: "c1",
				}),
			});
		// Both read "r0" before either refreshes: the race of two bridges.
		const [a, b] = await Promise.all([refresh(one, "r0"), refresh(two, "r0")]);
		expect(a.status).toBe(200);
		expect(b.status).toBe(200);
		expect(calls).toBe(1);
		expect(revoked).toBe(false);
		const stored = await readStore(file);
		expect(stored.tokens?.refresh_token).toBe("r1");
		expect(((await b.json()) as { refresh_token: string }).refresh_token).toBe(
			"r1",
		);
	});

	it("clears a stale lock left by a dead process", async () => {
		const d = mkdtempSync(join(tmpdir(), "pulso-oauth-"));
		dirs.push(d);
		const file = join(d, "h.json");
		const { writeFileSync, utimesSync } = await import("node:fs");
		writeFileSync(`${file}.lock`, "999999");
		const old = new Date(Date.now() - 120_000);
		utimesSync(`${file}.lock`, old, old);
		const p = new FileOAuthProvider(file, () => {}, {}, "darwin");
		const res = await p.fetch(async () =>
			Response.json({ access_token: "a", token_type: "Bearer" }),
		)("https://x.test/oauth/token", {
			method: "POST",
			body: new URLSearchParams({
				grant_type: "refresh_token",
				refresh_token: "r",
			}),
		});
		expect(res.status).toBe(200);
	});
});

describe("sign-in details", () => {
	it("forget() clears tokens but keeps the registered client", async () => {
		const { file, p } = provider();
		await p.saveClientInformation({ client_id: "c1" });
		await p.saveTokens({ access_token: "a", token_type: "Bearer" });
		await p.forget();
		const s = await readStore(file);
		expect(s.tokens).toBeUndefined();
		expect(s.clientInformation?.client_id).toBe("c1");
	});
});
