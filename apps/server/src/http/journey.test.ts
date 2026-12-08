import { describe, expect, it } from "vitest";
import { buildCtx } from "../ctx";
import { openDatabase } from "../db";
import { testConfig } from "../testing";
import {
	createClient,
	makeTestApp,
	SETUP_BODY,
	TEST_SESSION_COOKIE,
} from "../testing/client";
import { createApp } from "./app";

describe("accounts journey over HTTP", () => {
	it("setup -> me -> invite -> accept with a new account -> list members", async () => {
		const t = await makeTestApp();
		const ana = t.client();

		const setup = await ana.post<{ workspace: { slug: string } }>(
			"/setup",
			SETUP_BODY,
		);
		expect(setup.status).toBe(201);
		const me = await ana.get<{ user: { email: string } }>("/auth/me");
		expect(me.body.user.email).toBe(SETUP_BODY.email);

		const invite = await ana.post<{ url: string }>(
			`/workspaces/${setup.body.workspace.slug}/invitations`,
			{ role: "member" },
		);
		const token = invite.body.url.slice(invite.body.url.lastIndexOf("/") + 1);

		const bea = t.client({ ip: "198.51.100.2" });
		const accepted = await bea.post(`/invitations/by-token/${token}/accept`, {
			email: "bea@example.com",
			name: "Bea",
			password: "contraseña de bea",
		});
		expect(accepted.status).toBe(200);

		const members = await ana.get<{ user: { email: string }; role: string }[]>(
			`/workspaces/${setup.body.workspace.slug}/members`,
		);
		expect(members.body.map((m) => [m.user.email, m.role]).sort()).toEqual([
			["ana@example.com", "admin"],
			["bea@example.com", "member"],
		]);
		// An email invitation is single-use (open links stay valid until revoked).
		const named = await ana.post<{ url: string }>(
			`/workspaces/${setup.body.workspace.slug}/invitations`,
			{ email: "carla@example.com", role: "member" },
		);
		const namedToken = named.body.url.slice(
			named.body.url.lastIndexOf("/") + 1,
		);
		const carla = t.client({ ip: "198.51.100.3" });
		expect(
			(
				await carla.post(`/invitations/by-token/${namedToken}/accept`, {
					name: "Carla",
					password: "contraseña de carla",
				})
			).status,
		).toBe(200);
		expect(
			(await carla.get(`/invitations/by-token/${namedToken}`)).status,
		).toBe(410);
	});

	it("rejects a cross-origin POST on real routes with 403", async () => {
		const t = await makeTestApp();
		const evil = t.client({ origin: "https://evil.example" });
		for (const [path, body] of [
			["/setup", SETUP_BODY],
			["/auth/login", { email: SETUP_BODY.email, password: "x" }],
			["/auth/logout", {}],
		] as const) {
			const res = await evil.post<{ error: { code: string } }>(path, body);
			expect(res.status).toBe(403);
			expect(res.body.error.code).toBe("forbidden");
		}
		// Nothing was created by the rejected setup.
		expect((await t.client().post("/setup", SETUP_BODY)).status).toBe(201);
	});

	it("never leaks password hashes, token hashes or session ids in successful bodies", async () => {
		const t = await makeTestApp();
		const ana = t.client();
		const texts: string[] = [];
		const keep = <T extends { text: string; status: number }>(r: T): T => {
			expect(r.status).toBeLessThan(300);
			texts.push(r.text);
			return r;
		};

		const setup = keep(
			await ana.post<{
				user: { id: string };
				workspace: { id: string; slug: string };
			}>("/setup", SETUP_BODY),
		);
		const slug = setup.body.workspace.slug;
		keep(await ana.get("/auth/me"));
		keep(await ana.patch("/auth/me", { name: "Ana B" }));
		keep(await ana.get("/workspaces"));
		keep(await ana.get(`/workspaces/${slug}`));
		const invite = keep(
			await ana.post<{ url: string }>(`/workspaces/${slug}/invitations`, {
				role: "member",
			}),
		);
		keep(await ana.get(`/workspaces/${slug}/invitations`));
		const token = invite.body.url.slice(invite.body.url.lastIndexOf("/") + 1);
		keep(await t.client().get(`/invitations/by-token/${token}`));
		const bea = t.client({ ip: "198.51.100.2" });
		const accepted = keep(
			await bea.post<{ user: { id: string } }>(
				`/invitations/by-token/${token}/accept`,
				{
					email: "bea@example.com",
					name: "Bea",
					password: "contraseña de bea",
				},
			),
		);
		keep(await ana.get(`/workspaces/${slug}/members`));
		const team = keep(
			await ana.post<{ id: string }>(`/workspaces/${slug}/teams`, {
				name: "Diseño",
			}),
		);
		keep(
			await ana.put(`/teams/${team.body.id}/members/${accepted.body.user.id}`),
		);
		keep(await ana.get(`/workspaces/${slug}/teams`));
		keep(
			await ana.post(
				`/workspaces/${slug}/members/${accepted.body.user.id}/password-reset`,
				{},
			),
		);
		const finalClient = t.client({ ip: "198.51.100.3" });
		keep(
			await finalClient.post("/auth/login", {
				email: SETUP_BODY.email,
				password: SETUP_BODY.password,
			}),
		);
		const sessionTokens = [
			ana.cookies.get(TEST_SESSION_COOKIE),
			bea.cookies.get(TEST_SESSION_COOKIE),
			finalClient.cookies.get(TEST_SESSION_COOKIE),
		];
		expect(
			sessionTokens.every((v) => typeof v === "string" && v.length > 10),
		).toBe(true);

		// `hasPassword` is a public flag, not a secret: drop the key name before the word check.
		const all = texts.join("\n").toLowerCase().replaceAll("haspassword", "");
		for (const forbidden of [
			"password",
			"hash",
			"token_hash",
			"tokenhash",
			"sessionid",
			"sessiontoken",
		]) {
			expect(all).not.toContain(forbidden);
		}
		for (const token of sessionTokens) {
			expect(all).not.toContain((token ?? "\u0000").toLowerCase());
		}
	});
});

describe("concurrency on a real file database over HTTP", () => {
	it("serves mixed logins, profile updates and member listings without a 5xx", async () => {
		const config = testConfig();
		const { db, close } = await openDatabase(config);
		try {
			const ctx = buildCtx(config, { db, dialect: "sqlite" });
			const app = createApp({ ctx, config });
			const admin = createClient(app, config.publicUrl);
			const setup = await admin.post<{ workspace: { slug: string } }>(
				"/setup",
				SETUP_BODY,
			);
			expect(setup.status).toBe(201);
			const slug = setup.body.workspace.slug;

			const jobs = Array.from({ length: 30 }, (_, i) => {
				const kind = i % 3;
				if (kind === 0) {
					const c = createClient(app, config.publicUrl, {
						ip: `198.51.100.${i + 1}`,
					});
					return c.post("/auth/login", {
						email: SETUP_BODY.email,
						password: SETUP_BODY.password,
					});
				}
				if (kind === 1) return admin.patch("/auth/me", { name: `Ana ${i}` });
				return admin.get(`/workspaces/${slug}/members`);
			});
			const results = await Promise.all(jobs);
			expect(
				results.map((r) => r.status).filter((s) => s < 200 || s >= 300),
			).toEqual([]);
		} finally {
			await close();
		}
	});
});
