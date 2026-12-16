import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	authorizationHref,
	breakStale,
	browserCommand,
	canOpenBrowser,
	FileOAuthProvider,
	SignInError,
} from "./oauth";
import { readStore } from "./store";

// No test may open a real browser (or anything else) on the machine running it.
const spawned = vi.hoisted(() => [] as unknown[][]);
vi.mock("node:child_process", () => ({
	spawn: (...args: unknown[]) => {
		spawned.push(args);
		return { on: () => {}, unref: () => {} };
	},
}));

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const provider = () => {
	const d = mkdtempSync(join(tmpdir(), "ocicat-oauth-"));
	dirs.push(d);
	const file = join(d, "cfg", "h.json");
	return { file, p: new FileOAuthProvider(file, () => {}, {}, "darwin") };
};

describe("canOpenBrowser", () => {
	it("is false over SSH, in CI, when switched off, or on Linux without a display", () => {
		expect(canOpenBrowser({}, "darwin")).toBe(true);
		expect(canOpenBrowser({ SSH_CONNECTION: "1" }, "darwin")).toBe(false);
		expect(canOpenBrowser({ CI: "true" }, "darwin")).toBe(false);
		expect(canOpenBrowser({ OCICAT_MCP_NO_BROWSER: "1" }, "darwin")).toBe(
			false,
		);
		expect(canOpenBrowser({}, "linux")).toBe(false);
		expect(canOpenBrowser({ DISPLAY: ":0" }, "linux")).toBe(true);
	});
});

describe("opening the sign-in page", () => {
	const href = (u: string, httpOrigin?: string) =>
		authorizationHref(new URL(u), httpOrigin);

	it("accepts https, and http only on this machine or the origin allowed with --allow-http", () => {
		expect(href("https://ocicat.example.com/oauth/authorize?a=1")).toBe(
			"https://ocicat.example.com/oauth/authorize?a=1",
		);
		expect(href("http://localhost:8787/oauth/authorize")).toContain("http:");
		expect(href("http://127.0.0.1:8787/oauth/authorize")).toContain("http:");
		expect(href("http://[::1]:8787/oauth/authorize")).toContain("http:");
		expect(href("http://ocicat.lan:8787/a", "http://ocicat.lan:8787")).toBe(
			"http://ocicat.lan:8787/a",
		);
	});

	it("refuses any other scheme, http to another host, and whitespace or control characters", () => {
		for (const u of [
			"file:///etc/passwd",
			"smb://host/share",
			"ftp://host/x",
			"ms-settings:display",
			"http://ocicat.example.com/oauth/authorize",
		])
			expect(() => href(u), u).toThrow(SignInError);
		expect(() =>
			href("http://evil.example.com/a", "http://ocicat.lan:8787"),
		).toThrow(SignInError);
		for (const bad of [
			"https://x.test/a b",
			"https://x.test/a\nb",
			'https://x.test/"',
		])
			expect(() =>
				authorizationHref({
					protocol: "https:",
					hostname: "x.test",
					href: bad,
				} as URL),
			).toThrow(SignInError);
	});

	it("accepts a real authorization address, its query built with URLSearchParams", () => {
		const url = new URL("https://ocicat.example.com/oauth/authorize");
		for (const [k, v] of Object.entries({
			response_type: "code",
			client_id: "abc-123",
			code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
			code_challenge_method: "S256",
			redirect_uri: "http://127.0.0.1:53123/callback",
			scope: "read write",
			state: "x y/é",
			resource: "https://ocicat.example.com/mcp",
		}))
			url.searchParams.set(k, v);
		expect(authorizationHref(url)).toBe(url.href);
		expect(href("https://[2001:db8::1]:8443/a?b=c#d")).toBe(
			"https://[2001:db8::1]:8443/a?b=c#d",
		);
		expect(href("https://bücher.example/a")).toBe(
			"https://xn--bcher-kva.example/a",
		);
	});

	it("refuses an address with any character a URL does not allow", () => {
		for (const u of [
			"https://x.test/a|b",
			"https://x.test/a^b",
			"https://x.test/a%zz",
			"https://x.test/a%",
		])
			expect(() => href(u), u).toThrow(SignInError);
		for (const bad of [
			"https://x.test/é",
			"https://x.test/a<b",
			"https://x.test/a\\b",
		])
			expect(() =>
				authorizationHref({
					protocol: "https:",
					hostname: "x.test",
					href: bad,
				} as URL),
			).toThrow(SignInError);
	});

	it("starts the opener with an argument vector, never through a shell", () => {
		const url = "https://ocicat.example.com/x|y^z%PATH%&a=1";
		expect(browserCommand(url, "darwin", {})).toEqual(["open", [url]]);
		expect(browserCommand(url, "linux", {})).toEqual(["xdg-open", [url]]);
		expect(browserCommand(url, "win32", {})).toEqual([
			"C:\\Windows\\System32\\rundll32.exe",
			["url.dll,FileProtocolHandler", url],
		]);
	});

	it("starts rundll32 on Windows from the system folder, never from PATH or the working folder", () => {
		const url = "https://ocicat.example.com/a";
		expect(
			browserCommand(url, "win32", { SystemRoot: "D:\\WINNT", PATH: "." })[0],
		).toBe("D:\\WINNT\\System32\\rundll32.exe");
	});

	it("falls back to C:\\Windows when SystemRoot is empty, never to a path without a drive", () => {
		const url = "https://ocicat.example.com/a";
		for (const SystemRoot of ["", "   "])
			expect(browserCommand(url, "win32", { SystemRoot })[0]).toBe(
				"C:\\Windows\\System32\\rundll32.exe",
			);
	});

	it("signIn opens an https page and refuses any other one without starting anything", async () => {
		const { p } = provider();
		await p.listen();
		try {
			spawned.length = 0;
			p.redirectToAuthorization(new URL("file:///etc/passwd"));
			await expect(p.signIn()).rejects.toThrow(SignInError);
			p.redirectToAuthorization(new URL("http://ocicat.example.com/a"));
			await expect(p.signIn()).rejects.toThrow(SignInError);
			expect(spawned).toEqual([]);

			p.redirectToAuthorization(
				new URL("https://ocicat.example.com/oauth/authorize"),
			);
			p.signIn().catch(() => {});
			expect(spawned).toHaveLength(1);
			const [cmd, args, opts] = spawned[0] as [
				string,
				string[],
				{ shell?: unknown },
			];
			expect(cmd).toBe("open");
			expect(args).toEqual(["https://ocicat.example.com/oauth/authorize"]);
			expect(opts.shell).toBeFalsy();
		} finally {
			await p.close();
		}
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
		await p.fetch(async () => new Response("{}", { status: 401 }))(
			"https://x.test/mcp",
			{ headers: { authorization: "Bearer x" } },
		);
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
		const d = mkdtempSync(join(tmpdir(), "ocicat-oauth-"));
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
		const d = mkdtempSync(join(tmpdir(), "ocicat-oauth-"));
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
		await p.fetch(async () => new Response("{}", { status: 401 }))(
			"https://x.test/mcp",
			{ headers: { authorization: "Bearer x" } },
		);
		await p.forget();
		const s = await readStore(file);
		expect(s.tokens).toBeUndefined();
		expect(s.clientInformation?.client_id).toBe("c1");
	});
});

