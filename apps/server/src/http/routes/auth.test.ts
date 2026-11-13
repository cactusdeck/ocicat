import { describe, expect, it, vi } from "vitest";
import {
	makeTestApp,
	SETUP_BODY,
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
		expect(res.body.workspace.slug).toBe("equipo-uno");
		const cookie = res.res.headers.get("set-cookie") ?? "";
		expect(cookie).toContain("pulso_session=");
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
			.post<ErrorBody>("/setup", { ...SETUP_BODY, email: "no-es-correo" });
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
			"equipo-uno",
		]);
	});
});

describe("PATCH /auth/me", () => {
	it("updates the profile", async () => {
		const t = await makeTestApp();
		const c = await setupDone(t);
		const res = await c.patch<{ name: string; theme: string }>("/auth/me", {
			name: "Ana María",
			theme: "dark",
		});
		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({ name: "Ana María", theme: "dark" });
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
			newPassword: "otra contraseña larga",
		});
		expect(res.status).toBe(204);
		expect((await a.get("/auth/me")).status).toBe(200);
		expect((await b.get("/auth/me")).status).toBe(401);
		const fresh = await t.client().post("/auth/login", {
			email: SETUP_BODY.email,
			password: "otra contraseña larga",
		});
		expect(fresh.status).toBe(200);
	});

	it("limits attempts to 5 per user in 15 minutes", async () => {
		const t = await makeTestApp();
		const a = await setupDone(t);
		const wrong = {
			currentPassword: "mal",
			newPassword: "otra contraseña larga",
		};
		for (let i = 0; i < 5; i++) {
			expect((await a.post("/auth/password", wrong)).status).toBe(422);
		}
		const res = await a.post<ErrorBody>("/auth/password", {
			currentPassword: SETUP_BODY.password,
			newPassword: "otra contraseña larga",
		});
		expect(res.status).toBe(429);
		expect(res.body.error.code).toBe("rate_limited");
		expect(res.body.error.details?.retryAfterSeconds).toBeGreaterThan(0);
		t.clock.now += 15 * 60 * 1000 + 1;
		expect(
			(
				await a.post("/auth/password", {
					currentPassword: SETUP_BODY.password,
					newPassword: "otra contraseña larga",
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
			newPassword: "otra contraseña larga",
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
			password: "mal",
		});
		expect(res.status).toBe(401);
		expect(res.body.error.code).toBe("unauthenticated");
	});

	it("limits failures to 5 per email+IP: the 6th gets 429, another IP still logs in", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const bad = { email: SETUP_BODY.email, password: "mal" };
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

	it("normalizes the email in the limiter key and resets after the window", async () => {
		const t = await makeTestApp();
		await setupDone(t);
		const c = t.client({ ip: "198.51.100.7" });
		const variants = ["ana@example.com", "ANA@example.com", " Ana@Example.com"];
		for (let i = 0; i < 5; i++) {
			await c.post("/auth/login", {
				email: variants[i % 3],
				password: "mal",
			});
		}
		expect(
			(
				await c.post("/auth/login", {
					email: "aNa@example.com",
					password: "mal",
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
		const bad = { email: SETUP_BODY.email, password: "mal" };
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
		const bad = { email: SETUP_BODY.email, password: "mal" };
		const c = off.client({ ip: "198.51.100.7" });
		for (let i = 0; i < 5; i++) {
			await c.post("/auth/login", bad, { "x-forwarded-for": `10.0.0.${i}` });
		}
		expect(
			(await c.post("/auth/login", bad, { "x-forwarded-for": "10.0.0.99" }))
				.status,
		).toBe(429);
	});

	it("with trustProxy, buckets by the right-most hop and ignores a spoofed left-most", async () => {
		const on = await makeTestApp({ trustProxy: true });
		await setupDone(on);
		const bad = { email: SETUP_BODY.email, password: "mal" };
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
		const bad = { email: SETUP_BODY.email, password: "mal" };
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
		const bad = { email: SETUP_BODY.email, password: "mal" };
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
			original(key);
		};
		await t.client().post("/auth/login", {
			email: `${"a".repeat(90_000)}@example.com`,
			password: "mal",
		});
		await t.client().post("/auth/login", { email: 42, password: "mal" });
		await t.client().post("/auth/login", "null");
		expect(keys).toHaveLength(3);
		for (const key of keys) expect(key.length).toBeLessThan(200);
	});

	it("logout answers 204, clears the cookie and ends the session", async () => {
		const t = await makeTestApp();
		const c = await setupDone(t);
		const token = c.cookies.get("pulso_session") ?? "";
		const res = await c.post("/auth/logout", {});
		expect(res.status).toBe(204);
		const cookie = res.res.headers.get("set-cookie") ?? "";
		expect(cookie).toContain("pulso_session=;");
		expect(cookie).toContain("Max-Age=0");
		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("SameSite=Lax");
		expect(cookie).toContain("Path=/");
		expect(cookie).toContain("Secure");
		const replay = await t
			.client()
			.get("/auth/me", { cookie: `pulso_session=${token}` });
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
			email: "nadie@example.com",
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
			password: "contraseña nueva larga",
		});
		expect(res.status).toBe(204);
		const login = await t.client().post("/auth/login", {
			email: SETUP_BODY.email,
			password: "contraseña nueva larga",
		});
		expect(login.status).toBe(200);
	});

	it("answers 410 for a bad token and limits confirms to 10 per IP", async () => {
		const t = await makeTestApp();
		const c = t.client();
		const body = { token: "nope", password: "contraseña nueva larga" };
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
		const res = await t.client().post<ErrorBody>("/auth/login", "{nope");
		expect(res.status).toBe(422);
		expect(res.body.error.message).toBe(
			"El cuerpo de la petición no es JSON válido",
		);
	});

	it("answers 413 above 100 KB", async () => {
		const t = await makeTestApp();
		const res = await t.client().post<ErrorBody>("/auth/login", {
			email: "a@b.co",
			password: "x".repeat(101 * 1024),
		});
		expect(res.status).toBe(413);
		expect(res.body.error.message).toBe("La petición es demasiado grande");
	});
});
