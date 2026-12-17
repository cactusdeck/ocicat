import {
	type AcceptInvitationInput,
	AcceptInvitationInput as AcceptInvitationInputSchema,
	type CreateInvitationInput,
	CreateInvitationInput as CreateInvitationInputSchema,
	DEFAULT_LOCALE,
	type InvitationDTO,
	type InvitationPreviewDTO,
	type Locale,
	OcicatError,
	type Role,
	type UserDTO,
	unauthenticated,
	type WorkspaceDTO,
} from "@ocicat/shared";
import { and, desc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import {
	invitations,
	memberships,
	teamMembers,
	teams,
	users,
	workspaces,
} from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx, Tx } from "../db/types";
import { appNameOf } from "../extensions";
import { assertCan, assertNoToken, can } from "../policy";
import { recordAdminEvent } from "./adminEvents";
import { createSession } from "./auth";
import { mailLocale, mailReady, sendMailWithin } from "./mail";
import {
	loadMailBrand,
	type MailBlock,
	renderBrandedMail,
} from "./mailTemplates";
import {
	parseTeamIds,
	toInvitationDTO,
	toUserDTO,
	toWorkspaceDTO,
} from "./mappers";
import { NEW_USER_NOTIFY_PREFS } from "./notifyPrefs";
import { announceMember, announceTeamProjects } from "./realtime";
import { requireUser } from "./users";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

type InvitationRow = typeof invitations.$inferSelect;

const expired = (ctx: Pick<Ctx, "hooks">) =>
	new OcicatError("expired", {
		es: `Esta invitación ya no sirve. Pide una nueva a quien administra tu ${appNameOf(ctx)}.`,
		en: `This invitation no longer works. Ask your ${appNameOf(ctx)} administrator for a new one.`,
	});
const invitationNotFound = () =>
	new OcicatError("not_found", {
		es: "No encontramos esa invitación",
		en: "We could not find that invitation",
	});
const loginRequired = () =>
	new OcicatError(
		"conflict",
		{
			es: "Ya tienes una cuenta. Inicia sesión para aceptar la invitación.",
			en: "You already have an account. Sign in to accept the invitation.",
		},
		{ reason: "login_required" },
	);

/**
 * Accepting proves the address only when the token reached it by mail
 * (`emailed_at`); a link the admin handed over could have reached anyone.
 * `createInvitation` never hands the link of a mailed invitation back.
 */
const provesEmail = (inv: InvitationRow): boolean =>
	inv.email !== null && inv.emailedAt !== null;

/** Pending = not revoked, not expired and, for email invitations, not yet accepted. */
function isLive(inv: InvitationRow, now: number): boolean {
	return (
		inv.revokedAt === null &&
		inv.expiresAt > now &&
		(inv.email === null || inv.acceptedAt === null)
	);
}

/**
 * An invitation is only as good as its creator's current right to invite:
 * removal, demotion or disabling of the creator kills it.
 */
async function creatorMayInvite(
	ctx: Ctx,
	db: DbOrTx,
	inv: InvitationRow,
): Promise<boolean> {
	return can(
		ctx,
		{ kind: "user", userId: inv.createdBy, via: "web" },
		"member.invite",
		{ type: "workspace", workspaceId: inv.workspaceId },
		db,
	);
}

async function findByTokenHash(
	db: DbOrTx,
	tokenHash: string,
): Promise<InvitationRow | undefined> {
	const [row] = await db
		.select()
		.from(invitations)
		.where(eq(invitations.tokenHash, tokenHash))
		.limit(1);
	return row;
}

/** The invitation behind `tokenHash` if it can still be accepted; otherwise `expired`. */
export async function loadLiveInvitation(
	ctx: Ctx,
	db: DbOrTx,
	tokenHash: string,
): Promise<InvitationRow> {
	const row = await findByTokenHash(db, tokenHash);
	if (
		!row ||
		!isLive(row, ctx.now()) ||
		!(await creatorMayInvite(ctx, db, row))
	)
		throw expired(ctx);
	return row;
}