const AUTHED = { headers: { authorization: "Bearer x" } };
const FAST = { waitMs: 400, staleMs: 2_000, refreshMs: 500 };
const mkFile = () => {
	const d = mkdtempSync(join(tmpdir(), "ocicat-oauth-"));
	dirs.push(d);
	return join(d, "h.json");
};
const refreshBody = (rt: string) =>
	new URLSearchParams({
		grant_type: "refresh_token",
		refresh_token: rt,
		client_id: "c1",
	});
const withTokens = async (file: string, refresh: string, access = "old") => {
	const { writeStore } = await import("./store");
	await writeStore(file, {
		clientInformation: { client_id: "c1" },
		tokens: {
			access_token: access,
			refresh_token: refresh,
			token_type: "Bearer",
		},
	});
};
const ok = (n: number) =>
	Response.json({
		access_token: `a${n}`,
		refresh_token: `r${n}`,
		token_type: "Bearer",
	});
const post = (
	p: FileOAuthProvider,
	up: Parameters<FileOAuthProvider["fetch"]>[0],
	rt: string,
) =>
	p.fetch(up)("https://x.test/oauth/token", {
		method: "POST",
		body: refreshBody(rt),
	});

describe("lock safety (round 2)", () => {
	it("a refresh slower than the others' patience is not robbed: they wait, then reuse its result", async () => {
		const file = mkFile();
		await withTokens(file, "r0");
		let calls = 0;
		const slow = async () => {
			calls++;
			await new Promise((r) => setTimeout(r, 300));
			return ok(1);
		};
		const one = new FileOAuthProvider(file, () => {}, {}, "darwin", FAST);
		const two = new FileOAuthProvider(file, () => {}, {}, "darwin", FAST);
		const [a, b] = await Promise.all([
			post(one, slow, "r0"),
			post(two, slow, "r0"),
		]);
		expect([a.status, b.status]).toEqual([200, 200]);
		expect(calls).toBe(1);
	});

	it("does not refresh without the lock: waits out, finds the store unchanged, fails with a clear error", async () => {
		const file = mkFile();
		await withTokens(file, "r0");
		const { writeFileSync } = await import("node:fs");
		writeFileSync(
			`${file}.lock`,
			JSON.stringify({ id: "other", pid: 1, at: Date.now() }),
		);
		let calls = 0;
		const p = new FileOAuthProvider(file, () => {}, {}, "darwin", FAST);
		await expect(
			post(
				p,
				async () => {
					calls++;
					return ok(1);
				},
				"r0",
			),
		).rejects.toThrow(/lock/i);
		expect(calls).toBe(0);
		expect((await readStore(file)).tokens?.refresh_token).toBe("r0");
	});

	it("while waiting, uses what another process stored instead of failing", async () => {
		const file = mkFile();
		await withTokens(file, "r0");
		const { writeFileSync } = await import("node:fs");
		writeFileSync(
			`${file}.lock`,
			JSON.stringify({ id: "other", pid: 1, at: Date.now() }),
		);
		setTimeout(() => void withTokens(file, "r7", "fresh"), 100);
		const p = new FileOAuthProvider(file, () => {}, {}, "darwin", FAST);
		const res = await post(p, async () => ok(9), "r0");
		expect(
			((await res.json()) as { refresh_token: string }).refresh_token,
		).toBe("r7");
	});

	it("releases the lock when the refresh fails or times out, and only if it is still ours", async () => {
		const { existsSync, readFileSync, writeFileSync } = await import("node:fs");
		const file = mkFile();
		await withTokens(file, "r0");
		const p = new FileOAuthProvider(file, () => {}, {}, "darwin", FAST);
		await expect(
			post(p, async () => Promise.reject(new Error("boom")), "r0"),
		).rejects.toThrow("boom");
		expect(existsSync(`${file}.lock`)).toBe(false);
		// Hangs past the refresh timeout: aborted, lock released.
		const hang = (_u: string | URL, init?: RequestInit) =>
			new Promise<Response>((_r, rej) =>
				init?.signal?.addEventListener("abort", () =>
					rej(new Error("aborted")),
				),
			);
		await expect(post(p, hang, "r0")).rejects.toThrow();
		expect(existsSync(`${file}.lock`)).toBe(false);
		// Someone else broke our lock and holds a new one: our release leaves it alone.
		const theirs = JSON.stringify({ id: "theirs", pid: 2, at: Date.now() });
		await post(
			p,
			async () => {
				writeFileSync(`${file}.lock`, theirs);
				return ok(1);
			},
			"r0",
		);
		expect(readFileSync(`${file}.lock`, "utf8")).toBe(theirs);
	});

	it("close() mid-refresh aborts the request and frees the lock", async () => {
		const { existsSync } = await import("node:fs");
		const file = mkFile();
		await withTokens(file, "r0");
		const p = new FileOAuthProvider(file, () => {}, {}, "darwin", {
			...FAST,
			refreshMs: 5_000,
		});
		const hang = (_u: string | URL, init?: RequestInit) =>
			new Promise<Response>((_r, rej) =>
				init?.signal?.addEventListener("abort", () =>
					rej(new Error("aborted")),
				),
			);
		const pending = post(p, hang, "r0").catch((e) => e);
		await new Promise((r) => setTimeout(r, 100));
		expect(existsSync(`${file}.lock`)).toBe(true);
		await p.close();
		expect(existsSync(`${file}.lock`)).toBe(false);
		expect(await pending).toBeInstanceOf(Error);
	});
});

