import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import {
	invitations,
	memberships,
	oauthCodes,
	oauthRefresh,
	passwordResets,
	projectMembers,
	sessions,
	teamMembers,
	teams,
	users,
} from "../db/schema";
import {
	makeApiToken,
	makeOauthClient,
	makeOauthCode,
	makeOauthRefresh,
	seedInvitation,
	seedMembership,
	seedProject,
	seedSetup,
	seedUser,
} from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { createSession, getMe, resolveSession } from "./auth";
import {
	leaveWorkspace,
	listMembers,
	removeMember,
	setUserDisabled,
	updateMember,
} from "./members";
import { createPasswordResetLink } from "./passwordReset";
import { getProjectAccess, listProjects } from "./projects";
import { tokenStillValid } from "./tokenAccess";
import { createWorkspace } from "./workspaces";

const as = (userId: string): Actor => ({ kind: "user", userId, via: "web" });

async function setupWs() {
	const ctx = await createTestCtx();
	const { user: ana, workspace } = await seedSetup(ctx);
	const ws = workspace.id;
	const add = async (
		role: string,
		overrides: Partial<typeof users.$inferInsert> = {},
	) => {
		const u = await seedUser(ctx, overrides);
		await seedMembership(ctx, { workspaceId: ws, userId: u.id, role });
		return u;
	};
	return { ctx, ana, ws, workspace, add };
}

const adminsLeft = async (
	ctx: Awaited<ReturnType<typeof createTestCtx>>,
	ws: string,
) =>
	(
		await ctx.db
			.select()
			.from(memberships)
			.where(eq(memberships.workspaceId, ws))
	).filter((m) => m.role === "admin");

describe("listMembers hasPassword", () => {
	it("does not expose hasPassword on other people", async () => {
		const { ctx, ana, ws } = await setupWs();
		const list = await listMembers(ctx, as(ana.id), ws);
		expect(list.length).toBeGreaterThan(0);
		for (const m of list) expect("hasPassword" in m.user).toBe(false);
	});
});

describe("listMembers", () => {
	it("lists members by name with their teams in this workspace only", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const zed = await add("member", { name: "Zed" });
		const other = await createWorkspace(ctx, as(ana.id), { name: "Other" });
		await ctx.db.insert(teams).values([
			{ id: "t1", workspaceId: ws, name: "A", createdAt: 1 },
			{ id: "t2", workspaceId: other.id, name: "B", createdAt: 1 },
		]);
		await ctx.db.insert(teamMembers).values([
			{ teamId: "t1", userId: zed.id },
			{ teamId: "t2", userId: zed.id },
		]);
		const list = await listMembers(ctx, as(ana.id), ws);
		expect(list.map((m) => m.user.name)).toEqual(["Ana", "Zed"]);
		expect(list[1]).toMatchObject({ role: "member", teamIds: ["t1"] });
		expect(list[0]?.joinedAt).toBeTypeOf("number");
	});

	it("forbids guests and hides the workspace from outsiders", async () => {
		const { ctx, ws, add } = await setupWs();
		const guest = await add("guest");
		const eve = await seedUser(ctx);
		await expect(listMembers(ctx, as(guest.id), ws)).rejects.toMatchObject({
			code: "forbidden",
		});
		await expect(listMembers(ctx, as(eve.id), ws)).rejects.toMatchObject({
			code: "not_found",
		});
	});
});

