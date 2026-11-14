import { describe, expect, it } from "vitest";
import { projectMembers, projectTeams } from "../db/schema";
import { can, createAccessMemo } from "../policy";
import {
	seedMembership,
	seedProject,
	seedTeam,
	seedUser,
} from "../testing/fixtures";
import { countQueries } from "../testing/queryCount";
import { as, setupTasks } from "../testing/taskFixtures";
import { listProjects, projectResource, readableProjects } from "./projects";

async function addProjects(
	ctx: Awaited<ReturnType<typeof setupTasks>>["ctx"],
	workspaceId: string,
	from: number,
	to: number,
) {
	for (let i = from; i < to; i++)
		await seedProject(ctx, {
			workspaceId,
			key: `X${i}`,
			name: `Extra ${String(i).padStart(2, "0")}`,
			visibility: i % 2 === 0 ? "workspace" : "restricted",
		});
}

describe("readableProjects", () => {
	it("returns the readable, non archived projects by name", async () => {
		const { ctx, ana, bob, ws, project } = await setupTasks();
		await seedProject(ctx, {
			workspaceId: ws.id,
			key: "OLD",
			name: "Old",
			archivedAt: 1,
		});
		const hidden = await seedProject(ctx, {
			workspaceId: ws.id,
			key: "SEC",
			name: "Secret",
			visibility: "restricted",
		});
		const forAna = await readableProjects(ctx, as(ana.id), ws.id);
		expect(forAna.map((p) => p.key)).toEqual(["SEC", "PUL"]);
		const forBob = await readableProjects(ctx, as(bob.id), ws.id);
		expect(forBob.map((p) => p.id)).toEqual([project.id]);
		expect(forBob.map((p) => p.id)).not.toContain(hidden.project.id);
	});

	async function roleWorld() {
		const { ctx, ana, bob, ws } = await setupTasks();
		const mkUser = async (
			name: string,
			role: "admin" | "member" | "guest" | null,
			over: Partial<Parameters<typeof seedUser>[1]> = {},
		) => {
			const u = await seedUser(ctx, { name, ...over });
			if (role)
				await seedMembership(ctx, { workspaceId: ws.id, userId: u.id, role });
			return u;
		};
		const guest = await mkUser("Gus", "guest");
		const guestNo = await mkUser("Gil", "guest");
		const teamie = await mkUser("Tim", "member");
		const instanceAdmin = await mkUser("Ian", null, { isInstanceAdmin: true });
		const disabled = await mkUser("Dan", "member", { disabledAt: 5 });
		const outsider = await mkUser("Out", null);
		const team = await seedTeam(ctx, {
			workspaceId: ws.id,
			memberIds: [teamie.id],
		});
		const p1 = await seedProject(ctx, {
			workspaceId: ws.id,
			key: "AAA",
			name: "A",
			visibility: "restricted",
		});
		const p2 = await seedProject(ctx, {
			workspaceId: ws.id,
			key: "BBB",
			name: "B",
			visibility: "restricted",
		});
		await ctx.db.insert(projectMembers).values([
			{ projectId: p1.project.id, userId: guest.id, createdAt: 1 },
			{ projectId: p1.project.id, userId: bob.id, createdAt: 1 },
			{ projectId: p1.project.id, userId: disabled.id, createdAt: 1 },
		]);
		await ctx.db
			.insert(projectTeams)
			.values({ projectId: p2.project.id, teamId: team.id });
		return {
			ctx,
			ws,
			users: {
				ana,
				bob,
				guest,
				guestNo,
				teamie,
				instanceAdmin,
				disabled,
				outsider,
			},
		};
	}

	const ACTIONS = [
		"project.read",
		"project.comment",
		"project.write",
		"project.manage",
	] as const;

	it("gives the same answers as can() without a memo, for every role and project action", async () => {
		const { ctx, ws, users } = await roleWorld();
		const actors = [
			...Object.values(users).map((u) => as(u.id)),
			{ kind: "system" as const },
		];
		const all = await ctx.db.query.projects.findMany();
		for (const actor of actors) {
			const memo = createAccessMemo(ctx, actor, ws.id);
			for (const p of all)
				for (const action of ACTIONS) {
					const r = projectResource(p);
					expect(await can(ctx, actor, action, r, ctx.db, memo)).toBe(
						await can(ctx, actor, action, r),
					);
				}
			const w = { type: "workspace" as const, workspaceId: ws.id };
			expect(await can(ctx, actor, "workspace.read", w, ctx.db, memo)).toBe(
				await can(ctx, actor, "workspace.read", w),
			);
		}
	});

	it("a memo made for one actor never answers for another", async () => {
		const { ctx, ws, users } = await roleWorld();
		const memoOfAdmin = createAccessMemo(ctx, as(users.ana.id), ws.id);
		const all = await ctx.db.query.projects.findMany();
		for (const u of [
			users.guest,
			users.guestNo,
			users.outsider,
			users.bob,
			users.disabled,
		]) {
			const actor = as(u.id);
			for (const p of all)
				for (const action of ACTIONS) {
					const r = projectResource(p);
					expect(await can(ctx, actor, action, r, ctx.db, memoOfAdmin)).toBe(
						await can(ctx, actor, action, r),
					);
				}
			const w = { type: "workspace" as const, workspaceId: ws.id };
			expect(
				await can(ctx, actor, "workspace.read", w, ctx.db, memoOfAdmin),
			).toBe(await can(ctx, actor, "workspace.read", w));
		}
		expect(
			await can(
				ctx,
				as(users.outsider.id),
				"project.read",
				projectResource(all[0] ?? ({} as never)),
				ctx.db,
				memoOfAdmin,
			),
		).toBe(false);
	});

	it("still asks extension policies once per project", async () => {
		const { ctx, ana, ws } = await setupTasks();
		await addProjects(ctx, ws.id, 0, 3);
		const seen: string[] = [];
		ctx.policies.push(async ({ resource }, next) => {
			if (resource.type === "project") seen.push(resource.projectId);
			return next();
		});
		const rows = await readableProjects(ctx, as(ana.id), ws.id);
		expect(seen.length).toBe(rows.length);
	});

	it("makes a fixed number of queries however many projects there are", async () => {
		// A restricted project makes the memo load every part (grants included).
		const { ctx, bob, ws } = await setupTasks({ visibility: "restricted" });
		const actor = as(bob.id);
		const floor = await countQueries(ctx, () =>
			readableProjects(ctx, actor, ws.id),
		);
		const floorList = await countQueries(ctx, () =>
			listProjects(ctx, actor, ws.id),
		);
		await addProjects(ctx, ws.id, 0, 2);
		const three = await countQueries(ctx, () =>
			readableProjects(ctx, actor, ws.id),
		);
		const threeList = await countQueries(ctx, () =>
			listProjects(ctx, actor, ws.id),
		);
		await addProjects(ctx, ws.id, 2, 29);
		const many = await countQueries(ctx, () =>
			readableProjects(ctx, actor, ws.id),
		);
		const manyList = await countQueries(ctx, () =>
			listProjects(ctx, actor, ws.id),
		);
		expect(three.queries).toBe(floor.queries);
		expect(many.queries).toBe(floor.queries);
		expect(many.queries).toBeLessThanOrEqual(floor.queries + 4);
		expect(threeList.queries).toBe(floorList.queries);
		expect(manyList.queries).toBe(floorList.queries);
		expect(manyList.queries).toBeLessThanOrEqual(floorList.queries + 4);
	});
});
