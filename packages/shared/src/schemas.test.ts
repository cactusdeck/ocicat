import { describe, expect, it } from "vitest";
import {
	AcceptInvitationInput,
	ChangePasswordInput,
	CreateInvitationInput,
	CreateTeamInput,
	CreateWorkspaceInput,
	DEFAULT_NOTIFY_PREFS,
	InstanceDTO,
	LabelRemovedEventData,
	LoginInput,
	MeDTO,
	ProviderLoginInput,
	ResetConfirmInput,
	ResetRequestInput,
	SetupInput,
	StatusEventData,
	UpdateProfileInput,
} from "./index";

const setup = {
	instanceName: "Acme",
	workspaceName: "Acme HQ",
	name: "Ana",
	email: "ana@acme.com",
	password: "123456789a",
};

describe("auth schemas", () => {
	it("LoginInput normalizes email and accepts short passwords", () => {
		const out = LoginInput.parse({ email: " Ana@Team.com ", password: "x" });
		expect(out.email).toBe("ana@team.com");
	});

	it("SetupInput accepts valid input and trims names", () => {
		const out = SetupInput.parse({ ...setup, name: "  Ana  " });
		expect(out.name).toBe("Ana");
	});

	it("SetupInput takes an optional locale and setup token", () => {
		expect(
			SetupInput.parse({ ...setup, locale: "en", setupToken: "t" }),
		).toMatchObject({ locale: "en", setupToken: "t" });
		expect(SetupInput.safeParse({ ...setup, locale: "fr" }).success).toBe(
			false,
		);
	});
	it("SetupInput rejects a 9-char password with an issue on password", () => {
		const r = SetupInput.safeParse({ ...setup, password: "123456789" });
		expect(r.success).toBe(false);
		expect(r.error?.issues.some((i) => i.path[0] === "password")).toBe(true);
	});

	it("never trims passwords", () => {
		const r = SetupInput.parse({ ...setup, password: "  spaces  pad " });
		expect(r.password).toBe("  spaces  pad ");
		expect(
			SetupInput.safeParse({ ...setup, password: "         a " }).success,
		).toBe(true);
	});

	it("rejects invalid email and blank names", () => {
		expect(SetupInput.safeParse({ ...setup, email: "nope" }).success).toBe(
			false,
		);
		expect(SetupInput.safeParse({ ...setup, name: "   " }).success).toBe(false);
	});

	it("UpdateProfileInput validates optional fields", () => {
		expect(UpdateProfileInput.parse({})).toEqual({});
		expect(UpdateProfileInput.safeParse({ locale: "fr" }).success).toBe(false);
		expect(UpdateProfileInput.parse({ theme: "dark" })).toEqual({
			theme: "dark",
		});
	});

	it("password changes and resets enforce 10-128", () => {
		expect(
			ChangePasswordInput.safeParse({
				currentPassword: "a",
				newPassword: "short",
			}).success,
		).toBe(false);
		expect(
			ResetConfirmInput.safeParse({ token: "t", password: "x".repeat(129) })
				.success,
		).toBe(false);
		expect(
			ResetConfirmInput.safeParse({ token: "t", password: "x".repeat(10) })
				.success,
		).toBe(true);
		expect(ResetRequestInput.parse({ email: " A@B.co " }).email).toBe("a@b.co");
	});
});

describe("workspace, team and invitation schemas", () => {
	it("CreateWorkspaceInput rejects 'My Space' and accepts 'my-space'", () => {
		expect(
			CreateWorkspaceInput.safeParse({ name: "X", slug: "My Space" }).success,
		).toBe(false);
		expect(
			CreateWorkspaceInput.safeParse({ name: "X", slug: "my-space" }).success,
		).toBe(true);
		expect(
			CreateWorkspaceInput.safeParse({ name: "X", slug: "a--b" }).success,
		).toBe(false);
		expect(
			CreateWorkspaceInput.safeParse({ name: "X", slug: "a" }).success,
		).toBe(false);
		expect(CreateWorkspaceInput.safeParse({ name: "X" }).success).toBe(true);
	});

	it("CreateTeamInput caps names at 40", () => {
		expect(CreateTeamInput.safeParse({ name: "x".repeat(41) }).success).toBe(
			false,
		);
		expect(CreateTeamInput.safeParse({ name: "x".repeat(40) }).success).toBe(
			true,
		);
	});

	it("CreateInvitationInput rejects admin without email", () => {
		const r = CreateInvitationInput.safeParse({ role: "admin" });
		expect(r.success).toBe(false);
		expect(
			CreateInvitationInput.safeParse({ role: "admin", email: "a@b.co" })
				.success,
		).toBe(true);
		expect(CreateInvitationInput.parse({ role: "member" }).teamIds).toEqual([]);
	});

	it("AcceptInvitationInput validates lengths only when present", () => {
		expect(AcceptInvitationInput.parse({})).toEqual({});
		expect(AcceptInvitationInput.parse({ email: " Ana@Team.com " })).toEqual({
			email: "ana@team.com",
		});
		expect(AcceptInvitationInput.safeParse({ email: "nope" }).success).toBe(
			false,
		);
		expect(
			AcceptInvitationInput.safeParse({ name: "A", password: "short" }).success,
		).toBe(false);
		expect(
			AcceptInvitationInput.safeParse({ name: "A", password: "long-enough-pw" })
				.success,
		).toBe(true);
	});
});

