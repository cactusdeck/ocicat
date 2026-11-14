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

	it("gives the same answers as can() without a memo, for every kind of grant", async () => {
		const { ctx, ana, bob, ws } = await setupTasks();
		const guest = await seedUser(ctx, { name: "Gus" });
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: guest.id,
			role: "guest",
		});
		const teamie = await seedUser(ctx, { name: "Tim" });
		await seedMembership(ctx, { workspaceId: ws.id, userId: teamie.id });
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
		]);
		await ctx.db
			.insert(projectTeams)
			.values({ projectId: p2.project.id, teamId: team.id });
		const outsider = await seedUser(ctx, { name: "Out" });
		for (const u of [ana, bob, guest, teamie, outsider]) {
			const actor = as(u.id);
			const memo = createAccessMemo(ctx, actor, ws.id);
			const all = await ctx.db.query.projects.findMany();
			for (const p of all) {
				const r = projectResource(p);
				expect(await can(ctx, actor, "project.read", r, ctx.db, memo)).toBe(
					await can(ctx, actor, "project.read", r),
				);
				expect(await can(ctx, actor, "project.write", r, ctx.db, memo)).toBe(
					await can(ctx, actor, "project.write", r),
				);
			}
		}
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
