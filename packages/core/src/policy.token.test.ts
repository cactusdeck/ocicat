import { describe, expect, it } from "vitest";
import type { Action, Actor, Resource } from "./ctx";
import { assertCan, can, createAccessMemo } from "./policy";
import { readableProjectIds } from "./services/projects";
import {
	seedMembership,
	seedProject,
	seedUser,
	seedWorkspace,
} from "./testing/fixtures";
import { createTestCtx } from "./testing/harness";
import { countQueries } from "./testing/queryCount";

type TokenInfo = NonNullable<Extract<Actor, { kind: "user" }>["token"]>;

const ALL_ACTIONS: Action[] = [
	"instance.manage",
	"workspace.create",
	"workspace.read",
	"workspace.manage",
	"member.read",
	"member.invite",
	"member.manage",
	"team.read",
	"team.manage",
	"project.create",
	"project.read",
	"project.comment",
	"project.write",
	"project.manage",
	"project.share",
	"label.manage",
	"milestone.read",
	"milestone.manage",
];
const PROJECT_ACTIONS: Action[] = [
	"project.read",
	"project.comment",
	"project.write",
	"project.manage",
];
const READS: Action[] = [
	"workspace.read",
	"member.read",
	"team.read",
	"milestone.read",
];

async function setup() {
	const ctx = await createTestCtx();
	const ws = await seedWorkspace(ctx);
	const other = await seedWorkspace(ctx);
	const admin = await seedUser(ctx);
	await seedMembership(ctx, {
		workspaceId: ws.id,
		userId: admin.id,
		role: "admin",
	});
	await seedMembership(ctx, {
		workspaceId: other.id,
		userId: admin.id,
		role: "admin",
	});
	const inside = (await seedProject(ctx, { workspaceId: ws.id, key: "PUL" }))
		.project;
	const outside = (await seedProject(ctx, { workspaceId: ws.id, key: "WEB" }))
		.project;
	const foreign = (
		await seedProject(ctx, { workspaceId: other.id, key: "ZZZ" })
	).project;
	const token = (over: Partial<TokenInfo> = {}): Actor => ({
		kind: "user",
		userId: admin.id,
		via: "api",
		token: {
			id: "tok-1",
			workspaceId: ws.id,
			scope: "write",
			projectIds: null,
			clientName: null,
			...over,
		},
	});
	const session: Actor = { kind: "user", userId: admin.id, via: "web" };
	const wsRes: Resource = { type: "workspace", workspaceId: ws.id };
	const proj = (p: { id: string; workspaceId: string }): Resource => ({
		type: "project",
		workspaceId: p.workspaceId,
		projectId: p.id,
	});
	const code = (p: Promise<unknown>) =>
		p.then(
			() => null,
			(e: { code?: string }) => e.code ?? "other",
		);
	return {
		ctx,
		ws,
		other,
		admin,
		inside,
		outside,
		foreign,
		token,
		session,
		wsRes,
		proj,
		code,
	};
}

describe("Actor origin and token (additive)", () => {
	it("a cookie session actor is untouched: no token, same answers as before", async () => {
		const { ctx, session, wsRes, proj, inside } = await setup();
		for (const a of [
			"workspace.manage",
			"member.invite",
			"label.manage",
		] as const)
			expect(await can(ctx, session, a, wsRes)).toBe(true);
		for (const a of PROJECT_ACTIONS)
			expect(await can(ctx, session, a, proj(inside))).toBe(true);
		expect(session).not.toHaveProperty("token");
	});

	it("carries agentSessionId and via mcp without changing the person's rights", async () => {
		const { ctx, admin, token, inside, proj } = await setup();
		const actor: Actor = {
			...(token() as Extract<Actor, { kind: "user" }>),
			via: "mcp",
			agentSessionId: "sess-1",
		};
		expect(actor.agentSessionId).toBe("sess-1");
		expect(actor.userId).toBe(admin.id);
		expect(await can(ctx, actor, "project.write", proj(inside))).toBe(true);
	});
});

