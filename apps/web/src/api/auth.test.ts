import { DEFAULT_NOTIFY_PREFS } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { makeUser } from "../testing/fixtures";
import { installFakeApi } from "../testing/server";
import { ApiError, api } from "./client";

const fails = (promise: Promise<unknown>) =>
	promise.then(
		() => {
			throw new Error("expected a refusal");
		},
		(error: unknown) => {
			if (!(error instanceof ApiError)) throw error;
			return error;
		},
	);

/** The fake answers these routes the way `apps/server` does (codes, bodies, order of checks). */
describe("the fake server's mail routes", () => {
	it("PATCH /auth/me refuses a digest hour outside 0–23 and unknown kinds (422), saving nothing", async () => {
		const db = installFakeApi();
		const hour = await fails(
			api("PATCH", "/auth/me", { notifyPrefs: { digest: { hour: 24 } } }),
		);
		expect(hour).toMatchObject({
			status: 422,
			code: "validation",
			details: { field: "notifyPrefs.digest.hour" },
		});
		expect(hour.message).toMatch(
			/^Valor no válido en «notifyPrefs.digest.hour»/,
		);
		const kind = await fails(
			api("PATCH", "/auth/me", { notifyPrefs: { email: { bogus: true } } }),
		);
		expect(kind).toMatchObject({ status: 422, code: "validation" });
		expect(kind.details?.field).toMatch(/^notifyPrefs\.email/);
		const extra = await fails(
			api("PATCH", "/auth/me", { notifyPrefs: { push: {} } }),
		);
		expect(extra).toMatchObject({ status: 422, code: "validation" });
		expect(db.notifyPrefs).toEqual({});
	});

	it("PATCH /auth/me lays a partial change over what is saved", async () => {
		const db = installFakeApi();
		await api("PATCH", "/auth/me", {
			notifyPrefs: { email: { comment: true } },
		});
		await api("PATCH", "/auth/me", { notifyPrefs: { digest: { hour: 0 } } });
		expect(db.notifyPrefs.u1).toEqual({
			email: { ...DEFAULT_NOTIFY_PREFS.email, comment: true },
			digest: { enabled: false, hour: 0 },
		});
	});

	it("POST /auth/me/verify-email: 401 without a session, sent:false when verified or without mail, 429 after 5", async () => {
		const db = installFakeApi({ session: null });
		expect(await fails(api("POST", "/auth/me/verify-email", {}))).toMatchObject(
			{
				status: 401,
			},
		);
		db.session = "u1";
		expect(await api("POST", "/auth/me/verify-email", {})).toEqual({
			sent: false,
		});
		db.users = [makeUser({ emailVerified: false })];
		expect(await api("POST", "/auth/me/verify-email", {})).toEqual({
			sent: false,
		});
		db.instance = { ...db.instance, mail: true };
		expect(await api("POST", "/auth/me/verify-email", {})).toEqual({
			sent: true,
		});
		expect(await api("POST", "/auth/me/verify-email", {})).toEqual({
			sent: true,
		});
		// Asking again replaces the earlier link.
		expect(Object.keys(db.verifyTokens)).toEqual(["verify-2"]);
		await api("POST", "/auth/me/verify-email", {});
		const limited = await fails(api("POST", "/auth/me/verify-email", {}));
		expect(limited).toMatchObject({
			status: 429,
			code: "rate_limited",
			details: { retryAfterSeconds: 3600 },
		});
	});

	it("POST /auth/verify-email and /unsubscribe/:token: single use, one generic 410", async () => {
		const db = installFakeApi({
			session: null,
			users: [makeUser({ emailVerified: false })],
			verifyTokens: { a: "u1" },
			unsubscribeTokens: { b: { userId: "u1", what: ["status"] } },
		});
		expect(await api("POST", "/auth/verify-email", { token: "a" })).toEqual({
			ok: true,
		});
		const again = await fails(
			api("POST", "/auth/verify-email", { token: "a" }),
		);
		expect(again).toMatchObject({
			status: 410,
			code: "expired",
			message: "El enlace no es válido o venció",
		});
		expect(db.users[0]?.emailVerified).toBe(true);
		expect(await api("POST", "/unsubscribe/b", {})).toEqual({
			what: ["status"],
		});
		expect(db.notifyPrefs.u1?.email).toEqual({
			...DEFAULT_NOTIFY_PREFS.email,
			status: false,
		});
		expect(await fails(api("POST", "/unsubscribe/b", {}))).toMatchObject({
			status: 410,
			code: "expired",
			message: "El enlace no es válido o venció",
		});
	});
});
