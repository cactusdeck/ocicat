import {
	type LoginInput,
	LoginInput as LoginInputSchema,
	type MeDTO,
	normalizeEmail,
	PulsoError,
	type Role,
	type UserDTO,
	unauthenticated,
} from "@cactusdeck/pulso-shared";
import { and, asc, eq, ne } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { memberships, sessions, users, workspaces } from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { assertNoToken } from "../policy";
import { toMeUserDTO, toUserDTO, toWorkspaceDTO } from "./mappers";
import { guardAway, guardOf } from "./tokenWriteGuard";
import { parseInput } from "./validate";

const DAY = 24 * 60 * 60 * 1000;
export const SESSION_TTL_MS = 30 * DAY;
const SESSION_EXTEND_BELOW_MS = 15 * DAY;
const LAST_SEEN_GRANULARITY_MS = 60 * 1000;

const badCredentials = () =>
	new PulsoError("unauthenticated", {
		es: "Correo o contraseña incorrectos",
		en: "Wrong email or password",
	});

/** Creates a session row and returns the raw token (only its hash is stored). */
export async function createSession(
	ctx: Ctx,
	db: DbOrTx,
	userId: string,
	userAgent?: string,
): Promise<string> {
	// The single place every sign-in path ends: an agent never gets a session.
	const [who] = await db
		.select({ kind: users.kind })
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	if (who?.kind !== "person") throw badCredentials();
	const token = ctx.randomToken();
	const now = ctx.now();
	await db.insert(sessions).values({
		id: ctx.newId(),
		tokenHash: await ctx.sha256(token),
		userId,
		createdAt: now,
		expiresAt: now + SESSION_TTL_MS,
		lastSeenAt: now,
		userAgent: userAgent ?? null,
	});
	return token;
}

/**
 * A sign-in decided outside core (an extension's method): a session for that
 * person. Anyone else (disabled, an agent, nobody) is `forbidden`.
 */
export async function signInPerson(
	ctx: Ctx,
	userId: string,
	meta: { userAgent?: string } = {},
): Promise<string> {
	return runTx(ctx, async (tx) => {
		const [who] = await tx
			.select({ kind: users.kind, disabledAt: users.disabledAt })
			.from(users)
			.where(eq(users.id, userId))
			.limit(1);
		if (who?.kind !== "person" || who.disabledAt !== null)
			throw new PulsoError("forbidden", {
				es: "Esa cuenta no puede iniciar sesión",
				en: "That account cannot sign in",
			});
		return createSession(ctx, tx, userId, meta.userAgent);
	});
}

// A real hash from the configured hasher, so verification costs the same
// whether or not the account exists. Computed once per hasher, so per-request
// copies of the ctx share it.
const dummyHashes = new WeakMap<object, Promise<string>>();
function dummyHash(ctx: Ctx): Promise<string> {
	let p = dummyHashes.get(ctx.hasher);
	if (!p) {
		p = ctx.hasher.hash(ctx.randomToken());
		dummyHashes.set(ctx.hasher, p);
	}
	return p;
}

export async function login(
	ctx: Ctx,
	input: LoginInput,
	meta: { userAgent?: string } = {},
): Promise<{ user: UserDTO; sessionToken: string }> {
	const { email, password } = parseInput(LoginInputSchema, input);
	const [row] = await ctx.db
		.select()
		.from(users)
		.where(eq(users.email, normalizeEmail(email)))
		.limit(1);

	const eligible =
		row && row.kind === "person" && row.passwordHash && row.disabledAt === null;
	const stored = eligible ? row.passwordHash : await dummyHash(ctx);
	const ok = await ctx.hasher.verify(password, stored as string);
	if (!eligible || !ok) throw badCredentials();

	const userId = row.id;
	const verifiedHash = row.passwordHash;
	const sessionToken = await runTx(ctx, async (tx) => {
		// The password was checked outside the transaction; a reset, a password
		// change or a disable may have committed since. Re-check before issuing.
		const [current] = await tx
			.select({
				passwordHash: users.passwordHash,
				disabledAt: users.disabledAt,
			})
			.from(users)
			.where(eq(users.id, userId))
			.limit(1);
		if (
			!current ||
			current.passwordHash !== verifiedHash ||
			current.disabledAt !== null
		)
			throw badCredentials();
		return createSession(ctx, tx, userId, meta.userAgent);
	});
	return { user: toUserDTO(row), sessionToken };
}