function invitationMessage(
	locale: Locale,
	inviter: string,
	workspace: string,
	url: string,
	app: string,
): { subject: string; body: MailBlock[] } {
	if (locale === "en") {
		return {
			subject: `${inviter} invited you to ${workspace} on ${app}`,
			body: [
				{
					kind: "paragraph",
					text: `${inviter} invited you to join ${workspace} on ${app}.`,
				},
				{
					kind: "paragraph",
					text: "Use this link to accept. It works once and expires in 7 days.",
				},
				{ kind: "button", text: "Accept the invitation", url },
				{
					kind: "paragraph",
					text: "If you weren't expecting it, you can ignore this message.",
				},
			],
		};
	}
	return {
		subject: `${inviter} te invitó a ${workspace} en ${app}`,
		body: [
			{
				kind: "paragraph",
				text: `${inviter} te invitó a unirte a ${workspace} en ${app}.`,
			},
			{
				kind: "paragraph",
				text: "Usa este enlace para aceptar. Sirve una sola vez y vence en 7 días.",
			},
			{ kind: "button", text: "Aceptar la invitación", url },
			{
				kind: "paragraph",
				text: "Si no lo esperabas, puedes ignorar este mensaje.",
			},
		],
	};
}

/**
 * Creates an invitation and mails it when it has an address and mail works.
 * `url` (it carries the token) comes back only when nobody was mailed: the
 * link of a mailed invitation reaches the address alone, which is what lets
 * accepting it prove the address.
 */
export async function createInvitation(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
	input: CreateInvitationInput,
): Promise<{
	invitation: InvitationDTO;
	url: string | null;
	emailed: boolean;
}> {
	const data = parseInput(CreateInvitationInputSchema, input);
	const token = ctx.randomToken();
	const tokenHash = await ctx.sha256(token);
	const teamIds = [...new Set(data.teamIds)];

	const { row, inviter, workspaceName } = await runTx(ctx, async (tx) => {
		const ws = await resolveWorkspace(tx, wsRef);
		await assertCan(
			ctx,
			actor,
			"member.invite",
			{ type: "workspace", workspaceId: ws.id },
			tx,
		);
		const inviter = await requireUser(tx, actor);

		if (teamIds.length > 0) {
			if (data.role === "guest")
				throw new OcicatError(
					"validation",
					{
						es: "Las personas invitadas como invitado no pueden estar en equipos",
						en: "People invited as guests cannot be in teams",
					},
					{ field: "teamIds" },
				);
			const found = await tx
				.select({ id: teams.id })
				.from(teams)
				.where(and(eq(teams.workspaceId, ws.id), inArray(teams.id, teamIds)));
			if (found.length !== teamIds.length)
				throw new OcicatError(
					"validation",
					{
						es: "Alguno de los equipos no existe en este espacio",
						en: "One of the teams does not exist in this workspace",
					},
					{ field: "teamIds" },
				);
		}

		const now = ctx.now();
		if (data.email) {
			const [already] = await tx
				.select({ id: users.id })
				.from(users)
				.innerJoin(memberships, eq(memberships.userId, users.id))
				.where(
					and(eq(users.email, data.email), eq(memberships.workspaceId, ws.id)),
				)
				.limit(1);
			if (already)
				throw new OcicatError(
					"conflict",
					{
						es: "Esa persona ya es parte de este espacio",
						en: "That person is already in this workspace",
					},
					{ field: "email" },
				);
			// Re-inviting replaces the pending invitation (acts as "resend").
			await tx
				.update(invitations)
				.set({ revokedAt: now })
				.where(
					and(
						eq(invitations.workspaceId, ws.id),
						eq(invitations.email, data.email),
						isNull(invitations.revokedAt),
						isNull(invitations.acceptedAt),
						gt(invitations.expiresAt, now),
					),
				);
		}

		const row = {
			id: ctx.newId(),
			workspaceId: ws.id,
			email: data.email ?? null,
			role: data.role,
			teamIds: JSON.stringify(teamIds),
			tokenHash,
			createdBy: inviter.id,
			createdAt: now,
			expiresAt: now + INVITATION_TTL_MS,
			revokedAt: null,
			acceptedAt: null,
			acceptedBy: null,
			emailedAt: null,
		};
		await tx.insert(invitations).values(row);
		await recordAdminEvent(ctx, tx, actor, {
			kind: "member.invited",
			workspaceId: ws.id,
			projectId: null,
			targetId: row.id,
			data: { role: row.role, email: row.email, teams: teamIds.length },
		});
		return { row, inviter, workspaceName: ws.name };
	});

	const url = `${ctx.publicUrl}/invite/${token}`;
	let emailed = false;
	const mailer = (await mailReady(ctx)) ? ctx.mailer : null;
	if (mailer && row.email) {
		const locale = mailLocale(inviter.locale);
		const { subject, body } = invitationMessage(
			locale,
			inviter.name,
			workspaceName,
			url,
			appNameOf(ctx),
		);
		try {
			const mail = await renderBrandedMail(
				ctx,
				"invitation",
				await loadMailBrand(ctx, locale),
				locale,
				body,
				{},
				{ inviteUrl: url, workspaceName, inviterName: inviter.name },
			);
			// After the transaction; awaited only to report `emailed` truthfully.
			await sendMailWithin(mailer, { to: row.email, subject, ...mail });
			emailed = true;
		} catch {
			// Failed or slow: the invitation exists; the interface shows the link to copy.
		}
	}
	if (emailed) {
		// Only a mail that went out lets accepting prove the address; a link the
		// admin handed over proves nothing. A failure here leaves it unproven.
		await runTx(ctx, async (tx) => {
			await tx
				.update(invitations)
				.set({ emailedAt: ctx.now() })
				.where(eq(invitations.id, row.id));
		}).catch(() =>
			ctx.log.warn("The sending of an invitation could not be recorded"),
		);
	}
	return {
		invitation: toInvitationDTO(row),
		url: emailed ? null : url,
		emailed,
	};
}

