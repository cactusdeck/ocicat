import {
	normalizeEmail,
	PulsoError,
	type UserDTO,
} from "@cactusdeck/pulso-shared";
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { oauthAccounts, users } from "../db/schema";
import { runTx } from "../db/tx";
import type { Tx } from "../db/types";
import { createSession } from "./auth";
import { createUserFromInvitation, loadLiveInvitation } from "./invitations";
import { toUserDTO } from "./mappers";

export type OAuthProvider = "google" | "github";

export type ProviderLoginInput = {
	provider: OAuthProvider;
	providerUserId: string;
	email: string;
	/** Whether the provider itself vouches that the person controls `email`. */
	emailVerified: boolean;
	name: string;
	avatarUrl?: string;
	inviteToken?: string;
};

const PROVIDER_LABEL: Record<OAuthProvider, string> = {
	google: "Google",
	github: "GitHub",
};
const NAME_MAX = 80;
const AVATAR_MAX = 2048;

const noInvitation = () =>
	new PulsoError(
		"forbidden",
		"Pide una invitación a quien administra tu Pulso",
	);

function cleanName(raw: string, email: string): string {
	const name = raw.trim().slice(0, NAME_MAX).trim();
	return name !== "" ? name : email.split("@")[0] || email;
}

/** Only absolute https URLs are kept; anything else is dropped. */
function cleanAvatar(raw: string | undefined): string | null {
	if (!raw || raw.length > AVATAR_MAX || !/^https:\/\/[^\s]+$/i.test(raw))
		return null;
	return raw;
}

type LoginRow = typeof users.$inferSelect;

function assertCanSignIn(user: LoginRow | undefined): LoginRow {
	if (user?.kind !== "person" || user.disabledAt !== null)
		throw new PulsoError("forbidden", "Esta cuenta no puede iniciar sesión");
	return user;
}

/**
 * Signs in with an identity the server already verified with Google/GitHub
 * (no OAuth protocol here). Rules, in order: a linked identity logs in; an
 * unverified provider email never reaches an account; a verified email of an
 * existing enabled person links and logs in; otherwise only a valid invitation
 * creates an account (no open registration). One transaction; a unique
 * violation on the link retries once, so the winner of a race logs in.
 */
export async function loginWithProvider(
	ctx: Ctx,
	input: ProviderLoginInput,
	meta: { userAgent?: string } = {},
): Promise<{ user: UserDTO; sessionToken: string }> {
	const tokenHash = input.inviteToken
		? await ctx.sha256(input.inviteToken)
		: null;
	try {
		return await attempt(ctx, input, tokenHash, meta);
	} catch (err) {
		if (err instanceof PulsoError) throw err;
		// Another process won a unique constraint (link or email): look again.
		try {
			return await attempt(ctx, input, tokenHash, meta);
		} catch (second) {
			if (second instanceof PulsoError) throw second;
			throw new PulsoError(
				"conflict",
				"No pudimos completar el acceso. Inténtalo de nuevo.",
			);
		}
	}
}

function attempt(
	ctx: Ctx,
	input: ProviderLoginInput,
	tokenHash: string | null,
	meta: { userAgent?: string },
): Promise<{ user: UserDTO; sessionToken: string }> {
	return runTx(ctx, async (tx) => {
		const [link] = await tx
			.select({ userId: oauthAccounts.userId })
			.from(oauthAccounts)
			.where(
				and(
					eq(oauthAccounts.provider, input.provider),
					eq(oauthAccounts.providerUserId, input.providerUserId),
				),
			)
			.limit(1);
		if (link) {
			const [row] = await tx
				.select()
				.from(users)
				.where(eq(users.id, link.userId))
				.limit(1);
			return finish(ctx, tx, assertCanSignIn(row), meta);
		}

		if (!input.emailVerified)
			throw new PulsoError(
				"forbidden",
				`Tu correo no está verificado en ${PROVIDER_LABEL[input.provider]}`,
			);
		const email = normalizeEmail(input.email);
		if (email === "" || !email.includes("@")) throw noInvitation();

		const [existing] = await tx
			.select()
			.from(users)
			.where(eq(users.email, email))
			.limit(1);
		if (existing) {
			const user = assertCanSignIn(existing);
			await tx.insert(oauthAccounts).values({
				provider: input.provider,
				providerUserId: input.providerUserId,
				userId: user.id,
				createdAt: ctx.now(),
			});
			return finish(ctx, tx, user, meta);
		}

		if (tokenHash === null) throw noInvitation();
		const inv = await loadLiveInvitation(ctx, tx, tokenHash);
		if (inv.email !== null && inv.email !== email)
			throw new PulsoError("forbidden", "Esta invitación es para otro correo");
		const { user } = await createUserFromInvitation(ctx, tx, inv, {
			email,
			name: cleanName(input.name, email),
			passwordHash: null,
			avatarUrl: cleanAvatar(input.avatarUrl),
		});
		await tx.insert(oauthAccounts).values({
			provider: input.provider,
			providerUserId: input.providerUserId,
			userId: user.id,
			createdAt: ctx.now(),
		});
		return finish(ctx, tx, user, meta);
	});
}

async function finish(
	ctx: Ctx,
	tx: Tx,
	user: LoginRow,
	meta: { userAgent?: string },
) {
	const sessionToken = await createSession(ctx, tx, user.id, meta.userAgent);
	return { user: toUserDTO(user), sessionToken };
}