describe("updateMember", () => {
	it("lets an admin change a role; a member gets forbidden", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const bob = await add("member");
		const cy = await add("member");
		await expect(
			updateMember(ctx, as(bob.id), ws, cy.id, { role: "guest" }),
		).rejects.toMatchObject({ code: "forbidden" });
		const dto = await updateMember(ctx, as(ana.id), ws, bob.id, {
			role: "guest",
		});
		expect(dto).toMatchObject({ role: "guest", user: { id: bob.id } });
	});

	it("rejects an unknown target", async () => {
		const { ctx, ana, ws } = await setupWs();
		const eve = await seedUser(ctx);
		await expect(
			updateMember(ctx, as(ana.id), ws, eve.id, { role: "guest" }),
		).rejects.toMatchObject({
			code: "not_found",
			text: { es: "Esa persona no pertenece a este espacio" },
		});
	});

	it("refuses to demote the last admin but allows it with another", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		await expect(
			updateMember(ctx, as(ana.id), ws, ana.id, { role: "member" }),
		).rejects.toMatchObject({
			code: "conflict",
			text: { es: "El espacio necesita al menos un administrador" },
		});
		const bob = await add("admin");
		await updateMember(ctx, as(ana.id), ws, ana.id, { role: "member" });
		expect((await adminsLeft(ctx, ws)).map((m) => m.userId)).toEqual([bob.id]);
	});

	it("does not let agents become admins", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const bot = await add("member", { kind: "agent", email: null });
		await expect(
			updateMember(ctx, as(ana.id), ws, bot.id, { role: "admin" }),
		).rejects.toMatchObject({
			code: "validation",
			details: { field: "role" },
		});
	});

	it("keeps one admin when two admins demote each other concurrently", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const bob = await add("admin");
		const results = await Promise.allSettled([
			updateMember(ctx, as(ana.id), ws, bob.id, { role: "member" }),
			updateMember(ctx, as(bob.id), ws, ana.id, { role: "member" }),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
		expect(await adminsLeft(ctx, ws)).toHaveLength(1);
	});

	it("keeps one admin when an instance admin demotes both concurrently", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const bob = await add("admin");
		const root = await seedUser(ctx, { isInstanceAdmin: true });
		const results = await Promise.allSettled([
			updateMember(ctx, as(root.id), ws, ana.id, { role: "guest" }),
			updateMember(ctx, as(root.id), ws, bob.id, { role: "guest" }),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		expect(results.find((r) => r.status === "rejected")).toMatchObject({
			reason: { code: "conflict" },
		});
		expect(await adminsLeft(ctx, ws)).toHaveLength(1);
	});
});

