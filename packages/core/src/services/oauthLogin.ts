import {
	ProviderLoginInput,
	PulsoError,
	type UserDTO,
} from "@cactusdeck/pulso-shared";
import { and, eq, ne } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { isUniqueViolation } from "../db/errors";
import { oauthAccounts, passwordResets, users } from "../db/schema";
import { runTx } from "../db/tx";
import type { Tx } from "../db/types";
import { appNameOf } from "../extensions";
import { createSession, revokeUserSessions } from "./auth";
import { createUserFromInvitation, loadLiveInvitation } from "./invitations";
import { toUserDTO } from "./mappers";
import { parseInput } from "./validate";

type OAuthProvider = ProviderLoginInput["provider"];

export type OAuthLoginInput = ProviderLoginInput;

const PROVIDER_LABEL: Record<OAuthProvider, string> = {
	google: "Google",
	github: "GitHub",
};
const NAME_MAX = 80;
const AVATAR_MAX = 2048;

const noInvitation = (ctx: Pick<Ctx, "hooks">) =>
	new PulsoError("forbidden", {
		es: `Pide una invitación a quien administra tu ${appNameOf(ctx)}`,
		en: `Ask your ${appNameOf(ctx)} administrator for an invitation`,
	});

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
		throw new PulsoError("forbidden", {
			es: "Esta cuenta no puede iniciar sesión",
			en: "This account cannot sign in",
		});
	return user;
}

export type InvitationOutcome = "accepted" | "not_applied" | "none";
type LoginResult = {
	user: UserDTO;
	sessionToken: string;
	/** `accepted`: a new account joined through it; `not_applied`: an existing person must open the invitation page; `none`: no token. */
	invitation: InvitationOutcome;
};

/**
 * Signs in with an identity the server already verified with Google/GitHub
 * (no OAuth protocol here). Rules, in order: a linked identity logs in; an
 * unverified provider email never reaches an account; a verified email of an
 * existing enabled person links and logs in; otherwise only a valid invitation
 * creates an account (no open registration); an existing person with an
 * invitation is only told to open it (`not_applied`). One transaction; a unique
 * violation on the link retries once, so the winner of a race logs in.
 */
export async function loginWithProvider(
	ctx: Ctx,
	rawInput: ProviderLoginInput,
	meta: { userAgent?: string } = {},
): Promise<LoginResult> {
	const input = parseInput(ProviderLoginInput, rawInput);
	const tokenHash = input.inviteToken
		? await ctx.sha256(input.inviteToken)
		: null;
	try {
		return await attempt(ctx, input, tokenHash, meta);
	} catch (err) {
		// Only a lost unique-constraint race is retried (the winner's link or
		// account now exists); every other failure is the caller's to see.
		if (!isUniqueViolation(err)) throw err;
		try {
			return await attempt(ctx, input, tokenHash, meta);
		} catch (second) {
			if (!isUniqueViolation(second)) throw second;
			throw new PulsoError("conflict", {
				es: "No pudimos completar el acceso. Inténtalo de nuevo.",
				en: "We could not complete the sign-in. Try again.",
			});
		}
	}
}

function attempt(
	ctx: Ctx,
	input: ProviderLoginInput,
	tokenHash: string | null,
	meta: { userAgent?: string },
): Promise<LoginResult> {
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
		const [linked] = link
			? await tx.select().from(users).where(eq(users.id, link.userId)).limit(1)
			: [];
		// An identity somehow linked to an agent counts as unknown: agents never sign in.
		if (link && linked?.kind !== "agent") {
			const user = assertCanSignIn(linked);
			return finish(ctx, tx, user, meta, applyInvitation(tokenHash));
		}

		if (!input.emailVerified)
			throw new PulsoError("forbidden", {
				es: `Tu correo no está verificado en ${PROVIDER_LABEL[input.provider]}`,
				en: `Your email is not verified on ${PROVIDER_LABEL[input.provider]}`,
			});
		const email = input.email;

		const [existing] = await tx
			.select()
			.from(users)
			.where(and(eq(users.email, email), ne(users.kind, "agent")))
			.limit(1);
		if (existing) {
			let user = assertCanSignIn(existing);
			if (user.emailVerifiedAt === null) {
				// This address was never proven by whoever registered it: that
				// person may not be the owner, so they lose their password and
				// every session before the provider-verified owner gets in.
				const now = ctx.now();
				await tx
					.update(users)
					.set({ passwordHash: null, emailVerifiedAt: now })
					.where(eq(users.id, user.id));
				await revokeUserSessions(ctx, user.id, undefined, tx);
				// A reset link handed out while the address was unproven would
				// let its holder set a password on the account again.
				await tx
					.delete(passwordResets)
					.where(eq(passwordResets.userId, user.id));
				user = { ...user, passwordHash: null, emailVerifiedAt: now };
			}
			await tx.insert(oauthAccounts).values({
				provider: input.provider,
				providerUserId: input.providerUserId,
				userId: user.id,
				createdAt: ctx.now(),
			});
			return finish(ctx, tx, user, meta, applyInvitation(tokenHash));
		}

		if (tokenHash === null) throw noInvitation(ctx);
		const inv = await loadLiveInvitation(ctx, tx, tokenHash);
		if (inv.email !== null && inv.email !== email)
			throw new PulsoError("forbidden", {
				es: "Esta invitación es para otro correo",
				en: "This invitation is for another email",
			});
		const { user } = await createUserFromInvitation(ctx, tx, inv, {
			email,
			name: cleanName(input.name, email),
			passwordHash: null,
			avatarUrl: cleanAvatar(input.avatarUrl),
			emailVerified: true,
			...(input.locale ? { locale: input.locale } : {}),
		});
		await tx.insert(oauthAccounts).values({
			provider: input.provider,
			providerUserId: input.providerUserId,
			userId: user.id,
			createdAt: ctx.now(),
		});
		return finish(ctx, tx, user, meta, "accepted");
	});
}

/**
 * What a pending invitation means for someone who already has an account:
 * nothing is written. Joining a workspace takes a visit to its invitation page
 * (the callback sends them there), so a crafted `?invite=` link can never add
 * a person to a workspace they have not seen.
 */
function applyInvitation(tokenHash: string | null): InvitationOutcome {
	return tokenHash === null ? "none" : "not_applied";
}

async function finish(
	ctx: Ctx,
	tx: Tx,
	user: LoginRow,
	meta: { userAgent?: string },
	invitation: InvitationOutcome,
): Promise<LoginResult> {
	const sessionToken = await createSession(ctx, tx, user.id, meta.userAgent);
	return { user: toUserDTO(user), sessionToken, invitation };
}