export async function resolveSession(
	ctx: Ctx,
	token: string,
): Promise<{ actor: Actor; user: UserDTO } | null> {
	if (!token) return null;
	const tokenHash = await ctx.sha256(token);
	const [found] = await ctx.db
		.select({ session: sessions, user: users })
		.from(sessions)
		.innerJoin(users, eq(users.id, sessions.userId))
		.where(eq(sessions.tokenHash, tokenHash))
		.limit(1);
	if (!found) return null;

	const { session, user } = found;
	const now = ctx.now();
	if (session.expiresAt <= now) return null;
	if (user.disabledAt !== null) return null;
	// Only people sign in; an agent never holds a browser session.
	if (user.kind !== "person") return null;

	const patch: Partial<typeof sessions.$inferInsert> = {};
	if (now - session.lastSeenAt >= LAST_SEEN_GRANULARITY_MS)
		patch.lastSeenAt = now;
	if (session.expiresAt - now < SESSION_EXTEND_BELOW_MS)
		patch.expiresAt = now + SESSION_TTL_MS;
	if (Object.keys(patch).length > 0) {
		await runTx(ctx, (tx) =>
			tx.update(sessions).set(patch).where(eq(sessions.id, session.id)),
		);
	}

	return {
		actor: {
			kind: "user",
			userId: user.id,
			via: "web",
			sessionId: session.id,
		},
		user: toUserDTO(user),
	};
}

/**
 * Read-only check of a session: it exists, has not expired and its person is
 * not disabled (and, when `userId` is given, it belongs to that person).
 * Unlike `resolveSession` it never extends or writes the session, so a socket
 * that revalidates every minute cannot keep a session alive.
 */
export async function sessionValid(
	ctx: Ctx,
	sessionId: string,
	userId?: string,
): Promise<boolean> {
	if (!sessionId) return false;
	const [found] = await ctx.db
		.select({
			userId: sessions.userId,
			expiresAt: sessions.expiresAt,
			disabledAt: users.disabledAt,
		})
		.from(sessions)
		.innerJoin(users, eq(users.id, sessions.userId))
		.where(eq(sessions.id, sessionId))
		.limit(1);
	if (!found) return false;
	if (userId !== undefined && found.userId !== userId) return false;
	return found.expiresAt > ctx.now() && found.disabledAt === null;
}

export async function logout(ctx: Ctx, actor: Actor): Promise<void> {
	assertNoToken(actor);
	if (actor.kind !== "user" || !actor.sessionId) return;
	const sessionId = actor.sessionId;
	await runTx(ctx, (tx) =>
		tx.delete(sessions).where(eq(sessions.id, sessionId)),
	);
}

/**
 * Closes every session of `userId`, except `exceptSessionId` when given.
 * Pass `db` (a tx) when already inside `runTx`; otherwise it opens its own.
 */
export async function revokeUserSessions(
	ctx: Ctx,
	userId: string,
	exceptSessionId?: string,
	db?: DbOrTx,
): Promise<void> {
	if (!db) {
		return runTx(ctx, (tx) =>
			revokeUserSessions(ctx, userId, exceptSessionId, tx),
		);
	}
	await db
		.delete(sessions)
		.where(
			exceptSessionId
				? and(eq(sessions.userId, userId), ne(sessions.id, exceptSessionId))
				: eq(sessions.userId, userId),
		);
}

export async function getMe(ctx: Ctx, actor: Actor): Promise<MeDTO> {
	if (actor.kind !== "user") throw unauthenticated();
	const [user] = await ctx.db
		.select()
		.from(users)
		.where(eq(users.id, actor.userId))
		.limit(1);
	if (!user || user.disabledAt !== null) throw unauthenticated();

	const rows = await ctx.db
		.select({ workspace: workspaces, role: memberships.role })
		.from(memberships)
		.innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
		.where(eq(memberships.userId, user.id))
		.orderBy(asc(workspaces.name), asc(workspaces.id));
	return {
		user: toMeUserDTO(user),
		workspaces: rows.map((r) => ({
			// Its admins, signed in, are told about a token write pause in force.
			workspace: toWorkspaceDTO(r.workspace, {
				writesPaused:
					!actor.token &&
					(r.role === "admin" || user.isInstanceAdmin) &&
					guardAway(guardOf(r.workspace), ctx.hooks),
			}),
			role: r.role as Role,
		})),
	};
}
