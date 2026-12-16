import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { sessions, users } from "../db/schema";
import {
	credentialsLeft,
	makeCredentials,
} from "../testing/credentialFixtures";
import {
	expectDefined,
	seedSetup,
	seedUser,
	waitForMail,
} from "../testing/fixtures";
import { createTestCtx, type TestCtx } from "../testing/harness";
import { getMe, login, resolveSession } from "./auth";
import { confirmPasswordReset, requestPasswordReset } from "./passwordReset";
import { changePassword, updateProfile } from "./users";

describe("updateProfile", () => {
	it("updates only the given fields", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		const actor = { kind: "user", userId: user.id, via: "web" } as const;
		const out = await updateProfile(ctx, actor, {
			name: "  Ana Maria ",
			theme: "dark",
		});
		expect(out).toMatchObject({
			name: "Ana Maria",
			theme: "dark",
			locale: "es",
		});
		expect(await updateProfile(ctx, actor, {})).toMatchObject({
			name: "Ana Maria",
		});
	});

	it("rejects bad values and non-user actors", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		const actor = { kind: "user", userId: user.id, via: "web" } as const;
		await expect(
			updateProfile(ctx, actor, { locale: "fr" as never }),
		).rejects.toMatchObject({ code: "validation" });
		await expect(
			updateProfile(ctx, { kind: "system" }, { name: "x" }),
		).rejects.toMatchObject({ code: "unauthenticated" });
	});
});

describe("hasPassword", () => {
	it("tells people with a password from people who only use a provider", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		const oauthOnly = await seedUser(ctx, { email: "g@x.com" });
		const as = (userId: string) =>
			({ kind: "user", userId, via: "web" }) as const;
		expect((await getMe(ctx, as(user.id))).user.hasPassword).toBe(true);
		expect((await getMe(ctx, as(oauthOnly.id))).user.hasPassword).toBe(false);
		const saved = await updateProfile(ctx, as(oauthOnly.id), { name: "G" });
		expect(saved.hasPassword).toBe(false);
	});

	it("is not part of the plain user DTO of a sign-in", async () => {
		const ctx = await createTestCtx();
		const { input } = await seedSetup(ctx);
		const r = await login(ctx, {
			email: input.email,
			password: input.password,
		});
		expect("hasPassword" in r.user).toBe(false);
	});
});

describe("changePassword", () => {
	it("changes the password and closes the other sessions only", async () => {
		const ctx = await createTestCtx();
		const { input, sessionToken } = await seedSetup(ctx);
		const other = await login(
			ctx,
			{ email: input.email, password: input.password },
			{},
		);
		const me = expectDefined(await resolveSession(ctx, sessionToken));
		await changePassword(ctx, me.actor, {
			currentPassword: input.password,
			newPassword: "a brand new password",
		});
		expect(await resolveSession(ctx, sessionToken)).not.toBeNull();
		expect(await resolveSession(ctx, other.sessionToken)).toBeNull();
		await expect(
			login(ctx, { email: input.email, password: input.password }, {}),
		).rejects.toMatchObject({ code: "unauthenticated" });
		await login(
			ctx,
			{ email: input.email, password: "a brand new password" },
			{},
		);
	});

	it("also ends every personal token, OAuth grant and pending code, keeping only this session", async () => {
		const ctx = await createTestCtx();
		const { input, sessionToken, user, workspace } = await seedSetup(ctx);
		const made = await makeCredentials(ctx, user.id, workspace.id);
		const me = expectDefined(await resolveSession(ctx, sessionToken));
		await changePassword(ctx, me.actor, {
			currentPassword: input.password,
			newPassword: "a brand new password",
		});
		expect(await credentialsLeft(ctx, made)).toEqual([]);
		expect(await resolveSession(ctx, sessionToken)).not.toBeNull();
	});

	it("rejects a wrong current password naming the field", async () => {
		const ctx = await createTestCtx();
		const { sessionToken } = await seedSetup(ctx);
		const me = expectDefined(await resolveSession(ctx, sessionToken));
		await expect(
			changePassword(ctx, me.actor, {
				currentPassword: "nope nope nope",
				newPassword: "a brand new password",
			}),
		).rejects.toMatchObject({
			code: "validation",
			text: { es: "La contraseña actual no es correcta" },
			details: { field: "currentPassword" },
		});
	});
});

describe("changePassword races", () => {
	/** Makes the first password check wait until `release()` is called. */
	function gateVerify(ctx: TestCtx) {
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		let entered: () => void = () => {};
		const inVerify = new Promise<void>((r) => {
			entered = r;
		});
		const verify = ctx.hasher.verify;
		let first = true;
		ctx.hasher.verify = async (pw, stored) => {
			const ok = await verify(pw, stored);
			if (first) {
				first = false;
				entered();
				await gate;
			}
			return ok;
		};
		return { release, inVerify };
	}

	it("writes nothing when a mailed reset commits during the check", async () => {
		const ctx = await createTestCtx();
		const { input, sessionToken, user } = await seedSetup(ctx);
		const me = expectDefined(await resolveSession(ctx, sessionToken));
		const { release, inVerify } = gateVerify(ctx);
		const settled = changePassword(ctx, me.actor, {
			currentPassword: input.password,
			newPassword: "attacker chosen password",
		}).then(
			() => null,
			(e: unknown) => e,
		);
		await inVerify;
		await requestPasswordReset(ctx, { email: input.email });
		await waitForMail(ctx);
		const link = expectDefined(ctx.sent[0]).text.match(/\/reset\/(\S+)/);
		await confirmPasswordReset(ctx, {
			token: expectDefined(link)[1] as string,
			password: "the owner chose this one",
		});
		release();
		expect(await settled).toMatchObject({ code: "validation" });
		await login(
			ctx,
			{ email: input.email, password: "the owner chose this one" },
			{},
		);
		await expect(
			login(ctx, { email: input.email, password: "attacker chosen password" }),
		).rejects.toMatchObject({ code: "unauthenticated" });
		expect(
			await ctx.db.select().from(sessions).where(eq(sessions.userId, user.id)),
		).toHaveLength(1);
	});

	it("writes nothing when the account is disabled during the check", async () => {
		const ctx = await createTestCtx();
		const { input, sessionToken, user } = await seedSetup(ctx);
		const me = expectDefined(await resolveSession(ctx, sessionToken));
		const { release, inVerify } = gateVerify(ctx);
		const settled = changePassword(ctx, me.actor, {
			currentPassword: input.password,
			newPassword: "attacker chosen password",
		}).then(
			() => null,
			(e: unknown) => e,
		);
		await inVerify;
		await ctx.db
			.update(users)
			.set({ disabledAt: ctx.now() })
			.where(eq(users.id, user.id));
		release();
		expect(await settled).toMatchObject({ code: "unauthenticated" });
		const [row] = await ctx.db
			.select()
			.from(users)
			.where(eq(users.id, user.id));
		expect(row?.passwordHash).toBe(`test-hash:${input.password}`);
	});
});
