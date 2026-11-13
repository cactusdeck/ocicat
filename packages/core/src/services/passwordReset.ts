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
import { can } from "../policy";
import { revokeUserSessions } from "./auth";
import { requireUser } from "./users";
import { parseInput } from "./validate";

const RESET_TTL_MS = 60 * 60 * 1000;

const expired = () =>
	new PulsoError("expired", "Este enlace ya no sirve. Pide uno nuevo.");

/** Replaces any unused reset of the user with a fresh one; returns the URL. */
async function issueReset(ctx: Ctx, userId: string): Promise<string> {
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

	const url = await issueReset(ctx, user.id);
	const { subject, text } = resetMessage(user.locale, user.name, url);
	const html = `<p>${escapeHtml(text).replace(/\n\n/g, "</p><p>").replace(/\n/g, "<br>")}</p>`;
	try {
		await ctx.mailer.send({ to: user.email, subject, text, html });
	} catch {
		// Delivery failures must not reveal whether the account exists.
	}
}

export async function createPasswordResetLink(
	ctx: Ctx,
	actor: Actor,
	userId: string,
): Promise<{ url: string }> {
	await requireUser(ctx.db, actor);
	const [target] = await ctx.db
		.select()
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	if (!target)
		throw new PulsoError("not_found", "No encontramos a esa persona");

	let allowed = await can(ctx, actor, "instance.manage", { type: "instance" });
	if (!allowed) {
		const rows = await ctx.db
			.select({ workspaceId: memberships.workspaceId })
			.from(memberships)
			.where(eq(memberships.userId, userId));
		for (const { workspaceId } of rows) {
			if (
				await can(ctx, actor, "member.manage", {
					type: "workspace",
					workspaceId,
				})
			) {
				allowed = true;
				break;
			}
		}
	}
	if (!allowed)
		throw new PulsoError("forbidden", "No tienes permiso para hacer esto");
	if (target.kind !== "person" || target.disabledAt !== null)
		throw new PulsoError(
			"validation",
			"Solo se puede generar un enlace para una persona activa",
			{ field: "userId" },
		);

	return { url: await issueReset(ctx, userId) };
}

export async function confirmPasswordReset(
	ctx: Ctx,
	input: ResetConfirmInput,
): Promise<void> {
	const { token, password } = parseInput(ResetConfirmInput, input);
	const tokenHash = await ctx.sha256(token);
	const passwordHash = await ctx.hasher.hash(password);
	const now = ctx.now();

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

		const [user] = await tx
			.update(users)
			.set({ passwordHash })
			.where(and(eq(users.id, claimed.userId), eq(users.kind, "person")))
			.returning({ id: users.id });
		if (!user) throw expired();
		await revokeUserSessions(ctx, user.id, undefined, tx);
	});
}