describe("token scope matrix (person is a workspace admin; the token narrows)", () => {
	it("scope read, every project: only reads", async () => {
		const { ctx, token, wsRes, proj, inside } = await setup();
		const a = token({ scope: "read" });
		const allowed: string[] = [];
		for (const act of ALL_ACTIONS) {
			const res =
				act.startsWith("project.") && act !== "project.create"
					? proj(inside)
					: wsRes;
			if (await can(ctx, a, act, res)) allowed.push(act);
		}
		expect(allowed.sort()).toEqual([...READS, "project.read"].sort());
	});

	it("scope write, every project: member-level work, never administration", async () => {
		const { ctx, token, wsRes, proj, inside } = await setup();
		const a = token({ scope: "write" });
		const allowed: string[] = [];
		for (const act of ALL_ACTIONS) {
			const res =
				act.startsWith("project.") && act !== "project.create"
					? proj(inside)
					: wsRes;
			if (await can(ctx, a, act, res)) allowed.push(act);
		}
		expect(allowed.sort()).toEqual(
			[
				...READS,
				"project.read",
				"project.comment",
				"project.write",
				"project.create",
				"label.manage",
				"milestone.manage",
			].sort(),
		);
		// Administration is closed to tokens even though the person may do it.
		for (const act of [
			"project.manage",
			"project.share",
			"workspace.manage",
			"member.invite",
			"member.manage",
			"team.manage",
		] as const)
			expect(
				await can(
					ctx,
					a,
					act,
					act.startsWith("project.") ? proj(inside) : wsRes,
				),
			).toBe(false);
	});

	it("a token tied to some projects reads milestones but never manages them", async () => {
		const { ctx, token, wsRes, inside } = await setup();
		const a = token({ scope: "write", projectIds: [inside.id] });
		expect(await can(ctx, a, "milestone.read", wsRes)).toBe(true);
		expect(await can(ctx, a, "milestone.manage", wsRes)).toBe(false);
		expect(
			await can(ctx, token({ scope: "read" }), "milestone.manage", wsRes),
		).toBe(false);
	});

	it("instance actions are forbidden with a token, even for an instance admin", async () => {
		const { ctx, token, admin, code } = await setup();
		const { users } = await import("./db/schema");
		const { eq } = await import("drizzle-orm");
		await ctx.db
			.update(users)
			.set({ isInstanceAdmin: true })
			.where(eq(users.id, admin.id));
		const a = token({ scope: "write" });
		expect(await can(ctx, a, "instance.manage", { type: "instance" })).toBe(
			false,
		);
		expect(await can(ctx, a, "workspace.create", { type: "instance" })).toBe(
			false,
		);
		expect(
			await can(ctx, { ...a, token: undefined } as Actor, "instance.manage", {
				type: "instance",
			}),
		).toBe(true);
		expect(
			await code(assertCan(ctx, a, "instance.manage", { type: "instance" })),
		).toBe("forbidden");
	});

	for (const scope of ["read", "write"] as const) {
		it(`scope ${scope} with a project list: outside projects do not exist for the token`, async () => {
			const { ctx, token, inside, outside, proj, code } = await setup();
			const a = token({ scope, projectIds: [inside.id] });
			for (const act of PROJECT_ACTIONS) {
				expect(await can(ctx, a, act, proj(outside))).toBe(false);
			}
			expect(await can(ctx, a, "project.read", proj(inside))).toBe(true);
			expect(await can(ctx, a, "project.write", proj(inside))).toBe(
				scope === "write",
			);
			// Whatever the action, an outside project is not_found, never forbidden.
			for (const act of PROJECT_ACTIONS)
				expect(await code(assertCan(ctx, a, act, proj(outside)))).toBe(
					"not_found",
				);
			// A read token on an inside project: forbidden for writes and comments.
			if (scope === "read") {
				expect(
					await code(assertCan(ctx, a, "project.comment", proj(inside))),
				).toBe("forbidden");
				expect(
					await code(assertCan(ctx, a, "project.write", proj(inside))),
				).toBe("forbidden");
			}
		});
	}

	it("a project list means the token cannot create projects (it could not see them)", async () => {
		const { ctx, token, wsRes, inside } = await setup();
		expect(
			await can(
				ctx,
				token({ projectIds: [inside.id] }),
				"project.create",
				wsRes,
			),
		).toBe(false);
		expect(
			await can(ctx, token({ projectIds: null }), "project.create", wsRes),
		).toBe(true);
	});

	it("a token never gives more than the person: restricted project without a grant stays closed", async () => {
		const { ctx, ws, token, proj, code } = await setup();
		const member = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: member.id,
			role: "member",
		});
		const closed = (
			await seedProject(ctx, {
				workspaceId: ws.id,
				key: "SEC",
				visibility: "restricted",
			})
		).project;
		const actor = {
			...(token({ projectIds: [closed.id] }) as Extract<
				Actor,
				{ kind: "user" }
			>),
			userId: member.id,
		};
		expect(await can(ctx, actor, "project.read", proj(closed))).toBe(false);
		expect(
			await code(assertCan(ctx, actor, "project.read", proj(closed))),
		).toBe("not_found");
	});

	it("another workspace is closed: not_found at the door for workspace and project resources", async () => {
		const { ctx, token, other, foreign, proj, code } = await setup();
		const a = token({ scope: "write" });
		for (const act of ALL_ACTIONS.filter((x) => !x.startsWith("project.")))
			expect(
				await can(ctx, a, act, { type: "workspace", workspaceId: other.id }),
			).toBe(false);
		for (const act of PROJECT_ACTIONS)
			expect(await can(ctx, a, act, proj(foreign))).toBe(false);
		expect(
			await code(
				assertCan(ctx, a, "workspace.read", {
					type: "workspace",
					workspaceId: other.id,
				}),
			),
		).toBe("not_found");
		expect(await code(assertCan(ctx, a, "project.read", proj(foreign)))).toBe(
			"not_found",
		);
	});

	it("the scope check runs before ctx.policies (an extension cannot widen a token)", async () => {
		const { ctx, token, wsRes } = await setup();
		let called = 0;
		ctx.policies.push(async () => {
			called++;
			return true;
		});
		expect(
			await can(ctx, token({ scope: "read" }), "workspace.manage", wsRes),
		).toBe(false);
		expect(called).toBe(0);
		expect(
			await can(ctx, token({ scope: "read" }), "workspace.read", wsRes),
		).toBe(true);
		expect(called).toBe(1);
	});

	it("a disabled person's token is denied everything", async () => {
		const { ctx, token, admin, wsRes } = await setup();
		const { users } = await import("./db/schema");
		const { eq } = await import("drizzle-orm");
		await ctx.db
			.update(users)
			.set({ disabledAt: 1 })
			.where(eq(users.id, admin.id));
		expect(await can(ctx, token(), "workspace.read", wsRes)).toBe(false);
	});
});

