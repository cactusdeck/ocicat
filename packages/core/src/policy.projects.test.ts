import { describe, expect, it } from "vitest";
import type { Action, Actor, Policy } from "./ctx";
import { projectMembers, projectTeams } from "./db/schema";
import { assertCan, can } from "./policy";
import { removeTeamMember } from "./services/teams";
import {
	seedMembership,
	seedProject,
	seedTeam,
	seedUser,
	seedWorkspace,
} from "./testing/fixtures";
import { createTestCtx } from "./testing/harness";

const as = (userId: string): Actor => ({ kind: "user", userId, via: "web" });
const PROJECT_ACTIONS: Action[] = [
	"project.read",
	"project.comment",
	"project.write",
	"project.manage",
];

async function setup() {
	const ctx = await createTestCtx();
	const ws = (await seedWorkspace(ctx)).id;
	const other = (await seedWorkspace(ctx)).id;
	const user = async (
		role: string | null,
		overrides: Parameters<typeof seedUser>[1] = {},
	) => {
		const u = await seedUser(ctx, overrides);
		if (role)
			await seedMembership(ctx, { workspaceId: ws, userId: u.id, role });
		return u;
	};
	const open = (await seedProject(ctx, { workspaceId: ws })).project;
	const closed = (
		await seedProject(ctx, { workspaceId: ws, visibility: "restricted" })
	).project;
	const res = (p: { id: string; workspaceId: string }) => ({
		type: "project" as const,
		workspaceId: p.workspaceId,
		projectId: p.id,
	});
	const code = (p: Promise<unknown>) =>
		p.then(
			() => null,
			(e: { code?: string }) => e.code ?? "other",
		);
	return { ctx, ws, other, user, open, closed, res, code };
}

