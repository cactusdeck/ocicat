import { describe, expect, it, vi } from "vitest";
import {
	makeTestApp,
	SETUP_BODY,
	TEST_SESSION_COOKIE,
	type TestApp,
	type TestClient,
} from "../../testing/client";

type ErrorBody = {
	error: {
		code: string;
		message: string;
		details?: {
			retryAfterSeconds?: number;
			issues?: { path: (string | number)[] }[];
		};
	};
};

async function setupDone(t: TestApp, client: TestClient = t.client()) {
	const res = await client.post<{ user: { id: string; email: string } }>(
		"/setup",
		SETUP_BODY,
	);
	expect(res.status).toBe(201);
	return client;
}

describe("GET /instance", () => {
	it("says the installation's time zone (OCICAT_TIMEZONE)", async () => {
		const t = await makeTestApp({ timeZone: "America/Lima" });
		const res = await t.client().get<{ timeZone: string }>("/instance");
		expect(res.body.timeZone).toBe("America/Lima");
	});
});

describe("POST /setup with a setup token", () => {
	const TOKEN = "tok-3f9a1c7e5b2d4a60";
	const publicUrl = "https://board.example.com";

	it("announces that a token is required, never the token", async () => {
		const t = await makeTestApp({ publicUrl }, { setupToken: TOKEN });
		const res = await t
			.client()
			.get<{ setupTokenRequired: boolean }>("/instance");
		expect(res.body.setupTokenRequired).toBe(true);
		expect(res.text).not.toContain(TOKEN);
	});

	it("announces nothing is needed when no token was issued", async () => {
		const t = await makeTestApp();
		const res = await t
			.client()
			.get<{ setupTokenRequired: boolean }>("/instance");
		expect(res.body.setupTokenRequired).toBe(false);
	});

	it("refuses a missing token with 403 setup_token_required and creates nothing", async () => {
		const t = await makeTestApp({ publicUrl }, { setupToken: TOKEN });
		const res = await t.client().post<ErrorBody>("/setup", SETUP_BODY);
		expect(res.status).toBe(403);
		expect(res.body.error.code).toBe("setup_token_required");
		expect(res.res.headers.get("set-cookie")).toBeNull();
		const info = await t.client().get<{ setupDone: boolean }>("/instance");
		expect(info.body.setupDone).toBe(false);
	});

	it("refuses a wrong, empty or non-string token before validating anything else", async () => {
		const t = await makeTestApp({ publicUrl }, { setupToken: TOKEN });
		for (const setupToken of ["nope", "", TOKEN.toUpperCase(), 7, [TOKEN]]) {
			const res = await t
				.client()
				.post<ErrorBody>("/setup", { name: "x", setupToken });
			expect(res.status).toBe(403);
			expect(res.body.error.code).toBe("setup_token_required");
		}
	});

	it("accepts the right token, creates the instance and signs in", async () => {
		const t = await makeTestApp({ publicUrl }, { setupToken: TOKEN });
		const c = t.client();
		const res = await c.post<{ user: { email: string } }>("/setup", {
			...SETUP_BODY,
			setupToken: TOKEN,
		});
		expect(res.status).toBe(201);
		expect(res.body.user.email).toBe("ana@example.com");
		expect(res.text).not.toContain(TOKEN);
		expect((await c.get("/auth/me")).status).toBe(200);
		const info = await c.get<{ setupTokenRequired: boolean }>("/instance");
		expect(info.body.setupTokenRequired).toBe(false);
	});

	it("the token is useless after setup", async () => {
		const t = await makeTestApp({ publicUrl }, { setupToken: TOKEN });
		await t.client().post("/setup", { ...SETUP_BODY, setupToken: TOKEN });
		const again = await t.client().post<ErrorBody>("/setup", {
			...SETUP_BODY,
			email: "b@example.com",
			setupToken: TOKEN,
		});
		expect(again.status).toBe(409);
		expect(again.body.error.code).toBe("conflict");
	});

	it("guesses are rate-limited like login", async () => {
		const t = await makeTestApp({ publicUrl }, { setupToken: TOKEN });
		const c = t.client();
		for (let i = 0; i < 10; i++)
			expect(
				(await c.post("/setup", { ...SETUP_BODY, setupToken: `guess-${i}` }))
					.status,
			).toBe(403);
		const blocked = await c.post<ErrorBody>("/setup", {
			...SETUP_BODY,
			setupToken: TOKEN,
		});
		expect(blocked.status).toBe(429);
	});

	it("needs no token when none was issued (localhost, development)", async () => {
		const t = await makeTestApp({ publicUrl: "http://localhost:3099" });
		expect((await t.client().post("/setup", SETUP_BODY)).status).toBe(201);
	});

	it("keeps the token out of the setup service input", async () => {
		const t = await makeTestApp({ publicUrl }, { setupToken: TOKEN });
		const res = await t
			.client()
			.post<{ user: Record<string, unknown> }>("/setup", {
				...SETUP_BODY,
				setupToken: TOKEN,
				locale: "en",
			});
		expect(res.body.user.locale).toBe("en");
	});
});

