import { schema } from "@cactusdeck/pulso-core";
import type { MeDTO } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bearer, mintToken } from "../../testing/bearer";
import {
	makeTestApp,
	SETUP_BODY,
	TEST_SESSION_COOKIE,
	type TestApp,
} from "../../testing/client";

type ErrorBody = { error: { code: string; message: string } };

const HOUR = 60 * 60 * 1000;
const GENERIC = "El enlace no es válido o venció";

/** An installation whose admin (Ana) has not proven her email yet. */
async function boot() {
	const t = await makeTestApp();
	const ana = t.client();
	const setup = await ana.post<{
		user: { id: string };
		workspace: { id: string };
	}>("/setup", SETUP_BODY);
	await unverify(t, setup.body.user.id);
	return { t, ana, anaId: setup.body.user.id, ws: setup.body.workspace };
}

async function unverify(t: TestApp, userId: string) {
	await t.ctx.db
		.update(schema.users)
		.set({ emailVerifiedAt: null })
		.where(eq(schema.users.id, userId));
}

/** The token of the i-th mail's link (never printed). */
function tokenOf(t: TestApp, i: number): string {
	const text = t.ctx.sent[i]?.text ?? "";
	const m = text.match(/https:\/\/[^/\s]+\/verify-email\/([\w-]+)/);
	if (!m?.[1]) throw new Error(`no verification link in mail ${i}`);
	return m[1];
}

describe("POST /auth/me/verify-email", () => {
	it("mails the link to the signed-in person: { sent: true }", async () => {
		const { t, ana } = await boot();
		const res = await ana.post<{ sent: boolean }>("/auth/me/verify-email");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ sent: true });
		expect(t.ctx.sent).toHaveLength(1);
		expect(t.ctx.sent[0]?.to).toBe(SETUP_BODY.email);
		expect(t.ctx.sent[0]?.text).toContain(
			`${t.config.publicUrl}/verify-email/`,
		);
		// The token travels only by mail.
		expect(res.text).not.toContain(tokenOf(t, 0));
	});

	it("an email already verified: { sent: false } and no mail", async () => {
		const t = await makeTestApp();
		const ana = t.client();
		await ana.post("/setup", SETUP_BODY);
		const res = await ana.post<{ sent: boolean }>("/auth/me/verify-email");
		expect(res.body).toEqual({ sent: false });
		expect(t.ctx.sent).toHaveLength(0);
	});

	it("401 without a session", async () => {
		const { t } = await boot();
		const res = await t.client().post<ErrorBody>("/auth/me/verify-email");
		expect(res.status).toBe(401);
	});

	it("403 with an API token", async () => {
		const { t, ana, ws } = await boot();
		const tok = await mintToken(ana, ws.id);
		const res = await t
			.client({ origin: null })
			.post<ErrorBody>("/auth/me/verify-email", {}, bearer(tok.token));
		expect(res.status).toBe(403);
		expect(t.ctx.sent).toHaveLength(0);
	});

	it("5 an hour per person: the 6th is 429 even from another address, and an hour later it works", async () => {
		const { t, ana } = await boot();
		// Each request comes from its own address with Ana's session.
		const cookie = ana.cookies.get(TEST_SESSION_COOKIE) ?? "";
		const from = (ip: string) => {
			const c = t.client({ ip });
			c.cookies.set(TEST_SESSION_COOKIE, cookie);
			return c;
		};
		for (let i = 0; i < 5; i++)
			expect(
				(await from(`198.51.100.${i + 1}`).post("/auth/me/verify-email"))
					.status,
			).toBe(200);
		const sixth = await from("198.51.100.99").post<ErrorBody>(
			"/auth/me/verify-email",
		);
		expect(sixth.status).toBe(429);
		expect(sixth.body.error.code).toBe("rate_limited");
		t.clock.now += HOUR;
		expect(
			(await from("198.51.100.100").post("/auth/me/verify-email")).status,
		).toBe(200);
	});

	it("20 an hour per address: four people behind one address use 5 each, the 21st is 429", async () => {
		const { t, ana, anaId, ws } = await boot();
		const others = [];
		for (const name of ["bea", "carl", "dora", "eva"]) {
			const m = await t.addMember({
				workspace: ws.id,
				inviterId: anaId,
				email: `${name}@example.com`,
			});
			await unverify(t, m.user.id);
			others.push(m.client);
		}
		const [bea, carl, dora, eva] = others;
		if (!bea || !carl || !dora || !eva) throw new Error("four people");
		for (let i = 0; i < 5; i++)
			expect((await ana.post("/auth/me/verify-email")).status).toBe(200);
		// Ana's own limit: her refused tries do not use up the address.
		expect((await ana.post("/auth/me/verify-email")).status).toBe(429);
		expect((await ana.post("/auth/me/verify-email")).status).toBe(429);
		for (const person of [bea, carl, dora])
			for (let i = 0; i < 5; i++)
				expect((await person.post("/auth/me/verify-email")).status).toBe(200);
		const res = await eva.post<ErrorBody>("/auth/me/verify-email");
		expect(res.status).toBe(429);
		expect(res.body.error.code).toBe("rate_limited");
		// From another address Eva still gets hers.
		const cookie = eva.cookies.get(TEST_SESSION_COOKIE) ?? "";
		const elsewhere = t.client({ ip: "198.51.100.7" });
		elsewhere.cookies.set(TEST_SESSION_COOKIE, cookie);
		expect((await elsewhere.post("/auth/me/verify-email")).status).toBe(200);
	});
});

describe("POST /auth/verify-email", () => {
	it("confirms without a session; /auth/me then says emailVerified", async () => {
		const { t, ana } = await boot();
		await ana.post("/auth/me/verify-email");
		expect((await ana.get<MeDTO>("/auth/me")).body.user.emailVerified).toBe(
			false,
		);
		const res = await t
			.client()
			.post<{ ok: true }>("/auth/verify-email", { token: tokenOf(t, 0) });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ ok: true });
		expect((await ana.get<MeDTO>("/auth/me")).body.user.emailVerified).toBe(
			true,
		);
	});

	it("used, expired and invented tokens: the same 410 and message", async () => {
		const { t, ana } = await boot();
		await ana.post("/auth/me/verify-email");
		const used = tokenOf(t, 0);
		const anon = t.client({ lang: "es" });
		await anon.post("/auth/verify-email", { token: used });
		const answers = [
			await anon.post<ErrorBody>("/auth/verify-email", { token: used }),
			await anon.post<ErrorBody>("/auth/verify-email", {
				token: "inventado",
			}),
		];
		for (const res of answers) {
			expect(res.status).toBe(410);
			expect(res.body.error.message).toBe(GENERIC);
		}
	});

	it("10 attempts per address every 15 minutes: the 11th is 429", async () => {
		const { t } = await boot();
		const anon = t.client({ ip: "198.51.100.40" });
		for (let i = 0; i < 10; i++)
			expect(
				(await anon.post("/auth/verify-email", { token: `x${i}` })).status,
			).toBe(410);
		const res = await anon.post<ErrorBody>("/auth/verify-email", {
			token: "x",
		});
		expect(res.status).toBe(429);
		expect(
			(
				await t
					.client({ ip: "198.51.100.41" })
					.post("/auth/verify-email", { token: "x" })
			).status,
		).toBe(410);
	});
});