describe("project permissions in communityPolicy", () => {
	it("workspace admin: everything, even on a restricted project without a grant", async () => {
		const { ctx, user, closed, res } = await setup();
		const admin = await user("admin");
		for (const a of PROJECT_ACTIONS)
			expect(await can(ctx, as(admin.id), a, res(closed))).toBe(true);
	});

	it("member: everything on a workspace project", async () => {
		const { ctx, user, open, res } = await setup();
		const m = await user("member");
		for (const a of PROJECT_ACTIONS)
			expect(await can(ctx, as(m.id), a, res(open))).toBe(true);
	});

	it("member on a restricted project without a grant: nothing, not_found", async () => {
		const { ctx, user, closed, res, code } = await setup();
		const m = await user("member");
		for (const a of PROJECT_ACTIONS) {
			expect(await can(ctx, as(m.id), a, res(closed))).toBe(false);
			expect(await code(assertCan(ctx, as(m.id), a, res(closed)))).toBe(
				"not_found",
			);
		}
	});

	it("member through a team or a direct grant: everything", async () => {
		const { ctx, ws, user, closed, res } = await setup();
		const viaTeam = await user("member");
		const direct = await user("member");
		const team = await seedTeam(ctx, {
			workspaceId: ws,
			memberIds: [viaTeam.id],
		});
		await ctx.db
			.insert(projectTeams)
			.values({ projectId: closed.id, teamId: team.id });
		await ctx.db
			.insert(projectMembers)
			.values({ projectId: closed.id, userId: direct.id, createdAt: 0 });
		for (const u of [viaTeam, direct])
			for (const a of PROJECT_ACTIONS)
				expect(await can(ctx, as(u.id), a, res(closed))).toBe(true);
	});

	it("a team without the member gives nothing; leaving the team revokes on the next call", async () => {
		const { ctx, ws, user, closed, res, code } = await setup();
		const m = await user("member");
		const stranger = await user("member");
		const team = await seedTeam(ctx, { workspaceId: ws, memberIds: [m.id] });
		const admin = await user("admin");
		await ctx.db
			.insert(projectTeams)
			.values({ projectId: closed.id, teamId: team.id });
		expect(await can(ctx, as(stranger.id), "project.read", res(closed))).toBe(
			false,
		);
		await assertCan(ctx, as(m.id), "project.write", res(closed));
		await removeTeamMember(ctx, as(admin.id), team.id, m.id);
		expect(
			await code(assertCan(ctx, as(m.id), "project.read", res(closed))),
		).toBe("not_found");
	});

	it("guest on a workspace project without a grant: not_found", async () => {
		const { ctx, user, open, res, code } = await setup();
		const g = await user("guest");
		for (const a of PROJECT_ACTIONS)
			expect(await code(assertCan(ctx, as(g.id), a, res(open)))).toBe(
				"not_found",
			);
	});

	it("guest with a grant: read and comment yes, write and manage forbidden", async () => {
		const { ctx, user, open, closed, res, code } = await setup();
		const g = await user("guest");
		for (const p of [open, closed]) {
			await ctx.db
				.insert(projectMembers)
				.values({ projectId: p.id, userId: g.id, createdAt: 0 });
			await assertCan(ctx, as(g.id), "project.read", res(p));
			await assertCan(ctx, as(g.id), "project.comment", res(p));
			expect(
				await code(assertCan(ctx, as(g.id), "project.write", res(p))),
			).toBe("forbidden");
			expect(
				await code(assertCan(ctx, as(g.id), "project.manage", res(p))),
			).toBe("forbidden");
			expect(
				await can(ctx, as(g.id), "project.create", {
					type: "workspace",
					workspaceId: p.workspaceId,
				}),
			).toBe(false);
		}
	});

	it("instance admin without membership: everything; system too", async () => {
		const { ctx, user, closed, res } = await setup();
		const ia = await user(null, { isInstanceAdmin: true });
		for (const a of PROJECT_ACTIONS) {
			expect(await can(ctx, as(ia.id), a, res(closed))).toBe(true);
			await assertCan(ctx, as(ia.id), a, res(closed));
			expect(await can(ctx, { kind: "system" }, a, res(closed))).toBe(true);
		}
	});

	it("outsider: not_found; disabled: unauthenticated; no actor: unauthenticated", async () => {
		const { ctx, user, open, res, code } = await setup();
		const out = await user(null);
		const disabled = await user("admin", { disabledAt: 1 });
		expect(
			await code(assertCan(ctx, as(out.id), "project.read", res(open))),
		).toBe("not_found");
		expect(
			await code(assertCan(ctx, as(disabled.id), "project.read", res(open))),
		).toBe("unauthenticated");
		expect(await code(assertCan(ctx, null, "project.read", res(open)))).toBe(
			"unauthenticated",
		);
		expect(await can(ctx, as(disabled.id), "project.read", res(open))).toBe(
			false,
		);
	});

	it("a project that is not in that workspace is not_found, even for an admin of the other one", async () => {
		const { ctx, other, user, open, code } = await setup();
		const admin = await user("admin");
		const m = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: other,
			userId: m.id,
			role: "admin",
		});
		const wrong = {
			type: "project" as const,
			workspaceId: other,
			projectId: open.id,
		};
		expect(await code(assertCan(ctx, as(m.id), "project.read", wrong))).toBe(
			"not_found",
		);
		expect(await can(ctx, as(m.id), "project.read", wrong)).toBe(false);
		const ghost = {
			type: "project" as const,
			workspaceId: open.workspaceId,
			projectId: "nope",
		};
		expect(
			await code(assertCan(ctx, as(admin.id), "project.read", ghost)),
		).toBe("not_found");
	});

	it("members can create projects and manage labels; guests cannot", async () => {
		const { ctx, ws, user } = await setup();
		const m = await user("member");
		const g = await user("guest");
		const wsRes = { type: "workspace" as const, workspaceId: ws };
		for (const a of ["project.create", "label.manage"] as const) {
			expect(await can(ctx, as(m.id), a, wsRes)).toBe(true);
			expect(await can(ctx, as(g.id), a, wsRes)).toBe(false);
		}
	});

	it("an extra policy answering true for a guest's project.write wins", async () => {
		const { ctx, user, open, res } = await setup();
		const g = await user("guest");
		await ctx.db
			.insert(projectMembers)
			.values({ projectId: open.id, userId: g.id, createdAt: 0 });
		const allow: Policy = async ({ action }, next) =>
			action === "project.write" ? true : next();
		const withPolicy = { ...ctx, policies: [allow] };
		expect(await can(ctx, as(g.id), "project.write", res(open))).toBe(false);
		expect(await can(withPolicy, as(g.id), "project.write", res(open))).toBe(
			true,
		);
		await assertCan(withPolicy, as(g.id), "project.write", res(open));
	});
});

