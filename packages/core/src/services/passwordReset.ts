import {
	type Locale,
	normalizeEmail,
	OcicatError,
	ResetConfirmInput,
	ResetRequestInput,
} from "@ocicat/shared";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { memberships, passwordResets, users } from "../db/schema";
import { runTx } from "../db/tx";
import type { Tx } from "../db/types";
import { appNameOf } from "../extensions";
import { assertCan, can } from "../policy";
import { recordAdminEvent } from "./adminEvents";
import { revokeCredentials } from "./credentials";
import { mailLocale, mailReady } from "./mail";
import {
	loadMailBrand,
	type MailBlock,
	renderBrandedMail,
} from "./mailTemplates";
import { requireUser } from "./users";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

const RESET_TTL_MS = 60 * 60 * 1000;

const expired = () =>
	new OcicatError("expired", {
		es: "Este enlace ya no sirve. Pide uno nuevo.",
		en: "This link no longer works. Ask for a new one.",
	});

/**
 * Replaces any unused reset of the person with a fresh one; returns the URL.
 * `resolveUserId` runs inside the writing transaction, so whatever it checks
 * (permission, state of the target) is still true when the row is written.
 * `createdBy` is the admin a link is handed to (null for a mailed link).
 */
async function issueReset(
	ctx: Ctx,
	resolveUserId: (tx: Tx) => Promise<string>,
	verifiesEmail: boolean,
	createdBy: string | null = null,
): Promise<string> {
	const token = ctx.randomToken();
	const tokenHash = await ctx.sha256(token);
	const now = ctx.now();
	await runTx(ctx, async (tx) => {
		const userId = await resolveUserId(tx);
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
			createdBy,
		});
	});
	return `${ctx.publicUrl}/reset/${token}`;
}

function resetMessage(
	locale: Locale,
	name: string,
	url: string,
	app: string,
): { subject: string; body: MailBlock[] } {
	if (locale === "en")
		return {
			subject: `Reset your ${app} password`,
			body: [
				{ kind: "paragraph", text: `Hi ${name},` },
				{
					kind: "paragraph",
					text: "Use this link to choose a new password. It works once and expires in 1 hour.",
				},
				{ kind: "button", text: "Choose a new password", url },
				{
					kind: "paragraph",
					text: "If you didn't ask for it, you can ignore this message.",
				},
			],
		};
	return {
		subject: `Cambia tu contraseña de ${app}`,
		body: [
			{ kind: "paragraph", text: `Hola ${name},` },
			{
				kind: "paragraph",
				text: "Usa este enlace para elegir una contraseña nueva. Sirve una sola vez y vence en 1 hora.",
			},
			{ kind: "button", text: "Elegir una contraseña nueva", url },
			{
				kind: "paragraph",
				text: "Si no lo pediste, puedes ignorar este mensaje.",
			},
		],
	};
}

export async function requestPasswordReset(
	ctx: Ctx,
	input: ResetRequestInput,
): Promise<void> {
	const { email } = parseInput(ResetRequestInput, input);
	if (!(await mailReady(ctx))) return;
	const [user] = await ctx.db
		.select()
		.from(users)
		.where(eq(users.email, normalizeEmail(email)))
		.limit(1);
	if (!user) return;
	if (user.kind !== "person" || user.disabledAt !== null || !user.email) return;

	// Not awaited: the answer must not depend on whether the account exists
	// (issuing a reset is a database write, sending is slow). Failures are
	// swallowed for the same reason.
	const { id, email: to, locale, name } = user;
	void (async () => {
		// Emailed to the account's own address: using it proves the address.
		const url = await issueReset(ctx, async () => id, true);
		const lang = mailLocale(locale);
		const { subject, body } = resetMessage(lang, name, url, appNameOf(ctx));
		const mail = await renderBrandedMail(
			ctx,
			"password_reset",
			await loadMailBrand(ctx, lang),
			lang,
			body,
			{},
			{ resetUrl: url, personName: name },
		);
		await ctx.mailer?.send({ to, subject, ...mail });
	})().catch(() => {});
}

const onlyInstanceAdmins = () =>
	new OcicatError("forbidden", {
		es: "Solo quien administra la instalación puede crear este enlace",
		en: "Only an installation admin can create this link",
	});