describe("POST /auth/login replaces the current session", () => {
	it("ends the session the request arrived with", async () => {
		const t = await makeTestApp();
		const c = await setupDone(t);
		const first = c.cookies.get(TEST_SESSION_COOKIE) ?? "";
		const login = await c.post("/auth/login", {
			email: SETUP_BODY.email,
			password: SETUP_BODY.password,
		});
		expect(login.status).toBe(200);
		expect(c.cookies.get(TEST_SESSION_COOKIE)).not.toBe(first);
		const old = t.client();
		old.cookies.set(TEST_SESSION_COOKIE, first);
		expect((await old.get("/auth/me")).status).toBe(401);
		expect((await c.get("/auth/me")).status).toBe(200);
	});
});

describe("POST /setup", () => {
	it("creates the instance, answers 201 and sets the session cookie", async () => {
		const t = await makeTestApp();
		const res = await t.client().post<{
			user: { email: string; isInstanceAdmin: boolean };
			workspace: { slug: string };
		}>("/setup", SETUP_BODY);
		expect(res.status).toBe(201);
		expect(res.body.user).toMatchObject({
			email: "ana@example.com",
			isInstanceAdmin: true,
		});
		expect(res.body.workspace.slug).toBe("team-one");
		const cookie = res.res.headers.get("set-cookie") ?? "";
		expect(cookie.startsWith(`${TEST_SESSION_COOKIE}=`)).toBe(true);
		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("SameSite=Lax");
		expect(JSON.stringify(res.body)).not.toContain("sessionToken");
	});

	it("answers 409 when the instance is already set up", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const res = await t.client().post<ErrorBody>("/setup", SETUP_BODY);
		expect(res.status).toBe(409);
		expect(res.body.error.code).toBe("conflict");
	});

	it("rejects an invalid body with 422 and the failing path", async () => {
		const t = await makeTestApp();
		const res = await t
			.client()
			.post<ErrorBody>("/setup", { ...SETUP_BODY, email: "not-an-email" });
		expect(res.status).toBe(422);
		expect(res.body.error.code).toBe("validation");
		expect(res.body.error.details?.issues?.[0]?.path).toEqual(["email"]);
	});

	it("is limited to 10 attempts per IP in 15 minutes", async () => {
		const t = await makeTestApp();
		const c = t.client();
		for (let i = 0; i < 10; i++) {
			expect((await c.post("/setup", {})).status).toBe(422);
		}
		const res = await c.post<ErrorBody>("/setup", {});
		expect(res.status).toBe(429);
		expect(res.body.error.details?.retryAfterSeconds).toBeGreaterThan(0);
	});
});

describe("GET /auth/me", () => {
	it("answers 401 without a cookie", async () => {
		const t = await makeTestApp();
		const res = await t.client().get<ErrorBody>("/auth/me");
		expect(res.status).toBe(401);
		expect(res.body.error.code).toBe("unauthenticated");
	});

	it("returns the MeDTO for a signed-in user", async () => {
		const t = await makeTestApp();
		const c = await setupDone(t);
		const res = await c.get<{
			user: { email: string };
			workspaces: { workspace: { slug: string }; role: string }[];
		}>("/auth/me");
		expect(res.status).toBe(200);
		expect(res.body.user.email).toBe("ana@example.com");
		expect(res.body.workspaces.map((w) => w.workspace.slug)).toEqual([
			"team-one",
		]);
	});
});

