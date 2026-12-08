import { PulsoError } from "@cactusdeck/pulso-shared";
import { beforeEach, describe, expect, it } from "vitest";
import type { Action, Actor, Policy, Resource } from "./ctx";
import { assertCan, can } from "./policy";
import { seedMembership, seedUser, seedWorkspace } from "./testing/fixtures";
import { createTestCtx, type TestCtx } from "./testing/harness";

type Who =
	| "system"
	| "instanceAdmin"
	| "admin"
	| "member"
	| "guest"
	| "nonMember"
	| "disabled";

const ACTIONS: Action[] = [
	"instance.manage",
	"workspace.create",
	"workspace.read",
	"workspace.manage",
	"member.read",
	"member.invite",
	"member.manage",
	"team.read",
	"team.manage",
	"milestone.read",
	"milestone.manage",
	// Aimed at a project in practice (policy.projects.test.ts); on the workspace, its admins.
	"project.share",
];

// Explicit expectations, one row per role, listed in ACTIONS order.
const EXPECTED: Record<Who, boolean[]> = {
	//                  inst.m ws.cr  ws.rd  ws.mg  mem.rd mem.in mem.mg team.rd team.mg ms.rd  ms.mg  share
	system: [
		true,
		true,
		true,
		true,
		true,
		true,
		true,
		true,
		true,
		true,
		true,
		true,
	],
	instanceAdmin: [
		true,
		true,
		true,
		true,
		true,
		true,
		true,
		true,
		true,
		true,
		true,
		true,
	],
	admin: [
		false,
		false,
		true,
		true,
		true,
		true,
		true,
		true,
		true,
		true,
		true,
		true,
	],
	member: [
		false,
		false,
		true,
		false,
		true,
		false,
		false,
		true,
		false,
		true,
		true,
		false,
	],
	guest: [
		false,
		false,
		true,
		false,
		false,
		false,
		false,
		false,
		false,
		false,
		false,
		false,
	],
	nonMember: [
		false,
		false,
		false,
		false,
		false,
		false,
		false,
		false,
		false,
		false,
		false,
		false,
	],
	disabled: [
		false,
		false,
		false,
		false,
		false,
		false,
		false,
		false,
		false,
		false,
		false,
		false,
	],
};

const userActor = (userId: string): Actor => ({
	kind: "user",
	userId,
	via: "web",
});

