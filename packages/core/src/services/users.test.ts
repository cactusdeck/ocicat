import { describe, expect, it } from "vitest";
import { expectDefined, seedSetup } from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { login, resolveSession } from "./auth";
import { changePassword, updateProfile } from "./users";

describe("updateProfile", () => {
	it("updates only the given fields", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		const actor = { kind: "user", userId: user.id, via: "web" } as const;
		const out = await updateProfile(ctx, actor, {
			name: "  Ana María ",
			theme: "dark",
		});
		expect(out).toMatchObject({
			name: "Ana María",
			theme: "dark",
			locale: "es",
		});
		expect(await updateProfile(ctx, actor, {})).toMatchObject({
			name: "Ana María",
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
			message: "La contraseña actual no es correcta",
			details: { field: "currentPassword" },
		});
	});
});
