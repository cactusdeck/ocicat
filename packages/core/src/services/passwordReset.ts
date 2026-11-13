import {
	normalizeEmail,
	PulsoError,
	ResetConfirmInput,
	ResetRequestInput,
} from "@cactusdeck/pulso-shared";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { memberships, passwordResets, users } from "../db/schema";
import { runTx } from "../db/tx";
import { assertCan, can } from "../policy";
import { revokeUserSessions } from "./auth";
import { requireUser } from "./users";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

const RESET_TTL_MS = 60 * 60 * 1000;

const expired = () =>
	new PulsoError("expired", "Este enlace ya no sirve. Pide uno nuevo.");

/** Replaces any unused reset of the user with a fresh one; returns the URL. */
async function issueReset(
	ctx: Ctx,
	userId: string,
	verifiesEmail: boolean,
): Promise<string> {
	const token = ctx.randomToken();
	const tokenHash = await ctx.sha256(token);
	const now = ctx.now();
	await runTx(ctx, async (tx) => {
		await tx
			.delete(passwordResets)
			.where(
				and(eq(passwordResets.userId, userId), isNull(passwordResets.usedAt)),
			);
		await tx.insert(passwordResets).values({
			id: ctx.newId(),
			userId,
			tokenHash,
			createdAt: now,
			expiresAt: now + RESET_TTL_MS,
			usedAt: null,
			verifiesEmail,
		});
	});
	return `${ctx.publicUrl}/reset/${token}`;
}

const escapeHtml = (s: string) =>
	s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");

function resetMessage(locale: string, name: string, url: string) {
	if (locale === "en") {
		const text = `Hi ${name},\n\nUse this link to choose a new password. It works once and expires in 1 hour:\n\n${url}\n\nIf you didn't ask for it, you can ignore this message.`;
		return { subject: "Reset your Pulso password", text };
	}
	const text = `Hola ${name},\n\nUsa este enlace para elegir una contraseña nueva. Sirve una sola vez y vence en 1 hora:\n\n${url}\n\nSi no lo pediste, puedes ignorar este mensaje.`;
	return { subject: "Cambia tu contraseña de Pulso", text };
}

export async function requestPasswordReset(
	ctx: Ctx,
	input: ResetRequestInput,
): Promise<void> {
	const { email } = parseInput(ResetRequestInput, input);
	if (!ctx.mailer) return;
	const [user] = await ctx.db
		.select()
		.from(users)
		.where(eq(users.email, normalizeEmail(email)))
		.limit(1);
	if (!user) return;
	if (user.kind !== "person" || user.disabledAt !== null || !user.email) return;

	// Emailed to the account's own address: using it proves the address.
	const url = await issueReset(ctx, user.id, true);
	const { subject, text } = resetMessage(user.locale, user.name, url);
	const html = `<p>${escapeHtml(text).replace(/\n\n/g, "</p><p>").replace(/\n/g, "<br>")}</p>`;
	// Not awaited: response time must not reveal whether the account exists.
	// Delivery failures are swallowed for the same reason.
	try {
		void Promise.resolve(
			ctx.mailer.send({ to: user.email, subject, text, html }),
		).catch(() => {});
	} catch {
		// A mailer that throws synchronously is treated like a failed delivery.
	}
}

const onlyInstanceAdmins = () =>
	new PulsoError(
		"forbidden",
		"Solo quien administra la instalación puede crear este enlace",
	);