describe("removeMember", () => {
	it("removes the member, their team rows here, and keeps the account", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const bob = await add("member");
		const other = await createWorkspace(ctx, as(ana.id), { name: "Other" });
		await ctx.db.insert(teams).values([
			{ id: "t1", workspaceId: ws, name: "A", createdAt: 1 },
			{ id: "t2", workspaceId: other.id, name: "B", createdAt: 1 },
		]);
		await ctx.db.insert(teamMembers).values([
			{ teamId: "t1", userId: bob.id },
			{ teamId: "t2", userId: bob.id },
		]);
		await seedMembership(ctx, { workspaceId: other.id, userId: bob.id });

		await removeMember(ctx, as(ana.id), ws, bob.id);

		const me = await getMe(ctx, as(bob.id));
		expect(me.workspaces.map((w) => w.workspace.id)).toEqual([other.id]);
		await expect(listMembers(ctx, as(bob.id), ws)).rejects.toMatchObject({
			code: "not_found",
		});
		const left = await ctx.db.select().from(teamMembers);
		expect(left).toEqual([{ teamId: "t2", userId: bob.id }]);
		expect(
			await ctx.db.select().from(users).where(eq(users.id, bob.id)),
		).toHaveLength(1);
	});

	it("drops direct project grants so a re-added guest does not regain a restricted project", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const bob = await add("member");
		const { project: sec } = await seedProject(ctx, {
			workspaceId: ws,
			key: "SEC",
			visibility: "restricted",
		});
		await ctx.db
			.insert(projectMembers)
			.values({ projectId: sec.id, userId: bob.id, createdAt: 1 });
		await removeMember(ctx, as(ana.id), ws, bob.id);
		expect(await ctx.db.select().from(projectMembers)).toEqual([]);
		await seedMembership(ctx, {
			workspaceId: ws,
			userId: bob.id,
			role: "guest",
		});
		expect(
			(await listProjects(ctx, as(bob.id), ws)).map((p) => p.id),
		).not.toContain(sec.id);
		expect((await getProjectAccess(ctx, as(ana.id), sec.id)).memberIds).toEqual(
			[],
		);
	});

	it("keeps the account of someone with no other workspace", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const bob = await add("member");
		await removeMember(ctx, as(ana.id), ws, bob.id);
		expect(
			await ctx.db.select().from(users).where(eq(users.id, bob.id)),
		).toHaveLength(1);
		expect((await getMe(ctx, as(bob.id))).workspaces).toEqual([]);
	});

	it("forbids members and rejects unknown targets", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const bob = await add("member");
		const cy = await add("member");
		await expect(
			removeMember(ctx, as(bob.id), ws, cy.id),
		).rejects.toMatchObject({
			code: "forbidden",
		});
		const eve = await seedUser(ctx);
		await expect(
			removeMember(ctx, as(ana.id), ws, eve.id),
		).rejects.toMatchObject({
			code: "not_found",
		});
	});

	it("refuses to remove the last admin", async () => {
		const { ctx, ana, ws } = await setupWs();
		await expect(
			removeMember(ctx, as(ana.id), ws, ana.id),
		).rejects.toMatchObject({
			code: "conflict",
			text: { es: "El espacio necesita al menos un administrador" },
		});
		expect(await adminsLeft(ctx, ws)).toHaveLength(1);
	});

	it("keeps one admin when two admins remove each other concurrently", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const bob = await add("admin");
		const results = await Promise.allSettled([
			removeMember(ctx, as(ana.id), ws, bob.id),
			removeMember(ctx, as(bob.id), ws, ana.id),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
		expect(await adminsLeft(ctx, ws)).toHaveLength(1);
	});

	it("keeps one admin when an instance admin removes both concurrently", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const bob = await add("admin");
		const root = await seedUser(ctx, { isInstanceAdmin: true });
		const results = await Promise.allSettled([
			removeMember(ctx, as(root.id), ws, ana.id),
			removeMember(ctx, as(root.id), ws, bob.id),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		expect(results.find((r) => r.status === "rejected")).toMatchObject({
			reason: { code: "conflict" },
		});
		expect(await adminsLeft(ctx, ws)).toHaveLength(1);
	});

	it("keeps one admin when both admins leave concurrently", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const bob = await add("admin");
		const results = await Promise.allSettled([
			leaveWorkspace(ctx, as(ana.id), ws),
			leaveWorkspace(ctx, as(bob.id), ws),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		expect(await adminsLeft(ctx, ws)).toHaveLength(1);
	});
});

describe("leaveWorkspace", () => {
	it("lets a member leave, clearing their teams", async () => {
		const { ctx, ws, add } = await setupWs();
		const bob = await add("member");
		await ctx.db
			.insert(teams)
			.values({ id: "t1", workspaceId: ws, name: "A", createdAt: 1 });
		await ctx.db.insert(teamMembers).values({ teamId: "t1", userId: bob.id });
		await leaveWorkspace(ctx, as(bob.id), ws);
		expect((await getMe(ctx, as(bob.id))).workspaces).toEqual([]);
		expect(await ctx.db.select().from(teamMembers)).toEqual([]);
	});

	it("refuses the last admin, allows one of two, and hides from outsiders", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		await expect(leaveWorkspace(ctx, as(ana.id), ws)).rejects.toMatchObject({
			code: "conflict",
			text: { es: "El espacio necesita al menos un administrador" },
		});
		await add("admin");
		await leaveWorkspace(ctx, as(ana.id), ws);
		await expect(leaveWorkspace(ctx, as(ana.id), ws)).rejects.toMatchObject({
			code: "not_found",
		});
	});
});