describe("rejected / forget (round 2)", () => {
	const mcp = (status: number) => async () => new Response("{}", { status });

	it("an expired access token's 401 alone is not a rejection while a refresh token exists; a 2xx clears it", async () => {
		const file = mkFile();
		await withTokens(file, "r0");
		const p = new FileOAuthProvider(file, () => {}, {}, "darwin", FAST);
		await p.fetch(mcp(401))("https://x.test/mcp", AUTHED);
		expect(p.rejected).toBe(false);
		await post(p, async () => ok(1), "r0");
		await p.fetch(mcp(401))("https://x.test/mcp", AUTHED);
		expect(p.rejected).toBe(true); // refused right after a good refresh
		await p.fetch(mcp(200))("https://x.test/mcp", AUTHED);
		expect(p.rejected).toBe(false);
	});

	it("a refused refresh, or a 401 with nothing to renew, is a rejection", async () => {
		const file = mkFile();
		await withTokens(file, "r0");
		const p = new FileOAuthProvider(file, () => {}, {}, "darwin", FAST);
		await post(
			p,
			async () => Response.json({ error: "invalid_grant" }, { status: 400 }),
			"r0",
		);
		expect(p.rejected).toBe(true);
		const { writeStore } = await import("./store");
		const file2 = mkFile();
		await writeStore(file2, {
			tokens: { access_token: "pat", token_type: "Bearer" },
		});
		const q = new FileOAuthProvider(file2, () => {}, {}, "darwin", FAST);
		await q.fetch(mcp(401))("https://x.test/mcp", AUTHED);
		expect(q.rejected).toBe(true);
	});

	it("forget() and invalidateCredentials('tokens') keep tokens another process just refreshed", async () => {
		const file = mkFile();
		await withTokens(file, "r0");
		const p = new FileOAuthProvider(file, () => {}, {}, "darwin", FAST);
		await post(
			p,
			async () => Response.json({ error: "invalid_grant" }, { status: 400 }),
			"r0",
		);
		await withTokens(file, "r9", "newer");
		await p.forget();
		await p.invalidateCredentials("tokens");
		expect((await readStore(file)).tokens?.refresh_token).toBe("r9");
		// ...but clears the very token that was refused.
		await withTokens(file, "r0");
		await p.forget();
		expect((await readStore(file)).tokens).toBeUndefined();
	});
});