export async function listInvitations(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
): Promise<InvitationDTO[]> {
	const ws = await resolveWorkspace(ctx.db, wsRef);
	await assertCan(ctx, actor, "member.invite", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const rows = await ctx.db
		.select()
		.from(invitations)
		.where(
			and(
				eq(invitations.workspaceId, ws.id),
				isNull(invitations.revokedAt),
				gt(invitations.expiresAt, ctx.now()),
				or(isNull(invitations.email), isNull(invitations.acceptedAt)),
			),
		)
		.orderBy(desc(invitations.createdAt), desc(invitations.id));
	const mayInvite = new Map<string, boolean>();
	const live: InvitationRow[] = [];
	for (const row of rows) {
		let ok = mayInvite.get(row.createdBy);
		if (ok === undefined) {
			ok = await creatorMayInvite(ctx, ctx.db, row);
			mayInvite.set(row.createdBy, ok);
		}
		if (ok) live.push(row);
	}
	return live.map(toInvitationDTO);
}

export async function revokeInvitation(
	ctx: Ctx,
	actor: Actor,
	invitationId: string,
): Promise<void> {
	await runTx(ctx, async (tx) => {
		const [inv] = await tx
			.select()
			.from(invitations)
			.where(eq(invitations.id, invitationId))
			.limit(1);
		if (!inv) throw invitationNotFound();
		try {
			await assertCan(
				ctx,
				actor,
				"member.invite",
				{ type: "workspace", workspaceId: inv.workspaceId },
				tx,
			);
		} catch (e) {
			if (e instanceof OcicatError && e.code === "not_found")
				throw invitationNotFound();
			throw e;
		}
		if (inv.revokedAt === null) {
			await tx
				.update(invitations)
				.set({ revokedAt: ctx.now() })
				.where(eq(invitations.id, inv.id));
			await recordAdminEvent(ctx, tx, actor, {
				kind: "invitation.revoked",
				workspaceId: inv.workspaceId,
				projectId: null,
				targetId: inv.id,
				data: { email: inv.email },
			});
		}
	});
}

export async function previewInvitation(
	ctx: Ctx,
	token: string,
): Promise<InvitationPreviewDTO> {
	const inv = await loadLiveInvitation(ctx, ctx.db, await ctx.sha256(token));
	const [ws] = await ctx.db
		.select({ name: workspaces.name })
		.from(workspaces)
		.where(eq(workspaces.id, inv.workspaceId))
		.limit(1);
	const [inviter] = await ctx.db
		.select({ name: users.name })
		.from(users)
		.where(eq(users.id, inv.createdBy))
		.limit(1);
	if (!ws || !inviter) throw expired(ctx);
	const accountExists = inv.email ? await emailTaken(ctx.db, inv.email) : false;
	return {
		workspaceName: ws.name,
		inviterName: inviter.name,
		email: inv.email,
		role: inv.role as Role,
		accountExists,
	};
}

/**
 * Tx-level helper: adds `userId` to the invitation's workspace (an existing
 * membership and its role are never changed), applies the invitation's teams
 * that still exist when the membership is new and the role is not guest, and
 * claims an email invitation (single use). Throws `expired` when the
 * invitation is no longer live, which rolls the caller's transaction back.
 * Callers must have inserted `userId` already when it is a new user.
 */
export async function addMemberFromInvitation(
	ctx: Ctx,
	tx: Tx,
	inv: InvitationRow,
	userId: string,
): Promise<void> {
	const now = ctx.now();
	// Re-read inside the writing transaction: the caller's earlier read is stale.
	const [fresh] = await tx
		.select()
		.from(invitations)
		.where(eq(invitations.id, inv.id))
		.limit(1);
	if (
		!fresh ||
		!isLive(fresh, now) ||
		!(await creatorMayInvite(ctx, tx, fresh))
	)
		throw expired(ctx);

	const [existing] = await tx
		.select({ role: memberships.role })
		.from(memberships)
		.where(
			and(
				eq(memberships.workspaceId, fresh.workspaceId),
				eq(memberships.userId, userId),
			),
		)
		.limit(1);
	if (!existing) {
		let joinedTeams: string[] = [];
		await tx.insert(memberships).values({
			workspaceId: fresh.workspaceId,
			userId,
			role: fresh.role,
			createdAt: now,
		});
		const wanted = parseTeamIds(fresh.teamIds);
		if (fresh.role !== "guest" && wanted.length > 0) {
			const alive = await tx
				.select({ id: teams.id })
				.from(teams)
				.where(
					and(
						eq(teams.workspaceId, fresh.workspaceId),
						inArray(teams.id, wanted),
					),
				);
			if (alive.length > 0)
				await tx
					.insert(teamMembers)
					.values(alive.map((t) => ({ teamId: t.id, userId })));
			joinedTeams = alive.map((t) => t.id);
		}
		const joined: Actor = { kind: "user", userId, via: "web" };
		announceMember(tx, ctx, joined, fresh.workspaceId, userId);
		await announceTeamProjects(tx, ctx, joined, joinedTeams);
		await recordAdminEvent(ctx, tx, joined, {
			kind: "member.joined",
			workspaceId: fresh.workspaceId,
			projectId: null,
			targetId: userId,
			data: { role: fresh.role, invitationId: fresh.id },
		});
	}
	if (fresh.email !== null)
		await tx
			.update(invitations)
			.set({ acceptedAt: now, acceptedBy: userId })
			.where(eq(invitations.id, fresh.id));
}

/**
 * Tx-level helper for any sign-up that arrives through an invitation (password
 * form, Google/GitHub): creates the person (locale of the screen they used,
 * never the inviter's; theme "system", never instance admin) and joins them to the
 * workspace via `addMemberFromInvitation`. `email` must be normalized and free
 * (the caller checks inside the same `tx`); `passwordHash` is null for OAuth.
 */
export async function createUserFromInvitation(
	ctx: Ctx,
	tx: Tx,
	inv: InvitationRow,
	profile: {
		email: string;
		name: string;
		passwordHash: string | null;
		avatarUrl?: string | null;
		/** The provider vouched for the email (a mailed email invitation vouches for it too). */
		emailVerified?: boolean;
		/** The language of the screen the person signed up from; the default when absent. */
		locale?: Locale;
	},
): Promise<{ user: typeof users.$inferSelect; workspaceId: string }> {
	const [inviter] = await tx
		.select({ id: users.id })
		.from(users)
		.where(eq(users.id, inv.createdBy))
		.limit(1);
	if (!inviter) throw expired(ctx);
	const user = {
		id: ctx.newId(),
		kind: "person" as const,
		email: profile.email,
		name: profile.name,
		passwordHash: profile.passwordHash,
		avatarUrl: profile.avatarUrl ?? null,
		locale: profile.locale ?? DEFAULT_LOCALE,
		theme: "system",
		density: "comfortable",
		contentWidth: "contained",
		taskView: "drawer",
		isInstanceAdmin: false,
		createdAt: ctx.now(),
		disabledAt: null,
		avatarColor: null,
		// The token was mailed to this email, or the provider vouched for it.
		emailVerifiedAt:
			provesEmail(inv) || profile.emailVerified === true ? ctx.now() : null,
		...NEW_USER_NOTIFY_PREFS,
	};
	await tx.insert(users).values(user);
	await addMemberFromInvitation(ctx, tx, inv, user.id);
	return { user, workspaceId: inv.workspaceId };
}

export async function acceptInvitation(
	ctx: Ctx,
	actor: Actor | null,
	token: string,
	input: AcceptInvitationInput,
): Promise<{ user: UserDTO; workspace: WorkspaceDTO; sessionToken?: string }> {
	assertNoToken(actor);
	const data = parseInput(AcceptInvitationInputSchema, input);
	const tokenHash = await ctx.sha256(token);
	// Cheap read first: don't spend a password hash on a dead token.
	const first = await loadLiveInvitation(ctx, ctx.db, tokenHash);

	if (actor) return acceptWithSession(ctx, actor, tokenHash);

	const email = first.email ?? data.email;
	if (!email)
		throw new OcicatError(
			"validation",
			{ es: "Escribe tu correo", en: "Enter your email" },
			{ field: "email" },
		);
	if (await emailTaken(ctx.db, email)) throw loginRequired();
	if (data.name === undefined)
		throw new OcicatError(
			"validation",
			{ es: "Escribe tu nombre", en: "Enter your name" },
			{ field: "name" },
		);
	if (data.password === undefined)
		throw new OcicatError(
			"validation",
			{ es: "Elige una contraseña", en: "Choose a password" },
			{
				field: "password",
			},
		);
	const { name, password } = data;
	const passwordHash = await ctx.hasher.hash(password);

	try {
		return await runTx(ctx, async (tx) => {
			// Hashing was slow: the invitation or the email may have changed since.
			const inv = await loadLiveInvitation(ctx, tx, tokenHash);
			const finalEmail = inv.email ?? email;
			if (inv.email !== null && inv.email !== email) throw expired(ctx);
			if (await emailTaken(tx, finalEmail)) throw loginRequired();
			const created = await createUserFromInvitation(ctx, tx, inv, {
				email: finalEmail,
				name,
				passwordHash,
				...(data.locale ? { locale: data.locale } : {}),
			});
			const sessionToken = await createSession(ctx, tx, created.user.id);
			return {
				user: toUserDTO(created.user),
				workspace: await loadWorkspaceDTO(ctx, tx, created.workspaceId),
				sessionToken,
			};
		});
	} catch (err) {
		if (err instanceof OcicatError) throw err;
		// A unique-constraint race (another process): report what now holds.
		if (await emailTaken(ctx.db, email)) throw loginRequired();
		await loadLiveInvitation(ctx, ctx.db, tokenHash);
		throw err;
	}
}

async function loadWorkspaceDTO(
	ctx: Pick<Ctx, "hooks">,
	db: DbOrTx,
	id: string,
): Promise<WorkspaceDTO> {
	const [ws] = await db
		.select()
		.from(workspaces)
		.where(eq(workspaces.id, id))
		.limit(1);
	if (!ws) throw expired(ctx);
	return toWorkspaceDTO(ws);
}

async function emailTaken(db: DbOrTx, email: string): Promise<boolean> {
	const [u] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, email))
		.limit(1);
	return u !== undefined;
}

