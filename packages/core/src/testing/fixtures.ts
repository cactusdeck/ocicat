import type { SetupInput } from "@cactusdeck/pulso-shared";
import type { Ctx } from "../ctx";
import {
	invitations,
	memberships,
	teamMembers,
	teams,
	users,
	workspaces,
} from "../db/schema";
import { setup } from "../services/instance";
import { TEST_EPOCH } from "./harness";

type NewUser = typeof users.$inferInsert;
type NewWorkspace = typeof workspaces.$inferInsert;
type NewMembership = typeof memberships.$inferInsert;
type NewTeam = typeof teams.$inferInsert;

/** Inserts a user directly (no service); every field can be overridden. */
export async function seedUser(
	ctx: Pick<Ctx, "db">,
	overrides: Partial<NewUser> = {},
) {
	const id = overrides.id ?? crypto.randomUUID();
	const row = {
		id,
		kind: "person",
		email: `${id}@pulso.test`,
		name: "Test User",
		passwordHash: null,
		avatarUrl: null,
		locale: "en",
		theme: "system",
		isInstanceAdmin: false,
		createdAt: TEST_EPOCH,
		disabledAt: null,
		...overrides,
	} satisfies NewUser;
	await ctx.db.insert(users).values(row);
	return row;
}

/** Inserts a workspace directly (no service). */
export async function seedWorkspace(
	ctx: Pick<Ctx, "db">,
	overrides: Partial<NewWorkspace> = {},
) {
	const id = overrides.id ?? crypto.randomUUID();
	const row = {
		id,
		slug: `ws-${id}`,
		name: "Test Workspace",
		createdAt: TEST_EPOCH,
		...overrides,
	} satisfies NewWorkspace;
	await ctx.db.insert(workspaces).values(row);
	return row;
}

/** Inserts a membership directly; `role` defaults to "member". */
export async function seedMembership(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewMembership, "workspaceId" | "userId"> & Partial<NewMembership>,
) {
	const row = { role: "member", createdAt: TEST_EPOCH, ...input };
	await ctx.db.insert(memberships).values(row);
	return row;
}

/** Inserts a team directly (no service); `memberIds` also inserts team rows. */
export async function seedTeam(
	ctx: Pick<Ctx, "db">,
	input: Pick<NewTeam, "workspaceId"> &
		Partial<NewTeam> & { memberIds?: string[] },
) {
	const { memberIds = [], ...rest } = input;
	const id = rest.id ?? crypto.randomUUID();
	const row = {
		id,
		name: `Team ${id}`,
		createdAt: TEST_EPOCH,
		...rest,
	} satisfies NewTeam;
	await ctx.db.insert(teams).values(row);
	if (memberIds.length > 0)
		await ctx.db
			.insert(teamMembers)
			.values(memberIds.map((userId) => ({ teamId: id, userId })));
	return row;
}

/** Runs `setup` with sensible defaults; returns its result plus the credentials used. */
export async function seedSetup(ctx: Ctx, overrides: Partial<SetupInput> = {}) {
	const input: SetupInput = {
		instanceName: "Acme",
		workspaceName: "Equipo Acme",
		name: "Ana",
		email: "ana@equipo.com",
		password: "correct horse battery",
		...overrides,
	};
	return { ...(await setup(ctx, input)), input };
}

/** Narrows away `null`/`undefined` in tests, failing with a clear message. */
export function expectDefined<T>(
	value: T | null | undefined,
	what = "value",
): T {
	if (value === null || value === undefined) {
		throw new Error(`Expected ${what} to be defined`);
	}
	return value;
}

type NewInvitation = typeof invitations.$inferInsert;

/**
 * Inserts an invitation directly. `token` (default "invite-token") is hashed
 * into `tokenHash`; `teamIds` is stored as the JSON array the service expects.
 */
export async function seedInvitation(
	ctx: Pick<Ctx, "db" | "sha256">,
	input: Pick<NewInvitation, "workspaceId" | "createdBy"> &
		Partial<Omit<NewInvitation, "teamIds">> & {
			token?: string;
			teamIds?: string[];
		},
) {
	const { token = "invite-token", teamIds = [], ...rest } = input;
	const row = {
		id: crypto.randomUUID(),
		email: null,
		role: "member",
		tokenHash: await ctx.sha256(token),
		createdAt: TEST_EPOCH,
		expiresAt: TEST_EPOCH + 7 * 24 * 60 * 60 * 1000,
		revokedAt: null,
		acceptedAt: null,
		acceptedBy: null,
		...rest,
		teamIds: JSON.stringify(teamIds),
	} satisfies NewInvitation;
	await ctx.db.insert(invitations).values(row);
	return { ...row, token };
}

/** Waits until `count` mails reached the test mailer (password-reset mail is sent in the background). */
export async function waitForMail(
	ctx: { sent: readonly unknown[] },
	count = 1,
): Promise<void> {
	for (let i = 0; i < 400; i++) {
		if (ctx.sent.length >= count) return;
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	throw new Error(`Expected ${count} mail(s), got ${ctx.sent.length}`);
}