describe("PATCH /auth/me", () => {
	it("updates the profile", async () => {
		const t = await makeTestApp();
		const c = await setupDone(t);
		const res = await c.patch<{ name: string; theme: string }>("/auth/me", {
			name: "Ana Maria",
			theme: "dark",
		});
		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({ name: "Ana Maria", theme: "dark" });
	});

	it("answers 401 without a session", async () => {
		const t = await makeTestApp();
		const res = await t.client().patch("/auth/me", { name: "X" });
		expect(res.status).toBe(401);
	});

	it("rejects an invalid theme with 422", async () => {
		const t = await makeTestApp();
		const c = await setupDone(t);
		const res = await c.patch<ErrorBody>("/auth/me", { theme: "neon" });
		expect(res.status).toBe(422);
		expect(res.body.error.details?.issues?.[0]?.path).toEqual(["theme"]);
	});
});

describe("POST /auth/password", () => {
	it("changes the password (204) and keeps this session, ending the others", async () => {
		const t = await makeTestApp();
		const a = await setupDone(t);
		const b = t.client({ ip: "203.0.113.9" });
		expect(
			(
				await b.post("/auth/login", {
					email: SETUP_BODY.email,
					password: SETUP_BODY.password,
				})
			).status,
		).toBe(200);
		const res = await a.post("/auth/password", {
			currentPassword: SETUP_BODY.password,
			newPassword: "another long password",
		});
		expect(res.status).toBe(204);
		expect((await a.get("/auth/me")).status).toBe(200);
		expect((await b.get("/auth/me")).status).toBe(401);
		const fresh = await t.client().post("/auth/login", {
			email: SETUP_BODY.email,
			password: "another long password",
		});
		expect(fresh.status).toBe(200);
	});

	it("limits attempts to 5 per user in 15 minutes", async () => {
		const t = await makeTestApp();
		const a = await setupDone(t);
		const wrong = {
			currentPassword: "bad",
			newPassword: "another long password",
		};
		for (let i = 0; i < 5; i++) {
			expect((await a.post("/auth/password", wrong)).status).toBe(422);
		}
		const res = await a.post<ErrorBody>("/auth/password", {
			currentPassword: SETUP_BODY.password,
			newPassword: "another long password",
		});
		expect(res.status).toBe(429);
		expect(res.body.error.code).toBe("rate_limited");
		expect(res.body.error.details?.retryAfterSeconds).toBeGreaterThan(0);
		t.clock.now += 15 * 60 * 1000 + 1;
		expect(
			(
				await a.post("/auth/password", {
					currentPassword: SETUP_BODY.password,
					newPassword: "another long password",
				})
			).status,
		).toBe(204);
	});

	it("answers 401 without a session", async () => {
		const t = await makeTestApp();
		const res = await t
			.client()
			.post("/auth/password", { currentPassword: "a", newPassword: "b" });
		expect(res.status).toBe(401);
	});

	it("rejects a wrong current password with 422 naming the field", async () => {
		const t = await makeTestApp();
		const c = await setupDone(t);
		const res = await c.post<ErrorBody>("/auth/password", {
			currentPassword: "incorrecta",
			newPassword: "another long password",
		});
		expect(res.status).toBe(422);
		expect(res.body.error.details).toMatchObject({ field: "currentPassword" });
	});
});

