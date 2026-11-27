import { createTask, setProjectArchived } from "@cactusdeck/pulso-core";
import type { PublicBoardDTO, PublicLinkDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it, vi } from "vitest";
import { bearer, mintToken } from "../../testing/bearer";
import { bootWork } from "../../testing/work";

type ErrorBody = { error: { code: string; message: string } };

/** The token at the end of a public link's URL (never printed). */
const tokenOf = (link: PublicLinkDTO): string =>
	(link.url ?? "").slice((link.url ?? "").lastIndexOf("/") + 1);

const ROBOTS = "noindex, nofollow";

async function boot() {
	const w = await bootWork();
	await createTask(w.t.ctx, w.admin, {
		projectId: w.open.id,
		title: "Portada",
	});
	const created = await w.ana.post<PublicLinkDTO>(
		`/projects/${w.open.id}/public-link`,
	);
	expect(created.status).toBe(201);
	return { ...w, link: created.body, token: tokenOf(created.body) };
}

describe("managing the public link (/projects/:id/public-link)", () => {
	it("an admin creates, reads and turns it off", async () => {
		const { t, ana, open, link } = await boot();
		expect(link.url?.startsWith(`${t.config.publicUrl}/public/`)).toBe(true);
		const got = await ana.get<{ link: PublicLinkDTO | null }>(
			`/projects/${open.id}/public-link`,
		);
		expect(got.status).toBe(200);
		expect(got.body).toEqual({ link });
		const off = await ana.delete(`/projects/${open.id}/public-link`);
		expect(off.status).toBe(204);
		expect(off.text).toBe("");
		expect((await ana.get(`/projects/${open.id}/public-link`)).body).toEqual({
			link: null,
		});
	});

	it("a member gets 403, an outsider to the project 404, nobody 401, a token 403", async () => {
		const { t, ana, bea, ws, open, secret } = await boot();
		for (const [method, body] of [
			["GET", undefined],
			["POST", undefined],
			["DELETE", undefined],
		] as const) {
			const path = `/projects/${open.id}/public-link`;
			expect(
				(await bea.client.request<ErrorBody>(method, path, body)).status,
			).toBe(403);
			expect(
				(
					await bea.client.request<ErrorBody>(
						method,
						`/projects/${secret.id}/public-link`,
					)
				).status,
			).toBe(404);
			expect((await t.client().request(method, path)).status).toBe(401);
			const tok = await mintToken(ana, ws.id, { name: `w-${method}` });
			const res = await t
				.client({ origin: null })
				.request<ErrorBody>(method, path, body, bearer(tok.token));
			expect(res.status).toBe(403);
			expect(res.body.error.code).toBe("forbidden");
		}
	});

	it("creating on an archived project is 409", async () => {
		const { t, ana, admin, open } = await boot();
		await setProjectArchived(t.ctx, admin, open.id, true);
		const res = await ana.post<ErrorBody>(`/projects/${open.id}/public-link`);
		expect(res.status).toBe(409);
	});
});