describe("breaking a stale lock (round 3)", () => {
	it("never deletes a live lock whose id it did not see as stale", async () => {
		const { readFileSync, writeFileSync, utimesSync, readdirSync } =
			await import("node:fs");
		const file = mkFile();
		const path = `${file}.lock`;
		writeFileSync(path, JSON.stringify({ id: "live", pid: 1, at: Date.now() }));
		// The caller judged lock "S" (old) stale, but "live" replaced it in the meantime.
		await breakStale(path, { id: "S", mtimeMs: Date.now() - 120_000 });
		expect(JSON.parse(readFileSync(path, "utf8")).id).toBe("live");
		expect(
			readdirSync(join(file, "..")).filter((f) => f.endsWith(".stale")),
		).toEqual([]);
		// Same id but a different mtime is not the lock that was judged either.
		const old = new Date(Date.now() - 120_000);
		utimesSync(path, old, old);
		const st = (await import("node:fs")).statSync(path);
		await breakStale(path, { id: "live", mtimeMs: st.mtimeMs - 5_000 });
		expect(JSON.parse(readFileSync(path, "utf8")).id).toBe("live");
		// The very lock that was judged goes away.
		await breakStale(path, { id: "live", mtimeMs: st.mtimeMs });
		expect((await import("node:fs")).existsSync(path)).toBe(false);
	});

	it("two waiters on one stale lock never refresh at the same time", async () => {
		const { writeFileSync, utimesSync } = await import("node:fs");
		for (let round = 0; round < 5; round++) {
			const file = mkFile();
			await withTokens(file, "r0");
			writeFileSync(
				`${file}.lock`,
				JSON.stringify({ id: "dead", pid: 1, at: 0 }),
			);
			const old = new Date(Date.now() - 60_000);
			utimesSync(`${file}.lock`, old, old);
			let active = 0;
			let max = 0;
			const failing = async () => {
				active++;
				max = Math.max(max, active);
				await new Promise((r) => setTimeout(r, 60));
				active--;
				return new Response("{}", { status: 500 });
			};
			const t = { waitMs: 3_000, staleMs: 1_000, refreshMs: 500 };
			const a = new FileOAuthProvider(file, () => {}, {}, "darwin", t);
			const b = new FileOAuthProvider(file, () => {}, {}, "darwin", t);
			await Promise.all([post(a, failing, "r0"), post(b, failing, "r0")]);
			expect(max).toBe(1);
		}
	});

	it("two concurrent refreshes in one process are both released by close()", async () => {
		const { existsSync } = await import("node:fs");
		const file = mkFile();
		await withTokens(file, "r0");
		const lock = `${file}.lock`;
		const t = { waitMs: 3_000, staleMs: 10_000, refreshMs: 5_000 };
		const p = new FileOAuthProvider(file, () => {}, {}, "darwin", t);
		let fetched = 0;
		const hang = (_u: string | URL, init?: RequestInit) =>
			new Promise<Response>((_r, rej) => {
				fetched++;
				const stop = () => rej(new Error("aborted"));
				if (init?.signal?.aborted) stop();
				init?.signal?.addEventListener("abort", stop);
			});
		const locking = vi.spyOn(
			p as unknown as { lock(): Promise<() => Promise<void>> },
			"lock",
		);
		const one = post(p, hang, "r0").catch((e) => e);
		await vi.waitFor(() => expect(fetched).toBe(1));
		// A second refresh queues on the lock the first one holds.
		const two = post(p, hang, "r0").catch((e) => e);
		await vi.waitFor(() => expect(locking).toHaveBeenCalledTimes(2));
		await p.close();
		expect(existsSync(lock)).toBe(false);
		expect(await one).toBeInstanceOf(Error);
		expect(await two).toBeInstanceOf(Error);
		// The queued refresh never took the lock after close(), nor reached the server.
		expect(fetched).toBe(1);
		expect(existsSync(lock)).toBe(false);
	});
});