describe("permissions", () => {
	let ctx: TestCtx;
	let workspaceId: string;
	let otherWorkspaceId: string;
	const actors = {} as Record<Who, Actor>;

	const resourceFor = (action: Action): Resource =>
		action === "instance.manage" || action === "workspace.create"
			? { type: "instance" }
			: { type: "workspace", workspaceId };

	beforeEach(async () => {
		ctx = await createTestCtx();
		workspaceId = (await seedWorkspace(ctx)).id;
		otherWorkspaceId = (await seedWorkspace(ctx)).id;

		const instanceAdmin = await seedUser(ctx, { isInstanceAdmin: true });
		const admin = await seedUser(ctx);
		const member = await seedUser(ctx);
		const guest = await seedUser(ctx);
		const nonMember = await seedUser(ctx);
		const disabled = await seedUser(ctx, { disabledAt: ctx.now() });
		await seedMembership(ctx, { workspaceId, userId: admin.id, role: "admin" });
		await seedMembership(ctx, { workspaceId, userId: member.id });
		await seedMembership(ctx, { workspaceId, userId: guest.id, role: "guest" });
		// A disabled admin still can do nothing.
		await seedMembership(ctx, {
			workspaceId,
			userId: disabled.id,
			role: "admin",
		});
		// Member elsewhere, not of `workspaceId`.
		await seedMembership(ctx, {
			workspaceId: otherWorkspaceId,
			userId: nonMember.id,
		});

		actors.system = { kind: "system" };
		actors.instanceAdmin = userActor(instanceAdmin.id);
		actors.admin = userActor(admin.id);
		actors.member = userActor(member.id);
		actors.guest = userActor(guest.id);
		actors.nonMember = userActor(nonMember.id);
		actors.disabled = userActor(disabled.id);
	});

	describe.each(Object.keys(EXPECTED) as Who[])("can() as %s", (who) => {
		it.each(ACTIONS.map((a, i) => [a, EXPECTED[who][i]] as const))(
			"%s -> %s",
			async (action, expected) => {
				expect(await can(ctx, actors[who], action, resourceFor(action))).toBe(
					expected,
				);
			},
		);
	});

	describe("scope mismatches", () => {
		const wsRes = (): Resource => ({ type: "workspace", workspaceId });
		const inst: Resource = { type: "instance" };
		const cases: [Who, boolean][] = [
			["system", true],
			["instanceAdmin", true],
			["admin", false],
			["member", false],
			["guest", false],
		];
		it.each(cases)(
			"%s: instance actions on a workspace -> %s",
			async (who, exp) => {
				expect(await can(ctx, actors[who], "instance.manage", wsRes())).toBe(
					exp,
				);
				expect(await can(ctx, actors[who], "workspace.create", wsRes())).toBe(
					exp,
				);
			},
		);
		it.each(cases)(
			"%s: workspace actions on the instance -> %s",
			async (who, exp) => {
				for (const a of ACTIONS.filter(
					(x) => x !== "instance.manage" && x !== "workspace.create",
				))
					expect(await can(ctx, actors[who], a, inst)).toBe(exp);
			},
		);
	});

	it("denies an unknown user", async () => {
		expect(
			await can(ctx, userActor("ghost"), "workspace.read", {
				type: "workspace",
				workspaceId,
			}),
		).toBe(false);
	});

	it("lets an agent act with its membership role", async () => {
		const agent = await seedUser(ctx, { kind: "agent", email: null });
		await seedMembership(ctx, { workspaceId, userId: agent.id });
		const res: Resource = { type: "workspace", workspaceId };
		expect(await can(ctx, userActor(agent.id), "team.read", res)).toBe(true);
		expect(await can(ctx, userActor(agent.id), "team.manage", res)).toBe(false);
	});

	it("does not leak a role from one workspace into another", async () => {
		expect(
			await can(ctx, actors.admin, "workspace.manage", {
				type: "workspace",
				workspaceId: otherWorkspaceId,
			}),
		).toBe(false);
	});

	describe("assertCan()", () => {
		const ws = (): Resource => ({ type: "workspace", workspaceId });
		const code = async (p: Promise<void>) => {
			try {
				await p;
			} catch (e) {
				expect(e).toBeInstanceOf(PulsoError);
				return (e as PulsoError).code;
			}
			return "ok";
		};

		it("resolves when allowed", async () => {
			await expect(
				assertCan(ctx, actors.member, "workspace.read", ws()),
			).resolves.toBeUndefined();
			await expect(
				assertCan(ctx, actors.system, "instance.manage", { type: "instance" }),
			).resolves.toBeUndefined();
		});

		it("lets an instance admin into a workspace they are not in", async () => {
			await expect(
				assertCan(ctx, actors.instanceAdmin, "workspace.manage", {
					type: "workspace",
					workspaceId: otherWorkspaceId,
				}),
			).resolves.toBeUndefined();
		});

		it("rejects a missing actor as unauthenticated", async () => {
			expect(await code(assertCan(ctx, null, "workspace.read", ws()))).toBe(
				"unauthenticated",
			);
		});

		it("rejects an unknown or disabled user as unauthenticated", async () => {
			expect(
				await code(assertCan(ctx, userActor("ghost"), "workspace.read", ws())),
			).toBe("unauthenticated");
			expect(
				await code(assertCan(ctx, actors.disabled, "workspace.read", ws())),
			).toBe("unauthenticated");
		});

		it("rejects a non-member as not_found, hiding the workspace", async () => {
			expect(
				await code(assertCan(ctx, actors.nonMember, "workspace.read", ws())),
			).toBe("not_found");
		});

		it("rejects a nonexistent workspace as not_found", async () => {
			expect(
				await code(
					assertCan(ctx, actors.admin, "workspace.read", {
						type: "workspace",
						workspaceId: "nope",
					}),
				),
			).toBe("not_found");
		});

		it("rejects a member lacking permission as forbidden", async () => {
			expect(
				await code(assertCan(ctx, actors.member, "workspace.manage", ws())),
			).toBe("forbidden");
		});

		it("rejects non-admins on instance resources as forbidden", async () => {
			expect(
				await code(
					assertCan(ctx, actors.admin, "workspace.create", {
						type: "instance",
					}),
				),
			).toBe("forbidden");
		});

		it("uses Spanish messages", async () => {
			await expect(
				assertCan(ctx, null, "workspace.read", ws()),
			).rejects.toMatchObject({
				code: "unauthenticated",
				text: { es: expect.stringContaining("Inicia sesión para continuar") },
			});
			await expect(
				assertCan(ctx, actors.nonMember, "workspace.read", ws()),
			).rejects.toMatchObject({
				text: {
					es: expect.stringContaining("No encontramos ese espacio de trabajo"),
				},
			});
			await expect(
				assertCan(ctx, actors.member, "workspace.manage", ws()),
			).rejects.toMatchObject({
				text: {
					es: expect.stringContaining("No tienes permiso para hacer esto"),
				},
			});
		});

		it("works inside a transaction and reads through tx", async () => {
			await ctx.db.transaction(async (tx) => {
				const u = await seedUser({ db: tx });
				await seedMembership({ db: tx }, { workspaceId, userId: u.id });
				const a = userActor(u.id);
				// Seeded only inside the transaction (the connection is locked to it).
				expect(await can(ctx, a, "team.read", ws(), tx)).toBe(true);
				await expect(
					assertCan(ctx, a, "team.read", ws(), tx),
				).resolves.toBeUndefined();
				expect(await can(ctx, a, "team.manage", ws(), tx)).toBe(false);
			});
		});
	});

	describe("policy chain", () => {
		const res = (): Resource => ({ type: "workspace", workspaceId });

		it("an extra policy returning true wins over Community", async () => {
			const allowTeamManage: Policy = async (q) => q.action === "team.manage";
			ctx.policies.push(allowTeamManage);
			expect(await can(ctx, actors.member, "team.manage", res())).toBe(true);
			await expect(
				assertCan(ctx, actors.member, "team.manage", res()),
			).resolves.toBeUndefined();
		});

		it("a policy calling next() leaves the Community result", async () => {
			ctx.policies.push((_q, next) => next());
			expect(await can(ctx, actors.member, "team.manage", res())).toBe(false);
			expect(await can(ctx, actors.member, "team.read", res())).toBe(true);
		});

		it("runs policies in order, first one first", async () => {
			const order: string[] = [];
			ctx.policies.push(
				(_q, next) => {
					order.push("a");
					return next();
				},
				(_q, next) => {
					order.push("b");
					return next();
				},
			);
			await can(ctx, actors.member, "team.read", res());
			expect(order).toEqual(["a", "b"]);
		});

		it("cannot grant anything to a disabled user", async () => {
			ctx.policies.push(async () => true);
			expect(await can(ctx, actors.disabled, "team.manage", res())).toBe(false);
		});
	});
});