describe("GET /api/v1/public/boards/:token", () => {
	it("answers without a session and without Origin, not indexable, no referrer, no cookie, no CORS", async () => {
		const { t, token } = await boot();
		const anon = t.client({ origin: null });
		const res = await anon.get<PublicBoardDTO>(`/public/boards/${token}`);
		expect(res.status).toBe(200);
		expect(res.body.project.key).toBe("OPN");
		expect(
			res.body.columns.flatMap((c) => c.cards.map((card) => card.title)),
		).toEqual(["Portada"]);
		expect(res.res.headers.get("x-robots-tag")).toBe(ROBOTS);
		expect(res.res.headers.get("cache-control")).toBe("no-store");
		expect(res.res.headers.get("referrer-policy")).toBe("no-referrer");
		expect(res.res.headers.getSetCookie()).toEqual([]);
		// Another site asking: still no CORS header, so its script cannot read it.
		const foreign = await t
			.client({ origin: "https://evil.example" })
			.get(`/public/boards/${token}`);
		expect(foreign.status).toBe(200);
		for (const [name] of foreign.res.headers)
			expect(name.startsWith("access-control-")).toBe(false);
	});

	it("a signed-in visitor's cookie changes nothing and is not refreshed", async () => {
		const { ana, token } = await boot();
		const res = await ana.get(`/public/boards/${token}`);
		expect(res.status).toBe(200);
		expect(res.res.headers.getSetCookie()).toEqual([]);
	});

	it("the 404 is byte for byte the one of a route that does not exist", async () => {
		const { t, ana, admin, open, token } = await boot();
		const anon = t.client({ origin: null, ip: "198.51.100.10" });
		const missing = await anon.get("/nope");
		expect(missing.status).toBe(404);
		const revoked = tokenOf(
			(await ana.post<PublicLinkDTO>(`/projects/${open.id}/public-link`)).body,
		);
		const live = tokenOf(
			(await ana.post<PublicLinkDTO>(`/projects/${open.id}/public-link`)).body,
		);
		const bad = [
			token, // replaced by `revoked`, then by `live`
			revoked,
			t.ctx.randomToken(),
			"abc",
			`${live}x`,
			"%E2%82%AC".repeat(14),
		];
		for (const tok of bad) {
			const res = await anon.get(`/public/boards/${tok}`);
			expect(res.status).toBe(404);
			expect(res.text).toBe(missing.text);
			expect(res.res.headers.get("x-robots-tag")).toBe(ROBOTS);
			expect(res.res.headers.get("cache-control")).toBe("no-store");
		}
		await setProjectArchived(t.ctx, admin, open.id, true);
		const archived = await anon.get(`/public/boards/${live}`);
		expect(archived.status).toBe(404);
		expect(archived.text).toBe(missing.text);
		await setProjectArchived(t.ctx, admin, open.id, false);
		expect((await anon.get(`/public/boards/${live}`)).status).toBe(200);
	});

	it("the 31st bad token from one address is 429, while a good one still reads", async () => {
		const { t, token } = await boot();
		const prober = t.client({ origin: null, ip: "198.51.100.31" });
		for (let i = 0; i < 30; i++)
			expect(
				(await prober.get(`/public/boards/${t.ctx.randomToken()}`)).status,
			).toBe(404);
		const blocked = await prober.get<ErrorBody>(
			`/public/boards/${t.ctx.randomToken()}`,
		);
		expect(blocked.status).toBe(429);
		expect(blocked.body.error.code).toBe("rate_limited");
		expect(blocked.res.headers.get("x-robots-tag")).toBe(ROBOTS);
		expect(blocked.res.headers.get("retry-after")).not.toBeNull();
		// Malformed ones count too.
		expect((await prober.get("/public/boards/abc")).status).toBe(429);
		// The same address still reads a good link; another address still probes.
		expect((await prober.get(`/public/boards/${token}`)).status).toBe(200);
		expect(
			(
				await t
					.client({ origin: null, ip: "198.51.100.32" })
					.get(`/public/boards/${t.ctx.randomToken()}`)
			).status,
		).toBe(404);
		// Fifteen minutes later the window is new.
		t.clock.now += 15 * 60 * 1000;
		expect(
			(await prober.get(`/public/boards/${t.ctx.randomToken()}`)).status,
		).toBe(404);
	});

	it("600 good reads per address every 15 minutes; the 601st is 429", async () => {
		const { t, token } = await boot();
		const wall = t.client({ origin: null, ip: "198.51.100.60" });
		for (let i = 0; i < 600; i++)
			expect((await wall.get(`/public/boards/${token}`)).status).toBe(200);
		const res = await wall.get<ErrorBody>(`/public/boards/${token}`);
		expect(res.status).toBe(429);
		expect(res.res.headers.get("x-robots-tag")).toBe(ROBOTS);
		expect(
			(
				await t
					.client({ origin: null, ip: "198.51.100.61" })
					.get(`/public/boards/${token}`)
			).status,
		).toBe(200);
	}, 60_000);

	it("a failure on the way is logged without the token", async () => {
		const { t, token } = await boot();
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const hash = vi
			.spyOn(t.ctx, "sha256")
			.mockRejectedValue(new Error("disk I/O error"));
		try {
			const res = await t
				.client({ origin: null })
				.get(`/public/boards/${token}`);
			expect(res.status).toBe(500);
			expect(res.res.headers.get("x-robots-tag")).toBe(ROBOTS);
			expect(log).toHaveBeenCalledTimes(1);
			// Booleans: a failing assertion must not print the token either.
			const line = log.mock.calls.flat().map(String).join(" ");
			expect(line.includes(token)).toBe(false);
			expect(line.includes("GET /api/v1/public/boards/[token]:")).toBe(true);
		} finally {
			hash.mockRestore();
			log.mockRestore();
		}
	});
});
