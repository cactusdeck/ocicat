import { describe, expect, it } from "vitest";
import {
	identityFromGitHub,
	identityFromGoogleClaims,
	redirectUri,
} from "./providers";

const GOOGLE_CLAIMS = {
	iss: "https://accounts.google.com",
	aud: "client-123.apps.googleusercontent.com",
	sub: "110169484474386276334",
	email: "luz@example.com",
	email_verified: true,
	name: "Luz Pérez",
	picture: "https://lh3.googleusercontent.com/a/photo",
	given_name: "Luz",
	exp: 1_900_000_000,
};

describe("identityFromGoogleClaims", () => {
	it("maps the documented ID token claims", () => {
		expect(
			identityFromGoogleClaims(
				GOOGLE_CLAIMS,
				"client-123.apps.googleusercontent.com",
			),
		).toEqual({
			providerUserId: "110169484474386276334",
			email: "luz@example.com",
			emailVerified: true,
			name: "Luz Pérez",
			avatarUrl: "https://lh3.googleusercontent.com/a/photo",
		});
	});

	it("accepts the bare issuer form and an audience array containing our client id", () => {
		const id = identityFromGoogleClaims(
			{ ...GOOGLE_CLAIMS, iss: "accounts.google.com", aud: ["x", "c"] },
			"c",
		);
		expect(id.providerUserId).toBe("110169484474386276334");
	});

	it("treats a missing or non-true email_verified as unverified", () => {
		for (const v of [undefined, false, "false", 1, null]) {
			const { email_verified: _drop, ...rest } = GOOGLE_CLAIMS;
			const id = identityFromGoogleClaims(
				v === undefined ? rest : { ...rest, email_verified: v },
				GOOGLE_CLAIMS.aud,
			);
			expect(id.emailVerified).toBe(false);
		}
		// Google has been seen sending the string form
		expect(
			identityFromGoogleClaims(
				{ ...GOOGLE_CLAIMS, email_verified: "true" },
				GOOGLE_CLAIMS.aud,
			).emailVerified,
		).toBe(true);
	});

	it("falls back to the email when there is no name and omits a missing picture", () => {
		const { name: _n, picture: _p, ...rest } = GOOGLE_CLAIMS;
		const id = identityFromGoogleClaims(rest, GOOGLE_CLAIMS.aud);
		expect(id.name).toBe("luz@example.com");
		expect(id).not.toHaveProperty("avatarUrl");
	});

	it("rejects a token for another audience or issuer, or without sub/email", () => {
		const aud = GOOGLE_CLAIMS.aud;
		expect(() =>
			identityFromGoogleClaims({ ...GOOGLE_CLAIMS, aud: "other" }, aud),
		).toThrow();
		expect(() =>
			identityFromGoogleClaims(
				{ ...GOOGLE_CLAIMS, iss: "https://evil.test" },
				aud,
			),
		).toThrow();
		expect(() =>
			identityFromGoogleClaims({ ...GOOGLE_CLAIMS, sub: undefined }, aud),
		).toThrow();
		expect(() =>
			identityFromGoogleClaims({ ...GOOGLE_CLAIMS, email: undefined }, aud),
		).toThrow();
	});
});

const GH_USER = {
	login: "octocat",
	id: 583231,
	avatar_url: "https://avatars.githubusercontent.com/u/583231?v=4",
	name: "The Octocat",
	email: "public@example.com",
};
const GH_EMAILS = [
	{
		email: "octocat@github.com",
		verified: true,
		primary: true,
		visibility: "public",
	},
	{
		email: "other@example.com",
		verified: true,
		primary: false,
		visibility: null,
	},
	{
		email: "nope@example.com",
		verified: false,
		primary: false,
		visibility: null,
	},
];

describe("identityFromGitHub", () => {
	it("uses the primary verified email and the numeric id as a string", () => {
		expect(identityFromGitHub(GH_USER, GH_EMAILS)).toEqual({
			providerUserId: "583231",
			email: "octocat@github.com",
			emailVerified: true,
			name: "The Octocat",
			avatarUrl: "https://avatars.githubusercontent.com/u/583231?v=4",
		});
	});

	it("ignores the profile's public email and an unverified primary stays unverified", () => {
		const id = identityFromGitHub(GH_USER, [
			{
				email: "primary@example.com",
				verified: false,
				primary: true,
				visibility: null,
			},
			{
				email: "other@example.com",
				verified: true,
				primary: false,
				visibility: null,
			},
		]);
		expect(id).toMatchObject({
			email: "primary@example.com",
			emailVerified: false,
		});
	});

	it("falls back to login when name is null", () => {
		expect(identityFromGitHub({ ...GH_USER, name: null }, GH_EMAILS).name).toBe(
			"octocat",
		);
	});

	it("throws when there is no primary email or the id is not a number", () => {
		expect(() =>
			identityFromGitHub(GH_USER, [{ ...GH_EMAILS[1], primary: false }]),
		).toThrow();
		expect(() =>
			identityFromGitHub({ ...GH_USER, id: "x" }, GH_EMAILS),
		).toThrow();
		expect(() => identityFromGitHub(GH_USER, "nope")).toThrow();
	});
});

describe("redirectUri", () => {
	it("is the callback under the public URL", () => {
		expect(redirectUri("https://pulso.test", "google")).toBe(
			"https://pulso.test/api/v1/auth/oauth/google/callback",
		);
	});
});