describe("DTO schemas", () => {
	it("an instance names its extension and its sign-in methods", () => {
		const doc = {
			name: "Acme",
			setupDone: true,
			version: "0.1.0",
			apiVersion: 1,
			auth: {
				password: true,
				google: false,
				github: false,
				methods: [
					{
						id: "sso",
						label: { es: "Entrar", en: "Sign in" },
						href: "/api/v1/ext/sample/start",
					},
				],
			},
			extension: {
				id: "sample",
				version: "1.0.0",
				web: "/ext/sample/0123456789ab/main.js",
			},
			branding: { showPoweredBy: false, appName: "Acme", mcpName: "acme" },
			mail: false,
			setupTokenRequired: false,
			timeZone: "UTC",
		};
		expect(InstanceDTO.parse(doc)).toEqual(doc);
		const { extension: _, ...without } = doc;
		expect(InstanceDTO.safeParse(without).success).toBe(false);
		const { branding: __, ...unbranded } = doc;
		expect(InstanceDTO.safeParse(unbranded).success).toBe(false);
		expect(
			InstanceDTO.safeParse({
				...doc,
				auth: { password: true, google: false, github: false },
			}).success,
		).toBe(false);
	});

	it("parse an instance and a me payload", () => {
		expect(
			InstanceDTO.parse({
				name: "Acme",
				setupDone: true,
				version: "0.1.0",
				apiVersion: 1,
				auth: { password: true, google: false, github: false, methods: [] },
				extension: null,
				branding: { showPoweredBy: true, appName: "Ocicat", mcpName: "ocicat" },
				mail: false,
				setupTokenRequired: false,
				timeZone: "America/Lima",
			}).apiVersion,
		).toBe(1);
		const user = {
			id: "u1",
			kind: "person",
			email: null,
			name: "Ana",
			avatarUrl: null,
			locale: "es",
			theme: "system",
			density: "comfortable",
			contentWidth: "contained",
			taskView: "drawer",
			isInstanceAdmin: true,
			disabled: false,
			emailVerified: true,
			hasPassword: true,
			notifyPrefs: DEFAULT_NOTIFY_PREFS,
		};
		const me = MeDTO.parse({
			user,
			workspaces: [
				{
					workspace: { id: "w", slug: "ab", name: "AB", createdAt: 1 },
					role: "admin",
				},
			],
		});
		expect(me.workspaces[0]?.role).toBe("admin");
	});
});

describe("ProviderLoginInput", () => {
	const ok = {
		provider: "google",
		providerUserId: "1",
		email: " Luz@Example.com ",
		emailVerified: true,
		name: "  Luz ",
	};
	it("normalizes the email and trims the name", () => {
		expect(ProviderLoginInput.parse(ok)).toMatchObject({
			email: "luz@example.com",
			name: "Luz",
		});
	});
	it("keeps a very long avatarUrl for the service to drop", () => {
		const avatarUrl = `https://x.test/${"a".repeat(3000)}`;
		expect(ProviderLoginInput.parse({ ...ok, avatarUrl }).avatarUrl).toBe(
			avatarUrl,
		);
	});
	it("takes an optional locale", () => {
		expect(ProviderLoginInput.parse({ ...ok, locale: "en" }).locale).toBe("en");
		expect(ProviderLoginInput.safeParse({ ...ok, locale: "fr" }).success).toBe(
			false,
		);
	});
	it("rejects an unknown provider, an empty id and a bad email", () => {
		for (const bad of [
			{ provider: "gitlab" },
			{ providerUserId: "" },
			{ email: "x" },
		])
			expect(ProviderLoginInput.safeParse({ ...ok, ...bad }).success).toBe(
				false,
			);
	});
});

describe("event payloads", () => {
	it("a status event carries ids and the names of both statuses", () => {
		const data = { from: "s1", to: "s2", fromName: "Before", toName: "After" };
		expect(StatusEventData.parse(data)).toEqual(data);
		expect(StatusEventData.safeParse({ from: "s1", to: "s2" }).success).toBe(
			false,
		);
	});

	it("a label_removed event carries the label's id and name", () => {
		const data = { labelId: "l1", name: "Bug" };
		expect(LabelRemovedEventData.parse(data)).toEqual(data);
		expect(LabelRemovedEventData.safeParse({ labelId: "l1" }).success).toBe(
			false,
		);
	});
});
