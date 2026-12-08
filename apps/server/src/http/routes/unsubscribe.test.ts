import { issueUnsubscribe } from "@cactusdeck/pulso-core";
import { DEFAULT_NOTIFY_PREFS, type MeDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it, vi } from "vitest";
import { bearer, mintToken } from "../../testing/bearer";
import { makeTestApp, SETUP_BODY } from "../../testing/client";

type ErrorBody = {
	error: { code: string; message: string; details?: { field?: string } };
};

const GENERIC = "El enlace no es válido o venció";
/** What a mail provider sends for a one-click unsubscribe (RFC 8058). */
const ONE_CLICK = {
	"content-type": "application/x-www-form-urlencoded",
};

async function boot() {
	const t = await makeTestApp();
	const ana = t.client();
	const setup = await ana.post<{
		user: { id: string };
		workspace: { id: string };
	}>("/setup", SETUP_BODY);
	const prefs = async () =>
		(await ana.get<MeDTO>("/auth/me")).body.user.notifyPrefs;
	return { t, ana, anaId: setup.body.user.id, ws: setup.body.workspace, prefs };
}

describe("POST /unsubscribe/:token (one click)", () => {
	it("works without a session and from another site; says what it turned off", async () => {
		const { t, anaId, prefs } = await boot();
		const token = await issueUnsubscribe(t.ctx, anaId, ["assigned"]);
		// A mail provider posts from its own servers: no cookie, a foreign Origin (or none).
		const provider = t.client({ origin: "https://mail.example" });
		const res = await provider.post<{ what: string[] }>(
			`/unsubscribe/${token}`,
			"List-Unsubscribe=One-Click",
			ONE_CLICK,
		);
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ what: ["assigned"] });
		expect((await prefs()).email).toEqual({
			...DEFAULT_NOTIFY_PREFS.email,
			assigned: false,
		});
	});

	it("a second use, or an invented token: 410 with the same message", async () => {
		const { t, anaId } = await boot();
		const token = await issueUnsubscribe(t.ctx, anaId, ["assigned"]);
		const anon = t.client({ origin: null, lang: "es" });
		expect((await anon.post(`/unsubscribe/${token}`)).status).toBe(200);
		for (const tok of [token, "inventado"]) {
			const res = await anon.post<ErrorBody>(`/unsubscribe/${tok}`);
			expect(res.status).toBe(410);
			expect(res.body.error.message).toBe(GENERIC);
		}
	});

	it("a 500 on the way is logged without the token", async () => {
		const { t, anaId } = await boot();
		const token = await issueUnsubscribe(t.ctx, anaId, ["assigned"]);
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const hash = vi
			.spyOn(t.ctx, "sha256")
			.mockRejectedValue(new Error("disk I/O error"));
		try {
			const res = await t
				.client({ origin: null })
				.post(`/unsubscribe/${token}`);
			expect(res.status).toBe(500);
			expect(log).toHaveBeenCalledTimes(1);
			// Booleans: a failing assertion must not print the token either.
			const line = log.mock.calls.flat().map(String).join(" ");
			expect(line.includes(token)).toBe(false);
			expect(line.includes("POST /api/v1/unsubscribe/[token]:")).toBe(true);
			expect(line.includes("disk I/O error")).toBe(true);
		} finally {
			hash.mockRestore();
			log.mockRestore();
		}
	});

	it("only this POST skips the Origin check", async () => {
		const { ana } = await boot();
		// Ana's cookie, sent by another site's page.
		const res = await ana.patch<ErrorBody>(
			"/auth/me",
			{ notifyPrefs: { email: { mention: false } } },
			{ origin: "https://evil.example" },
		);
		expect(res.status).toBe(403);
		expect(
			(await ana.get<MeDTO>("/auth/me")).body.user.notifyPrefs.email.mention,
		).toBe(true);
	});

	it("60 per address every 15 minutes: the 61st is 429", async () => {
		const { t } = await boot();
		const anon = t.client({ ip: "198.51.100.60", origin: null });
		for (let i = 0; i < 60; i++)
			expect((await anon.post(`/unsubscribe/x${i}`)).status).toBe(410);
		const res = await anon.post<ErrorBody>("/unsubscribe/x");
		expect(res.status).toBe(429);
		expect(
			(
				await t
					.client({ ip: "198.51.100.61", origin: null })
					.post("/unsubscribe/x")
			).status,
		).toBe(410);
	});
});

describe("GET /unsubscribe/:token", () => {
	it("sends the browser to the page (303) and changes nothing", async () => {
		const { t, anaId, prefs } = await boot();
		const token = await issueUnsubscribe(t.ctx, anaId, ["assigned"]);
		const res = await t.client().get(`/unsubscribe/${token}`);
		expect(res.status).toBe(303);
		expect(res.res.headers.get("location")).toBe(
			`${t.config.publicUrl}/unsubscribe/${token}`,
		);
		expect(await prefs()).toEqual(DEFAULT_NOTIFY_PREFS);
	});
});

describe("notification preferences on /auth/me", () => {
	it("GET has the defaults; PATCH changes one part and keeps the rest", async () => {
		const { ana, prefs } = await boot();
		expect(await prefs()).toEqual(DEFAULT_NOTIFY_PREFS);
		const res = await ana.patch<{ notifyPrefs: typeof DEFAULT_NOTIFY_PREFS }>(
			"/auth/me",
			{ notifyPrefs: { email: { status: true }, digest: { hour: 0 } } },
		);
		expect(res.status).toBe(200);
		expect(res.body.notifyPrefs).toEqual({
			email: { ...DEFAULT_NOTIFY_PREFS.email, status: true },
			digest: { enabled: false, hour: 0 },
		});
		expect(await prefs()).toEqual(res.body.notifyPrefs);
	});

	it("an hour outside 0–23: 422 naming the field", async () => {
		const { ana } = await boot();
		const res = await ana.patch<ErrorBody>("/auth/me", {
			notifyPrefs: { digest: { hour: 24 } },
		});
		expect(res.status).toBe(422);
		expect(res.body.error.details?.field).toBe("notifyPrefs.digest.hour");
	});

	it("a token neither reads nor changes them", async () => {
		const { t, ana, ws, prefs } = await boot();
		const tok = await mintToken(ana, ws.id);
		const api = t.client({ origin: null });
		expect((await api.get("/auth/me", bearer(tok.token))).status).toBe(403);
		expect(
			(
				await api.patch(
					"/auth/me",
					{ notifyPrefs: { email: { mention: false } } },
					bearer(tok.token),
				)
			).status,
		).toBe(403);
		expect(await prefs()).toEqual(DEFAULT_NOTIFY_PREFS);
	});
});