export async function createPasswordResetLink(
	ctx: Ctx,
	actor: Actor,
	userId: string,
): Promise<{ url: string }> {
	const self = await requireUser(ctx.db, actor);

	// Permission first, so existence of `userId` is not revealed to people who
	// could never use this.
	const isInstanceAdmin = await can(ctx, actor, "instance.manage", {
		type: "instance",
	});
	const adminOf: string[] = [];
	if (!isInstanceAdmin) {
		const mine = await ctx.db
			.select({ workspaceId: memberships.workspaceId })
			.from(memberships)
			.where(eq(memberships.userId, self.id));
		for (const { workspaceId } of mine) {
			if (
				await can(ctx, actor, "member.manage", {
					type: "workspace",
					workspaceId,
				})
			)
				adminOf.push(workspaceId);
		}
		if (adminOf.length === 0) throw onlyInstanceAdmins();
	}

	const [target] = await ctx.db
		.select()
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	if (!target)
		throw new PulsoError("not_found", "No encontramos a esa persona");
	if (target.id === self.id)
		throw new PulsoError(
			"validation",
			"Para cambiar tu propia contraseña usa «Cambiar contraseña»",
			{ field: "userId" },
		);

	if (!isInstanceAdmin) {
		// A workspace admin may only reset people who live entirely inside
		// workspaces they administer and who are not admins themselves.
		const theirs = await ctx.db
			.select({ workspaceId: memberships.workspaceId, role: memberships.role })
			.from(memberships)
			.where(eq(memberships.userId, target.id));
		if (
			target.isInstanceAdmin ||
			theirs.length === 0 ||
			theirs.some((m) => m.role === "admin" || !adminOf.includes(m.workspaceId))
		)
			throw onlyInstanceAdmins();
	}

	if (target.kind !== "person" || target.disabledAt !== null)
		throw new PulsoError(
			"validation",
			"Solo se puede generar un enlace para una persona activa",
			{ field: "userId" },
		);

	// Handed over by an admin, not mailed: proves nothing about the address.
	return { url: await issueReset(ctx, target.id, false) };
}

export async function confirmPasswordReset(
	ctx: Ctx,
	input: ResetConfirmInput,
): Promise<void> {
	const { token, password } = parseInput(ResetConfirmInput, input);
	const tokenHash = await ctx.sha256(token);
	const now = ctx.now();

	// Cheap read first: don't spend a password hash on a dead token.
	const [existing] = await ctx.db
		.select({
			usedAt: passwordResets.usedAt,
			expiresAt: passwordResets.expiresAt,
		})
		.from(passwordResets)
		.where(eq(passwordResets.tokenHash, tokenHash))
		.limit(1);
	if (!existing || existing.usedAt !== null || existing.expiresAt <= now)
		throw expired();

	const passwordHash = await ctx.hasher.hash(password);

	await runTx(ctx, async (tx) => {
		// Claiming the row (unused and unexpired) is atomic: only one caller wins.
		const [claimed] = await tx
			.update(passwordResets)
			.set({ usedAt: now })
			.where(
				and(
					eq(passwordResets.tokenHash, tokenHash),
					isNull(passwordResets.usedAt),
					gt(passwordResets.expiresAt, now),
				),
			)
			.returning();
		if (!claimed) throw expired();

		const [current] = await tx
			.select({ emailVerifiedAt: users.emailVerifiedAt })
			.from(users)
			.where(and(eq(users.id, claimed.userId), eq(users.kind, "person")))
			.limit(1);
		const [user] = await tx
			.update(users)
			.set({
				passwordHash,
				// A mailed link proves the address; keep an earlier proof's date.
				...(claimed.verifiesEmail
					? { emailVerifiedAt: current?.emailVerifiedAt ?? now }
					: {}),
			})
			.where(and(eq(users.id, claimed.userId), eq(users.kind, "person")))
			.returning({ id: users.id });
		if (!user) throw expired();
		await revokeUserSessions(ctx, user.id, undefined, tx);
	});
}

/**
 * Same as `createPasswordResetLink`, but addressed through a workspace: the
 * workspace must be visible to the actor and the target must belong to it.
 */
export async function createMemberPasswordResetLink(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
	userId: string,
): Promise<{ url: string }> {
	const ws = await resolveWorkspace(ctx.db, wsRef);
	await assertCan(ctx, actor, "member.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const [membership] = await ctx.db
		.select({ userId: memberships.userId })
		.from(memberships)
		.where(
			and(eq(memberships.workspaceId, ws.id), eq(memberships.userId, userId)),
		)
		.limit(1);
	if (!membership)
		throw new PulsoError(
			"not_found",
			"Esa persona no pertenece a este espacio",
		);
	return createPasswordResetLink(ctx, actor, userId);
}