describe("POST /auth/login and /auth/logout", () => {
	it("logs in, sets the cookie and returns the user", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const c = t.client();
		const res = await c.post<{ email: string }>("/auth/login", {
			email: " ANA@example.com ",
			password: SETUP_BODY.password,
		});
		expect(res.status).toBe(200);
		expect(res.body.email).toBe("ana@example.com");
		expect(res.res.headers.get("set-cookie")).toContain("HttpOnly");
		expect((await c.get("/auth/me")).status).toBe(200);
	});

	it("answers 401 for wrong credentials", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const res = await t.client().post<ErrorBody>("/auth/login", {
			email: SETUP_BODY.email,
			password: "bad",
		});
		expect(res.status).toBe(401);
		expect(res.body.error.code).toBe("unauthenticated");
	});

	it("limits failures to 5 per email+IP: the 6th gets 429, another IP still logs in", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const bad = { email: SETUP_BODY.email, password: "bad" };
		const c = t.client({ ip: "198.51.100.7" });
		for (let i = 0; i < 5; i++) {
			expect((await c.post("/auth/login", bad)).status).toBe(401);
		}
		const sixth = await c.post<ErrorBody>("/auth/login", bad);
		expect(sixth.status).toBe(429);
		expect(sixth.body.error.code).toBe("rate_limited");
		expect(sixth.body.error.details?.retryAfterSeconds).toBeGreaterThan(0);
		// Even the right password is refused from the blocked pair...
		const blocked = await c.post("/auth/login", {
			email: SETUP_BODY.email,
			password: SETUP_BODY.password,
		});
		expect(blocked.status).toBe(429);
		// ...but the owner on another IP is unaffected.
		const other = await t.client({ ip: "198.51.100.8" }).post("/auth/login", {
			email: SETUP_BODY.email,
			password: SETUP_BODY.password,
		});
		expect(other.status).toBe(200);
	});

	it("limits failed logins per IP across emails to 100 in 15 minutes; a success is given back", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const c = t.client({ ip: "198.51.100.7" });
		const ok = { email: SETUP_BODY.email, password: SETUP_BODY.password };
		// Successful logins never use up the address's budget.
		for (let i = 0; i < 3; i++)
			expect((await c.post("/auth/login", ok)).status).toBe(200);
		for (let i = 0; i < 100; i++) {
			const res = await c.post("/auth/login", {
				email: `nobody${i}@example.com`,
				password: "bad",
			});
			expect(res.status).toBe(401);
		}
		const next = await c.post<ErrorBody>("/auth/login", {
			email: "someone-else@example.com",
			password: "bad",
		});
		expect(next.status).toBe(429);
		expect(next.body.error.code).toBe("rate_limited");
		expect((await c.post("/auth/login", ok)).status).toBe(429);
		// Another address is not affected.
		expect(
			(await t.client({ ip: "198.51.100.8" }).post("/auth/login", ok)).status,
		).toBe(200);
		t.clock.now += 15 * 60 * 1000 + 1;
		expect((await c.post("/auth/login", ok)).status).toBe(200);
	});

	it("limits failures per account across addresses to 30 in 5 minutes, without burning the owner's own budget", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const bad = { email: SETUP_BODY.email, password: "bad" };
		const ok = { email: SETUP_BODY.email, password: SETUP_BODY.password };
		// Six addresses, five failures each: the account's 30.
		for (let a = 0; a < 6; a++) {
			const c = t.client({ ip: `198.51.100.${10 + a}` });
			for (let i = 0; i < 5; i++)
				expect((await c.post("/auth/login", bad)).status).toBe(401);
			// A blocked address adds nothing to the account's count.
			expect((await c.post("/auth/login", bad)).status).toBe(429);
		}
		const owner = t.client({ ip: "198.51.100.99" });
		for (let i = 0; i < 6; i++) {
			const res = await owner.post<ErrorBody>("/auth/login", ok);
			expect(res.status).toBe(429);
			expect(res.body.error.details?.retryAfterSeconds).toBeLessThanOrEqual(
				5 * 60,
			);
		}
		// Another account is not affected.
		const other = await t
			.client({ ip: "198.51.100.10" })
			.post("/auth/login", { email: "nobody@example.com", password: "bad" });
		expect(other.status).toBe(401);
		// Five minutes later the owner signs in: the refusals did not spend their address's budget.
		t.clock.now += 5 * 60 * 1000 + 1;
		expect((await owner.post("/auth/login", ok)).status).toBe(200);
	});

	it("a network that floods the sign-in limits is refused alone: another network still signs in", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const ok = { email: SETUP_BODY.email, password: SETUP_BODY.password };
		// One IPv6 /48 has used 1,000 /64s (its share of keys) in this window.
		for (let i = 0; i < 1000; i++)
			t.limits.loginIp.hit(`2001:db8:9:${i.toString(16)}::/64`);
		const sameNetwork = await t
			.client({ ip: "2001:db8:9:ffff::1" })
			.post<ErrorBody>("/auth/login", ok);
		expect(sameNetwork.status).toBe(429);
		expect(sameNetwork.body.error.code).toBe("rate_limited");
		expect(
			(await t.client({ ip: "2001:db8:a:1::1" }).post("/auth/login", ok))
				.status,
		).toBe(200);
		expect(
			(await t.client({ ip: "198.51.100.7" }).post("/auth/login", ok)).status,
		).toBe(200);
	});

	it("a network the account signed in from in the last 30 days is exempt from the per-account limit", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const bad = { email: SETUP_BODY.email, password: "bad" };
		const ok = { email: SETUP_BODY.email, password: SETUP_BODY.password };
		const home = t.client({ ip: "192.0.2.10" });
		expect((await home.post("/auth/login", ok)).status).toBe(200);
		t.clock.now += 29 * 24 * 60 * 60 * 1000;
		for (let a = 0; a < 6; a++) {
			const c = t.client({ ip: `198.51.100.${10 + a}` });
			for (let i = 0; i < 5; i++) await c.post("/auth/login", bad);
		}
		// Locked for new networks...
		expect(
			(await t.client({ ip: "203.0.113.50" }).post("/auth/login", ok)).status,
		).toBe(429);
		// ...but the owner's network still gets in (another address of it too).
		expect((await home.post("/auth/login", ok)).status).toBe(200);
		expect(
			(await t.client({ ip: "192.0.2.11" }).post("/auth/login", ok)).status,
		).toBe(200);
		// The exemption lasts 30 days from the last success.
		t.clock.now += 30 * 24 * 60 * 60 * 1000 + 1;
		for (let a = 0; a < 6; a++) {
			const c = t.client({ ip: `198.51.101.${10 + a}` });
			for (let i = 0; i < 5; i++) await c.post("/auth/login", bad);
		}
		expect((await home.post("/auth/login", ok)).status).toBe(429);
	});

	it("on a network the account signed in from, an email+IP counter that cannot be kept is replaced by the per-account one", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const bad = { email: SETUP_BODY.email, password: "bad" };
		const ok = { email: SETUP_BODY.email, password: SETUP_BODY.password };
		for (const ip of ["192.0.2.10", "203.0.113.5"])
			expect((await t.client({ ip }).post("/auth/login", ok)).status).toBe(200);
		// The network holds its 1,000 email+IP counters (other emails).
		for (let i = 0; i < 1000; i++)
			t.limits.login.hit(`other${i}|192.0.2.${20 + (i % 200)}`);
		// From there, the account's attempts are let through and counted per
		// account (30 every 5 minutes), although it signed in from there.
		const neighbour = t.client({ ip: "192.0.2.11" });
		for (let i = 0; i < 30; i++)
			expect((await neighbour.post("/auth/login", bad)).status).toBe(401);
		const refused = await neighbour.post<ErrorBody>("/auth/login", bad);
		expect(refused.status).toBe(429);
		expect(refused.body.error.code).toBe("rate_limited");
		// Another account is not affected.
		expect(
			(
				await t
					.client({ ip: "192.0.2.12" })
					.post("/auth/login", { email: "nobody@example.com", password: "bad" })
			).status,
		).toBe(401);
		// Another known network, whose email+IP counter is kept, stays exempt.
		expect(
			(await t.client({ ip: "203.0.113.5" }).post("/auth/login", ok)).status,
		).toBe(200);
		t.clock.now += 5 * 60 * 1000 + 1;
		expect((await neighbour.post("/auth/login", ok)).status).toBe(200);
	});

	it("an attempt refused by the email+IP or the per-account limit does not spend the address's 100", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const c = t.client({ ip: "198.51.100.7" });
		const bad = { email: SETUP_BODY.email, password: "bad" };
		for (let i = 0; i < 5; i++)
			expect((await c.post("/auth/login", bad)).status).toBe(401);
		for (let i = 0; i < 100; i++)
			expect((await c.post("/auth/login", bad)).status).toBe(429);
		// Another account locked from other addresses: this one is refused too.
		const locked = { email: "nobody@example.com", password: "bad" };
		for (let a = 0; a < 6; a++) {
			const o = t.client({ ip: `203.0.113.${20 + a}` });
			for (let i = 0; i < 5; i++) await o.post("/auth/login", locked);
		}
		for (let i = 0; i < 20; i++)
			expect((await c.post("/auth/login", locked)).status).toBe(429);
		// 95 more real failures from this address are still answered 401.
		for (let i = 0; i < 95; i++)
			expect(
				(
					await c.post("/auth/login", {
						email: `x${i}@example.com`,
						password: "bad",
					})
				).status,
			).toBe(401);
	});

	it("normalizes the email in the limiter key and resets after the window", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const c = t.client({ ip: "198.51.100.7" });
		const variants = ["ana@example.com", "ANA@example.com", " Ana@Example.com"];
		for (let i = 0; i < 5; i++) {
			await c.post("/auth/login", {
				email: variants[i % 3],
				password: "bad",
			});
		}
		expect(
			(
				await c.post("/auth/login", {
					email: "aNa@example.com",
					password: "bad",
				})
			).status,
		).toBe(429);
		t.clock.now += 15 * 60 * 1000 + 1;
		expect(
			(
				await c.post("/auth/login", {
					email: SETUP_BODY.email,
					password: SETUP_BODY.password,
				})
			).status,
		).toBe(200);
	});

	it("a successful login clears the failure counter", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const c = t.client({ ip: "198.51.100.7" });
		const bad = { email: SETUP_BODY.email, password: "bad" };
		for (let i = 0; i < 4; i++) await c.post("/auth/login", bad);
		const ok = { email: SETUP_BODY.email, password: SETUP_BODY.password };
		expect((await c.post("/auth/login", ok)).status).toBe(200);
		for (let i = 0; i < 4; i++) {
			expect((await c.post("/auth/login", bad)).status).toBe(401);
		}
	});

	it("ignores X-Forwarded-For unless trustProxy is on", async () => {
		const off = await makeTestApp();
		await setupDone(off);
		const bad = { email: SETUP_BODY.email, password: "bad" };
		const c = off.client({ ip: "198.51.100.7" });
		for (let i = 0; i < 5; i++) {
			await c.post("/auth/login", bad, { "x-forwarded-for": `10.0.0.${i}` });
		}
		expect(
			(await c.post("/auth/login", bad, { "x-forwarded-for": "10.0.0.99" }))
				.status,
		).toBe(429);
	});

	it("by default (auto) trusts X-Forwarded-For from a private peer only", async () => {
		const t = await makeTestApp({ trustProxy: "auto" });
		await setupDone(t);
		const bad = { email: SETUP_BODY.email, password: "bad" };
		const behindProxy = t.client({ ip: "10.0.0.2" });
		for (let i = 0; i < 5; i++)
			await behindProxy.post("/auth/login", bad, {
				"x-forwarded-for": `203.0.113.${i}, 198.51.100.5`,
			});
		// Same client address behind the proxy: blocked. Another client: not.
		expect(
			(
				await behindProxy.post("/auth/login", bad, {
					"x-forwarded-for": "203.0.113.99, 198.51.100.5",
				})
			).status,
		).toBe(429);
		expect(
			(
				await behindProxy.post("/auth/login", bad, {
					"x-forwarded-for": "203.0.113.99, 198.51.100.6",
				})
			).status,
		).toBe(401);
		// A public peer cannot choose its bucket with the header.
		const direct = t.client({ ip: "198.51.100.77" });
		for (let i = 0; i < 5; i++)
			await direct.post("/auth/login", bad, {
				"x-forwarded-for": `203.0.113.${i}`,
			});
		expect(
			(
				await direct.post("/auth/login", bad, {
					"x-forwarded-for": "203.0.113.200",
				})
			).status,
		).toBe(429);
	});

	it("with OCICAT_TRUST_PROXY=0 even a private peer's header is ignored", async () => {
		const t = await makeTestApp({ trustProxy: false });
		await setupDone(t);
		const bad = { email: SETUP_BODY.email, password: "bad" };
		const c = t.client({ ip: "10.0.0.2" });
		for (let i = 0; i < 5; i++)
			await c.post("/auth/login", bad, { "x-forwarded-for": `1.1.1.${i}` });
		expect(
			(await c.post("/auth/login", bad, { "x-forwarded-for": "1.1.1.99" }))
				.status,
		).toBe(429);
	});

	it("with trustProxy, buckets by the right-most hop and ignores a spoofed left-most", async () => {
		const on = await makeTestApp({ trustProxy: true });
		await setupDone(on);
		const bad = { email: SETUP_BODY.email, password: "bad" };
		const d = on.client({ ip: "198.51.100.7" });
		for (let i = 0; i < 5; i++) {
			await d.post("/auth/login", bad, {
				"x-forwarded-for": `10.0.0.${i}, 203.0.113.50`,
			});
		}
		// A new spoofed left-most value does not escape the bucket...
		expect(
			(
				await d.post("/auth/login", bad, {
					"x-forwarded-for": "10.9.9.9, 203.0.113.50",
				})
			).status,
		).toBe(429);
		// ...while a different real client (right-most) has its own.
		expect(
			(
				await d.post("/auth/login", bad, {
					"x-forwarded-for": "10.0.0.1, 203.0.113.51",
				})
			).status,
		).toBe(401);
	});

	it("with trustProxy, a garbage right-most value falls back to the socket address", async () => {
		const on = await makeTestApp({ trustProxy: true });
		await setupDone(on);
		const bad = { email: SETUP_BODY.email, password: "bad" };
		const d = on.client({ ip: "198.51.100.7" });
		for (let i = 0; i < 5; i++) {
			await d.post("/auth/login", bad, {
				"x-forwarded-for": `${"x".repeat(50 + i)}`,
			});
		}
		expect(
			(await d.post("/auth/login", bad, { "x-forwarded-for": "not-an-ip" }))
				.status,
		).toBe(429);
		expect((await d.post("/auth/login", bad)).status).toBe(429);
	});

	it("shares one bucket across a whole IPv6 /64", async () => {
		const on = await makeTestApp({ trustProxy: true });
		await setupDone(on);
		const bad = { email: SETUP_BODY.email, password: "bad" };
		const d = on.client();
		for (let i = 0; i < 5; i++) {
			await d.post("/auth/login", bad, {
				"x-forwarded-for": `2001:db8:1:2::${i + 1}`,
			});
		}
		expect(
			(
				await d.post("/auth/login", bad, {
					"x-forwarded-for": "2001:db8:1:2:ffff:ffff:ffff:ffff",
				})
			).status,
		).toBe(429);
		expect(
			(
				await d.post("/auth/login", bad, {
					"x-forwarded-for": "2001:db8:1:3::1",
				})
			).status,
		).toBe(401);
	});

	it("does not build a giant limiter key from a giant email", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const keys: string[] = [];
		const original = t.limits.login.hit;
		t.limits.login.hit = (key: string) => {
			keys.push(key);
			return original(key);
		};
		await t.client().post("/auth/login", {
			email: `${"a".repeat(90_000)}@example.com`,
			password: "bad",
		});
		await t.client().post("/auth/login", { email: 42, password: "bad" });
		await t.client().post("/auth/login", "null");
		expect(keys).toHaveLength(3);
		for (const key of keys) expect(key.length).toBeLessThan(200);
	});

	it("logout answers 204, clears the cookie and ends the session", async () => {
		const t = await makeTestApp();
		const c = await setupDone(t);
		const token = c.cookies.get(TEST_SESSION_COOKIE) ?? "";
		const res = await c.post("/auth/logout", {});
		expect(res.status).toBe(204);
		const cookie = res.res.headers.get("set-cookie") ?? "";
		expect(cookie).toContain(`${TEST_SESSION_COOKIE}=;`);
		expect(cookie).toContain("Max-Age=0");
		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("SameSite=Lax");
		expect(cookie).toContain("Path=/");
		expect(cookie).toContain("Secure");
		const replay = await t
			.client()
			.get("/auth/me", { cookie: `${TEST_SESSION_COOKIE}=${token}` });
		expect(replay.status).toBe(401);
	});

	it("logout without a session is still 204", async () => {
		const t = await makeTestApp();
		expect((await t.client().post("/auth/logout", {})).status).toBe(204);
	});
});