describe("setUserDisabled", () => {
	it("disables a user, closing their sessions, and enables again", async () => {
		const { ctx, ana } = await setupWs();
		const bob = await seedUser(ctx);
		const token = await createSession(ctx, ctx.db, bob.id);
		expect(await resolveSession(ctx, token)).not.toBeNull();
		await setUserDisabled(ctx, as(ana.id), bob.id, true);
		expect(await resolveSession(ctx, token)).toBeNull();
		expect(
			await ctx.db.select().from(sessions).where(eq(sessions.userId, bob.id)),
		).toEqual([]);
		const [row] = await ctx.db.select().from(users).where(eq(users.id, bob.id));
		expect(row?.disabledAt).toBe(ctx.now());
		await setUserDisabled(ctx, as(ana.id), bob.id, false);
		const [again] = await ctx.db
			.select()
			.from(users)
			.where(eq(users.id, bob.id));
		expect(again?.disabledAt).toBeNull();
	});

	it("revokes every token, OAuth grant, pending code and reset link for good: enabling again revives none", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const bob = await add("member");
		const pat = await makeApiToken(ctx, { userId: bob.id, workspaceId: ws });
		const client = await makeOauthClient(ctx);
		const grant = await makeApiToken(ctx, {
			userId: bob.id,
			workspaceId: ws,
			kind: "oauth",
			clientId: client.id,
			expiresAt: ctx.now() + 60 * 60_000,
		});
		const refresh = await makeOauthRefresh(ctx, { tokenId: grant.id });
		const code = await makeOauthCode(ctx, {
			clientId: client.id,
			userId: bob.id,
			workspaceId: ws,
		});
		await createPasswordResetLink(ctx, as(ana.id), bob.id);

		await setUserDisabled(ctx, as(ana.id), bob.id, true);
		await setUserDisabled(ctx, as(ana.id), bob.id, false);

		for (const id of [pat.id, grant.id])
			expect(await tokenStillValid(ctx, id)).toBe(false);
		const [spent] = await ctx.db
			.select()
			.from(oauthRefresh)
			.where(eq(oauthRefresh.hash, refresh.hash));
		expect(spent?.usedAt).not.toBeNull();
		const [usedCode] = await ctx.db
			.select()
			.from(oauthCodes)
			.where(eq(oauthCodes.hash, code.hash));
		expect(usedCode?.usedAt).not.toBeNull();
		expect(
			await ctx.db
				.select()
				.from(passwordResets)
				.where(eq(passwordResets.userId, bob.id)),
		).toEqual([]);
	});

	it("revokes the pending invitations the person created, for good: enabling again revives none", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const bob = await add("admin");
		const now = ctx.now();
		const day = 24 * 60 * 60 * 1000;
		const mk = (
			token: string,
			extra: Partial<Omit<typeof invitations.$inferInsert, "teamIds">>,
		) =>
			seedInvitation(ctx, {
				workspaceId: ws,
				createdBy: bob.id,
				token,
				expiresAt: now + day,
				...extra,
			});
		const byLink = await mk("link", {});
		const byEmail = await mk("mail", { email: "x@y.co" });
		const accepted = await mk("accepted", {
			email: "z@y.co",
			acceptedAt: now - 1,
		});
		const expired = await mk("expired", { expiresAt: now - 1 });
		const revoked = await mk("revoked", { revokedAt: now - 5 });
		const others = await mk("others", { createdBy: ana.id });
		const revokedAt = async (id: string) =>
			(await ctx.db.select().from(invitations).where(eq(invitations.id, id)))[0]
				?.revokedAt;

		await setUserDisabled(ctx, as(ana.id), bob.id, true);
		await setUserDisabled(ctx, as(ana.id), bob.id, false);

		expect(await revokedAt(byLink.id)).toBe(now);
		expect(await revokedAt(byEmail.id)).toBe(now);
		expect(await revokedAt(accepted.id)).toBeNull();
		expect(await revokedAt(expired.id)).toBeNull();
		expect(await revokedAt(revoked.id)).toBe(now - 5);
		expect(await revokedAt(others.id)).toBeNull();
	});

	it("enabling an account disabled earlier revokes the invitations it created then", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		// Disabled before invitations were revoked on disable: they only slept.
		const bob = await add("admin", { disabledAt: 1 });
		const inv = await seedInvitation(ctx, {
			workspaceId: ws,
			createdBy: bob.id,
			expiresAt: ctx.now() + 60_000,
		});
		await setUserDisabled(ctx, as(ana.id), bob.id, false);
		const [row] = await ctx.db
			.select()
			.from(invitations)
			.where(eq(invitations.id, inv.id));
		expect(row?.revokedAt).toBe(ctx.now());
	});

	it("revokes the tokens the person created for agents, for good, and leaves the agents and others' tokens alone", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const bob = await add("admin");
		const agent = await add("member", { kind: "agent", email: null });
		const byBob = await makeApiToken(ctx, {
			userId: agent.id,
			workspaceId: ws,
			createdBy: bob.id,
		});
		const byAna = await makeApiToken(ctx, {
			userId: agent.id,
			workspaceId: ws,
			createdBy: ana.id,
		});
		// Created before the creator was recorded: not revoked by this.
		const unrecorded = await makeApiToken(ctx, {
			userId: agent.id,
			workspaceId: ws,
		});

		await setUserDisabled(ctx, as(ana.id), bob.id, true);
		await setUserDisabled(ctx, as(ana.id), bob.id, false);

		expect(await tokenStillValid(ctx, byBob.id)).toBe(false);
		expect(await tokenStillValid(ctx, byAna.id)).toBe(true);
		expect(await tokenStillValid(ctx, unrecorded.id)).toBe(true);
		const [stillAgent] = await ctx.db
			.select()
			.from(users)
			.where(eq(users.id, agent.id));
		expect(stillAgent?.disabledAt).toBeNull();
	});

	it("enabling an account disabled earlier revokes the agent tokens it created", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const bob = await add("admin", { disabledAt: 1 });
		const agent = await add("member", { kind: "agent", email: null });
		const byBob = await makeApiToken(ctx, {
			userId: agent.id,
			workspaceId: ws,
			createdBy: bob.id,
		});
		await setUserDisabled(ctx, as(ana.id), bob.id, false);
		expect(await tokenStillValid(ctx, byBob.id)).toBe(false);
	});

	it("enabling an account disabled earlier never revives the tokens it held then", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		// Disabled before credentials were revoked on disable: its token only slept.
		const bob = await add("member", { disabledAt: 1 });
		const pat = await makeApiToken(ctx, { userId: bob.id, workspaceId: ws });
		await setUserDisabled(ctx, as(ana.id), bob.id, false);
		expect(await tokenStillValid(ctx, pat.id)).toBe(false);
	});

	it("is for instance admins only and rejects unknown users", async () => {
		const { ctx, ana, add } = await setupWs();
		const bob = await add("admin");
		const cy = await seedUser(ctx);
		await expect(
			setUserDisabled(ctx, as(bob.id), cy.id, true),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			setUserDisabled(ctx, as(ana.id), "nope", true),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("refuses to disable yourself or the last enabled instance admin", async () => {
		const { ctx, ana } = await setupWs();
		await expect(
			setUserDisabled(ctx, as(ana.id), ana.id, true),
		).rejects.toMatchObject({
			code: "conflict",
			text: { es: "No puedes desactivar tu propia cuenta" },
		});
		await expect(
			setUserDisabled(ctx, { kind: "system" }, ana.id, true),
		).rejects.toMatchObject({
			code: "conflict",
			text: { es: "La instalación necesita al menos un administrador" },
		});
	});

	it("keeps one instance admin when two disable each other concurrently", async () => {
		const { ctx, ana } = await setupWs();
		const root = await seedUser(ctx, { isInstanceAdmin: true });
		const results = await Promise.allSettled([
			setUserDisabled(ctx, as(ana.id), root.id, true),
			setUserDisabled(ctx, as(root.id), ana.id, true),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		const admins = (await ctx.db.select().from(users)).filter(
			(u) => u.isInstanceAdmin && u.disabledAt === null,
		);
		expect(admins).toHaveLength(1);
	});
});

describe("last-admin rule counts only enabled person admins", () => {
	const conflict = {
		code: "conflict",
		text: { es: "El espacio necesita al menos un administrador" },
	};

	it("does not count a disabled admin", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		await add("admin", { disabledAt: 1 });
		await expect(
			updateMember(ctx, as(ana.id), ws, ana.id, { role: "member" }),
		).rejects.toMatchObject(conflict);
		await expect(
			removeMember(ctx, as(ana.id), ws, ana.id),
		).rejects.toMatchObject(conflict);
		await expect(leaveWorkspace(ctx, as(ana.id), ws)).rejects.toMatchObject(
			conflict,
		);
	});

	it("allows removing or demoting a disabled admin", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const off = await add("admin", { disabledAt: 1 });
		const off2 = await add("admin", { disabledAt: 1 });
		await updateMember(ctx, as(ana.id), ws, off.id, { role: "member" });
		await removeMember(ctx, as(ana.id), ws, off2.id);
		expect((await adminsLeft(ctx, ws)).map((m) => m.userId)).toEqual([ana.id]);
	});

	it("does not count an agent admin", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		await add("admin", { kind: "agent", email: null });
		await expect(leaveWorkspace(ctx, as(ana.id), ws)).rejects.toMatchObject(
			conflict,
		);
		await expect(
			removeMember(ctx, as(ana.id), ws, ana.id),
		).rejects.toMatchObject(conflict);
	});
});
