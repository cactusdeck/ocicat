import {
	type Locale,
	PulsoError,
	VerifyEmailInput,
} from "@cactusdeck/pulso-shared";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { emailVerifications, users } from "../db/schema";
import { runTx } from "../db/tx";
import { appNameOf } from "../extensions";
import { assertNoToken } from "../policy";
import { mailLocale, mailReady, sendMailWithin } from "./mail";
import {
	loadMailBrand,
	type MailBlock,
	renderBrandedMail,
} from "./mailTemplates";
import { announce, workspaceIdsOfUser } from "./realtime";
import { requireUser } from "./users";

/** How long a verification link works. */
export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;

/** Used, expired, invented or not the account's address any more: one answer that reveals nothing. */
const invalidLink = () =>
	new PulsoError("expired", {
		es: "El enlace no es válido o venció",
		en: "The link is not valid or has expired",
	});

function verificationMessage(
	locale: Locale,
	name: string,
	url: string,
	app: string,
): { subject: string; body: MailBlock[] } {
	if (locale === "en")
		return {
			subject: `Confirm your email on ${app}`,
			body: [
				{ kind: "paragraph", text: `Hi ${name},` },
				{
					kind: "paragraph",
					text: "Use this link to confirm this email is yours. It works once and expires in 24 hours.",
				},
				{ kind: "button", text: "Confirm my email", url },
				{
					kind: "paragraph",
					text: "If you didn't ask for it, you can ignore this message.",
				},
			],
		};
	return {
		subject: `Confirma tu correo en ${app}`,
		body: [
			{ kind: "paragraph", text: `Hola ${name},` },
			{
				kind: "paragraph",
				text: "Usa este enlace para confirmar que este correo es tuyo. Sirve una sola vez y vence en 24 horas.",
			},
			{ kind: "button", text: "Confirmar mi correo", url },
			{
				kind: "paragraph",
				text: "Si no lo pediste, puedes ignorar este mensaje.",
			},
		],
	};
}

/**
 * "Enviar enlace de verificación": mails the signed-in person a single-use
 * link to `/verify-email/<token>`, valid 24 h, which replaces any earlier one.
 * Never with a token. `sent` is false, without a link, when the email is
 * already verified or the installation has no mail; also when the mail
 * failed (the link exists but reached no one).
 */
export async function requestEmailVerification(
	ctx: Ctx,
	actor: Actor,
): Promise<{ sent: boolean }> {
	assertNoToken(actor);
	const me = await requireUser(ctx.db, actor);
	if (me.kind !== "person" || me.email === null || me.emailVerifiedAt !== null)
		return { sent: false };
	const mailer = (await mailReady(ctx)) ? ctx.mailer : null;
	if (!mailer) return { sent: false };

	const token = ctx.randomToken();
	const tokenHash = await ctx.sha256(token);
	const now = ctx.now();
	const person = await runTx(ctx, async (tx) => {
		// Re-checked where the link is written: a confirmation may have landed since.
		const user = await requireUser(tx, actor);
		if (
			user.kind !== "person" ||
			user.email === null ||
			user.emailVerifiedAt !== null
		)
			return null;
		await tx
			.delete(emailVerifications)
			.where(
				and(
					eq(emailVerifications.userId, user.id),
					isNull(emailVerifications.usedAt),
				),
			);
		await tx.insert(emailVerifications).values({
			id: ctx.newId(),
			userId: user.id,
			email: user.email,
			tokenHash,
			createdAt: now,
			expiresAt: now + EMAIL_VERIFICATION_TTL_MS,
			usedAt: null,
		});
		return { email: user.email, name: user.name, locale: user.locale };
	});
	if (!person) return { sent: false };

	const lang = mailLocale(person.locale);
	const url = `${ctx.publicUrl}/verify-email/${token}`;
	const { subject, body } = verificationMessage(
		lang,
		person.name,
		url,
		appNameOf(ctx),
	);
	try {
		const mail = await renderBrandedMail(
			ctx,
			"verify_email",
			await loadMailBrand(ctx, lang),
			lang,
			body,
			{},
			{ verifyUrl: url, personName: person.name },
		);
		// After the transaction; awaited only to answer `sent` truthfully.
		await sendMailWithin(mailer, { to: person.email, subject, ...mail });
	} catch {
		// The error may name the SMTP server; it is not repeated to the person.
		return { sent: false };
	}
	return { sent: true };
}

/**
 * Follows a verification link (no session needed): marks the address it was
 * sent to as verified and tells that person's tabs (`me`, once per
 * workspace). Any token that cannot do that gets the same `expired` answer.
 */
export async function confirmEmailVerification(
	ctx: Ctx,
	token: string,
): Promise<{ ok: true }> {
	const parsed = VerifyEmailInput.safeParse({ token });
	if (!parsed.success) throw invalidLink();
	const tokenHash = await ctx.sha256(parsed.data.token);
	const now = ctx.now();

	await runTx(ctx, async (tx) => {
		// Claiming the row (unused and unexpired) is atomic: only one caller wins.
		const [claimed] = await tx
			.update(emailVerifications)
			.set({ usedAt: now })
			.where(
				and(
					eq(emailVerifications.tokenHash, tokenHash),
					isNull(emailVerifications.usedAt),
					gt(emailVerifications.expiresAt, now),
				),
			)
			.returning();
		if (!claimed) throw invalidLink();

		const [user] = await tx
			.select()
			.from(users)
			.where(eq(users.id, claimed.userId))
			.limit(1);
		if (
			user?.kind !== "person" ||
			user.disabledAt !== null ||
			user.email !== claimed.email
		)
			throw invalidLink();

		if (user.emailVerifiedAt === null)
			await tx
				.update(users)
				.set({ emailVerifiedAt: now })
				.where(eq(users.id, user.id));
		// Other links of this person have nothing left to prove.
		await tx
			.delete(emailVerifications)
			.where(
				and(
					eq(emailVerifications.userId, user.id),
					isNull(emailVerifications.usedAt),
				),
			);
		for (const workspaceId of await workspaceIdsOfUser(tx, user.id))
			announce(tx, { type: "me", workspaceId, at: now }, user.id);
	});
	return { ok: true };
}