describe("access memo and token", () => {
	it("a memo is keyed on the token: another token (or none) never reuses it", async () => {
		const { ctx, ws, token, inside, proj } = await setup();
		const limited = token({ id: "tok-A", projectIds: [inside.id] });
		const memo = createAccessMemo(ctx, limited, ws.id);
		expect(memo.tokenId).toBe("tok-A");
		// Warm the memo with its own actor.
		await can(ctx, limited, "project.read", proj(inside), ctx.db, memo);
		const reuse = await countQueries(ctx, () =>
			can(ctx, limited, "project.read", proj(inside), ctx.db, memo),
		);
		expect(reuse.queries).toBe(0);
		const otherToken = token({ id: "tok-B", scope: "read" });
		const different = await countQueries(ctx, () =>
			can(ctx, otherToken, "project.read", proj(inside), ctx.db, memo),
		);
		expect(different.queries).toBeGreaterThan(0);
		const session: Actor = {
			kind: "user",
			userId: limited.kind === "user" ? limited.userId : "",
			via: "web",
		};
		const noToken = await countQueries(ctx, () =>
			can(ctx, session, "project.read", proj(inside), ctx.db, memo),
		);
		expect(noToken.queries).toBeGreaterThan(0);
	});

	it("readableProjectIds with a limited token is its list intersected with what the person reads", async () => {
		const { ctx, ws, token, inside, outside } = await setup();
		const member = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: member.id,
			role: "member",
		});
		const closed = (
			await seedProject(ctx, {
				workspaceId: ws.id,
				key: "SEC",
				visibility: "restricted",
			})
		).project;
		const base = token() as Extract<Actor, { kind: "user" }>;
		const limited: Actor = {
			...base,
			userId: member.id,
			token: {
				...(base.token as TokenInfo),
				projectIds: [inside.id, closed.id],
			},
		};
		expect(await readableProjectIds(ctx, limited, ws.id)).toEqual([inside.id]);
		const free: Actor = {
			...base,
			userId: member.id,
			token: { ...(base.token as TokenInfo), projectIds: null },
		};
		expect((await readableProjectIds(ctx, free, ws.id)).sort()).toEqual(
			[inside.id, outside.id].sort(),
		);
	});
});