describe("project.share: its own rule, not one of the project actions", () => {
	it("workspace admins and installation admins share; members, guests and outsiders do not", async () => {
		const { ctx, user, open, closed, res, code } = await setup();
		const admin = await user("admin");
		const ia = await user(null, { isInstanceAdmin: true });
		const m = await user("member");
		const g = await user("guest");
		const out = await user(null);
		await ctx.db
			.insert(projectMembers)
			.values({ projectId: open.id, userId: g.id, createdAt: 0 });
		for (const p of [open, closed]) {
			expect(await can(ctx, as(admin.id), "project.share", res(p))).toBe(true);
			await assertCan(ctx, as(admin.id), "project.share", res(p));
			expect(await can(ctx, as(ia.id), "project.share", res(p))).toBe(true);
			await assertCan(ctx, as(ia.id), "project.share", res(p));
			expect(await can(ctx, as(m.id), "project.share", res(p))).toBe(false);
			expect(await can(ctx, as(g.id), "project.share", res(p))).toBe(false);
			expect(await can(ctx, as(out.id), "project.share", res(p))).toBe(false);
		}
		// Whoever reads the project learns it exists but may not share it: 403.
		expect(
			await code(assertCan(ctx, as(m.id), "project.share", res(open))),
		).toBe("forbidden");
		expect(
			await code(assertCan(ctx, as(g.id), "project.share", res(open))),
		).toBe("forbidden");
		// Whoever does not read it learns nothing: 404.
		expect(
			await code(assertCan(ctx, as(m.id), "project.share", res(closed))),
		).toBe("not_found");
		expect(
			await code(assertCan(ctx, as(out.id), "project.share", res(open))),
		).toBe("not_found");
	});

	it("a member with every project action still cannot share", async () => {
		const { ctx, user, open, res } = await setup();
		const m = await user("member");
		for (const a of PROJECT_ACTIONS)
			expect(await can(ctx, as(m.id), a, res(open))).toBe(true);
		expect(await can(ctx, as(m.id), "project.share", res(open))).toBe(false);
	});

	it("a project of another workspace is not shared by an admin of this one", async () => {
		const { ctx, other, open } = await setup();
		const m = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: other,
			userId: m.id,
			role: "admin",
		});
		expect(
			await can(ctx, as(m.id), "project.share", {
				type: "project",
				workspaceId: other,
				projectId: open.id,
			}),
		).toBe(false);
	});

	it("a token never shares, not even one of a workspace admin with scope write", async () => {
		const { ctx, ws, user, open, res } = await setup();
		const admin = await user("admin");
		const token: Actor = {
			kind: "user",
			userId: admin.id,
			via: "api",
			token: {
				id: "tok-1",
				workspaceId: ws,
				scope: "write",
				projectIds: null,
				clientName: null,
			},
		};
		expect(await can(ctx, token, "project.share", res(open))).toBe(false);
	});

	it("a policy in ctx.policies may grant it to a member", async () => {
		const { ctx, user, open, res } = await setup();
		const m = await user("member");
		const allow: Policy = async ({ action }, next) =>
			action === "project.share" ? true : next();
		const withPolicy = { ...ctx, policies: [allow] };
		expect(await can(ctx, as(m.id), "project.share", res(open))).toBe(false);
		expect(await can(withPolicy, as(m.id), "project.share", res(open))).toBe(
			true,
		);
		await assertCan(withPolicy, as(m.id), "project.share", res(open));
	});
});