async function acceptWithSession(
	ctx: Ctx,
	actor: Actor,
	tokenHash: string,
): Promise<{ user: UserDTO; workspace: WorkspaceDTO }> {
	try {
		return await runTx(ctx, async (tx) => {
			const me = await requireUser(tx, actor);
			// An agent has no session: it is answered like a missing one.
			if (me.kind !== "person") throw unauthenticated();
			const inv = await loadLiveInvitation(ctx, tx, tokenHash);
			if (inv.email !== null && inv.email !== me.email)
				throw new OcicatError("forbidden", {
					es: "Esta invitación es para otro correo",
					en: "This invitation is for another email",
				});
			await addMemberFromInvitation(ctx, tx, inv, me.id);
			// The token was mailed to this very email: following it proves it.
			let person = me;
			if (provesEmail(inv) && me.emailVerifiedAt === null) {
				const verifiedAt = ctx.now();
				await tx
					.update(users)
					.set({ emailVerifiedAt: verifiedAt })
					.where(eq(users.id, me.id));
				person = { ...me, emailVerifiedAt: verifiedAt };
			}
			return {
				user: toUserDTO(person),
				workspace: await loadWorkspaceDTO(ctx, tx, inv.workspaceId),
			};
		});
	} catch (err) {
		if (err instanceof OcicatError || actor.kind !== "user") throw err;
		// A membership race surfacing as a driver error: already a member is success.
		const inv = await findByTokenHash(ctx.db, tokenHash);
		const [me] = await ctx.db
			.select()
			.from(users)
			.where(eq(users.id, actor.userId))
			.limit(1);
		if (inv && me) {
			const [m] = await ctx.db
				.select({ role: memberships.role })
				.from(memberships)
				.where(
					and(
						eq(memberships.workspaceId, inv.workspaceId),
						eq(memberships.userId, me.id),
					),
				)
				.limit(1);
			if (m)
				return {
					user: toUserDTO(me),
					workspace: await loadWorkspaceDTO(ctx, ctx.db, inv.workspaceId),
				};
		}
		await loadLiveInvitation(ctx, ctx.db, tokenHash);
		throw err;
	}
}