/** Every rule for who may reset whom, evaluated on `db` (a transaction when it matters). Returns the target's id. */
async function authorizeResetLink(
	ctx: Ctx,
	actor: Actor,
	userId: string,
	db: Tx,
): Promise<string> {
	const self = await requireUser(db, actor);

	// Permission first, so existence of `userId` is not revealed to people who
	// could never use this.
	const isInstanceAdmin = await can(
		ctx,
		actor,
		"instance.manage",
		{ type: "instance" },
		db,
	);
	const adminOf: string[] = [];
	if (!isInstanceAdmin) {
		const mine = await db
			.select({ workspaceId: memberships.workspaceId })
			.from(memberships)
			.where(eq(memberships.userId, self.id));
		for (const { workspaceId } of mine) {
			if (
				await can(
					ctx,
					actor,
					"member.manage",
					{ type: "workspace", workspaceId },
					db,
				)
			)
				adminOf.push(workspaceId);
		}
		if (adminOf.length === 0) throw onlyInstanceAdmins();
	}

	const [target] = await db
		.select()
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	if (!target)
		throw new OcicatError("not_found", {
			es: "No encontramos a esa persona",
			en: "We could not find that person",
		});
	if (target.id === self.id)
		throw new OcicatError(
			"validation",
			{
				es: "Para cambiar tu propia contraseña usa «Cambiar contraseña»",
				en: "To change your own password use “Change password”",
			},
			{ field: "userId" },
		);

	if (!isInstanceAdmin) {
		// A workspace admin may only reset people who live entirely inside
		// workspaces they administer and who are not admins themselves.
		const theirs = await db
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
		throw new OcicatError(
			"validation",
			{
				es: "Solo se puede generar un enlace para una persona activa",
				en: "A link can only be created for an active person",
			},
			{ field: "userId" },
		);
	return target.id;
}

export async function createPasswordResetLink(
	ctx: Ctx,
	actor: Actor,
	userId: string,
	opts: {
		instanceAdminOnly?: boolean;
		/** The workspace the admin went through, for the admin event. */
		workspaceId?: string;
	} = {},
): Promise<{ url: string }> {
	// Handed over by an admin, not mailed: proves nothing about the address.
	// The rules run inside the transaction that writes the link.
	return {
		url: await issueReset(
			ctx,
			async (tx) => {
				if (opts.instanceAdminOnly)
					await assertCan(
						ctx,
						actor,
						"instance.manage",
						{ type: "instance" },
						tx,
					);
				const target = await authorizeResetLink(ctx, actor, userId, tx);
				// Never the link: it carries the token.
				await recordAdminEvent(ctx, tx, actor, {
					kind: "user.reset_link_created",
					workspaceId: opts.workspaceId ?? null,
					projectId: null,
					targetId: target,
					data: {},
				});
				return target;
			},
			false,
			// Not a user: authorizeResetLink has refused already.
			actor.kind === "user" ? actor.userId : null,
		),
	};
}

/**
 * Whether the admin who created a hand-over link could still create it for
 * its person now (same rules, evaluated in `tx`). The person may have joined
 * another workspace or become an admin, and the creator may have been
 * demoted or disabled since. A link with no recorded creator fails.
 */
async function creatorMayStillReset(
	ctx: Ctx,
	tx: Tx,
	link: { userId: string; createdBy: string | null },
): Promise<boolean> {
	if (link.createdBy === null) return false;
	try {
		await authorizeResetLink(
			ctx,
			{ kind: "user", userId: link.createdBy, via: "web" },
			link.userId,
			tx,
		);
		return true;
	} catch (e) {
		if (e instanceof OcicatError) return false;
		throw e;
	}
}

/**
 * Deletes the unused hand-over links `userId` created, inside the caller's
 * transaction: they lose the right to make them (no longer an installation
 * admin, disabled), so their links go too.
 */
export async function dropResetsIssuedBy(tx: Tx, userId: string) {
	await tx
		.delete(passwordResets)
		.where(
			and(eq(passwordResets.createdBy, userId), isNull(passwordResets.usedAt)),
		);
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
		// A link handed to an admin holds only while that admin could still
		// create it for this person; a mailed one went to the person.
		if (
			!claimed.verifiesEmail &&
			!(await creatorMayStillReset(ctx, tx, claimed))
		)
			throw expired();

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
		// Recovering the account shuts out whoever may have been in it: every
		// session, token and agent sign-in, not only the browser ones.
		await revokeCredentials(ctx, tx, user.id);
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
		throw new OcicatError("not_found", {
			es: "Esa persona no pertenece a este espacio",
			en: "That person does not belong to this workspace",
		});
	return createPasswordResetLink(ctx, actor, userId, { workspaceId: ws.id });
}