describe("password reset by email", () => {
	it("answers 204 for known and unknown emails alike and mails the known one", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const c = t.client();
		const known = await c.post("/auth/password-reset/request", {
			email: SETUP_BODY.email,
		});
		const unknown = await c.post("/auth/password-reset/request", {
			email: "nobody@example.com",
		});
		expect(known.status).toBe(204);
		expect(unknown.status).toBe(204);
		await vi.waitFor(() => expect(t.ctx.sent).toHaveLength(1));
	});

	it("rejects an invalid email with 422", async () => {
		const t = await makeTestApp();
		const res = await t
			.client()
			.post<ErrorBody>("/auth/password-reset/request", { email: "x" });
		expect(res.status).toBe(422);
	});

	it("is limited to 5 requests per IP in 15 minutes", async () => {
		const t = await makeTestApp();
		const c = t.client();
		for (let i = 0; i < 5; i++) {
			expect(
				(
					await c.post("/auth/password-reset/request", {
						email: `u${i}@example.com`,
					})
				).status,
			).toBe(204);
		}
		const res = await c.post<ErrorBody>("/auth/password-reset/request", {
			email: "u9@example.com",
		});
		expect(res.status).toBe(429);
		expect(res.body.error.details?.retryAfterSeconds).toBeGreaterThan(0);
		const other = await t
			.client({ ip: "198.51.100.50" })
			.post("/auth/password-reset/request", { email: "u9@example.com" });
		expect(other.status).toBe(204);
	});

	it("confirms with the mailed token, then the new password works", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const c = t.client();
		await c.post("/auth/password-reset/request", { email: SETUP_BODY.email });
		await vi.waitFor(() => expect(t.ctx.sent).toHaveLength(1));
		const token = /\/reset\/([\w-]+)/.exec(t.ctx.sent[0]?.text ?? "")?.[1];
		expect(token).toBeTruthy();
		const res = await c.post("/auth/password-reset/confirm", {
			token,
			password: "new long password",
		});
		expect(res.status).toBe(204);
		const login = await t.client().post("/auth/login", {
			email: SETUP_BODY.email,
			password: "new long password",
		});
		expect(login.status).toBe(200);
	});

	it("answers 410 for a bad token and limits confirms to 10 per IP", async () => {
		const t = await makeTestApp();
		const c = t.client();
		const body = { token: "nope", password: "new long password" };
		for (let i = 0; i < 10; i++) {
			expect((await c.post("/auth/password-reset/confirm", body)).status).toBe(
				410,
			);
		}
		expect((await c.post("/auth/password-reset/confirm", body)).status).toBe(
			429,
		);
	});
});

describe("body handling", () => {
	it("answers 422 with the standard message for malformed JSON", async () => {
		const t = await makeTestApp();
		const res = await t
			.client({ lang: "es" })
			.post<ErrorBody>("/auth/login", "{nope");
		expect(res.status).toBe(422);
		expect(res.body.error.message).toBe(
			"El cuerpo de la petición no es JSON válido",
		);
	});

	it("answers 413 above 100 KB", async () => {
		const t = await makeTestApp();
		const res = await t.client({ lang: "es" }).post<ErrorBody>("/auth/login", {
			email: "a@b.co",
			password: "x".repeat(101 * 1024),
		});
		expect(res.status).toBe(413);
		expect(res.body.error.message).toBe("La petición es demasiado grande");
	});
});
