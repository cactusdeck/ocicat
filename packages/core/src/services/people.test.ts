import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { projectMembers, taskAssignees, taskEvents } from "../db/schema";
import {
	expectDefined,
	seedMembership,
	seedProject,
	seedSetup,
	seedTask,
	seedTeam,
	seedUser,
} from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { listProjectPeople } from "./people";
import { createProject, setProjectAccess } from "./projects";
import { removeTeamMember } from "./teams";

const as = (userId: string): Actor => ({ kind: "user", userId, via: "web" });

describe("listProjectPeople", () => {
	it("lists who has access by name, without emails", async () => {
		const ctx = await createTestCtx();
		const { user: ana, workspace } = await seedSetup(ctx);
		const ws = workspace.id;
		const zoe = await seedUser(ctx, { name: "Zoe" });
		const bea = await seedUser(ctx, { name: "Bea" });
		await seedMembership(ctx, { workspaceId: ws, userId: zoe.id });
		await seedMembership(ctx, {
			workspaceId: ws,
			userId: bea.id,
			role: "guest",
		});
		const p = await createProject(ctx, as(ana.id), ws, { name: "Ocicat" });
		const people = await listProjectPeople(ctx, as(zoe.id), p.id);
		expect(people.map((x) => x.name)).toEqual(["Ana", "Zoe"]);
		expect(people.every((x) => x.hasAccess)).toBe(true);
		expect(JSON.stringify(people)).not.toContain("@");
		expect(Object.keys(expectDefined(people[0])).sort()).toEqual([
			"avatarUrl",
			"disabled",
			"hasAccess",
			"id",
			"kind",
			"name",
			"role",
		]);
		await ctx.db
			.insert(projectMembers)
			.values({ projectId: p.id, userId: bea.id, createdAt: 0 });
		expect(
			(await listProjectPeople(ctx, as(ana.id), p.id)).map((x) => x.name),
		).toEqual(["Ana", "Bea", "Zoe"]);
	});

	it("keeps a person from the tasks with hasAccess false once they lose access", async () => {
		const ctx = await createTestCtx();
		const { user: ana, workspace } = await seedSetup(ctx);
		const ws = workspace.id;
		const leaver = await seedUser(ctx, { name: "Leo" });
		await seedMembership(ctx, { workspaceId: ws, userId: leaver.id });
		const team = await seedTeam(ctx, {
			workspaceId: ws,
			memberIds: [leaver.id],
		});
		const p = await createProject(ctx, as(ana.id), ws, {
			name: "Ocicat",
			visibility: "restricted",
			teamIds: [team.id],
		});
		const status = expectDefined(p.statuses[0]);
		const task = await seedTask(ctx, { projectId: p.id, statusId: status.id });
		await ctx.db
			.insert(taskAssignees)
			.values({ taskId: task.id, userId: leaver.id, createdAt: 0 });
		const before = await listProjectPeople(ctx, as(ana.id), p.id);
		expect(before.find((x) => x.id === leaver.id)?.hasAccess).toBe(true);
		await removeTeamMember(ctx, as(ana.id), team.id, leaver.id);
		const after = await listProjectPeople(ctx, as(ana.id), p.id);
		expect(after.find((x) => x.id === leaver.id)).toMatchObject({
			hasAccess: false,
			role: "member",
		});
	});

	it("includes event actors who are no longer members, with role null", async () => {
		const ctx = await createTestCtx();
		const { user: ana, workspace } = await seedSetup(ctx);
		const ghost = await seedUser(ctx, { name: "Gus" });
		const p = await createProject(ctx, as(ana.id), workspace.id, {
			name: "Ocicat",
		});
		const task = await seedTask(ctx, {
			projectId: p.id,
			statusId: expectDefined(p.statuses[0]).id,
		});
		await ctx.db.insert(taskEvents).values({
			id: crypto.randomUUID(),
			taskId: task.id,
			actorId: ghost.id,
			via: "web",
			kind: "created",
			data: "{}",
			createdAt: 0,
		});
		const people = await listProjectPeople(ctx, as(ana.id), p.id);
		expect(people.find((x) => x.id === ghost.id)).toMatchObject({
			role: null,
			hasAccess: false,
		});
	});

	it("hides everything from someone without access", async () => {
		const ctx = await createTestCtx();
		const { user: ana, workspace } = await seedSetup(ctx);
		const m = await seedUser(ctx);
		await seedMembership(ctx, { workspaceId: workspace.id, userId: m.id });
		const p = await createProject(ctx, as(ana.id), workspace.id, {
			name: "Ocicat",
		});
		await setProjectAccess(ctx, as(ana.id), p.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [],
		});
		await expect(listProjectPeople(ctx, as(m.id), p.id)).rejects.toMatchObject({
			code: "not_found",
		});
		const { project } = await seedProject(ctx, { workspaceId: workspace.id });
		expect(await listProjectPeople(ctx, as(m.id), project.id)).not.toHaveLength(
			0,
		);
	});

	it("a guest with a direct grant gets the list; without one, not_found", async () => {
		const ctx = await createTestCtx();
		const { user: ana, workspace } = await seedSetup(ctx);
		const granted = await seedUser(ctx, { name: "Gina" });
		const plain = await seedUser(ctx, { name: "Gil" });
		for (const g of [granted, plain])
			await seedMembership(ctx, {
				workspaceId: workspace.id,
				userId: g.id,
				role: "guest",
			});
		const p = await createProject(ctx, as(ana.id), workspace.id, {
			name: "Ocicat",
		});
		await expect(
			listProjectPeople(ctx, as(plain.id), p.id),
		).rejects.toMatchObject({
			code: "not_found",
		});
		await ctx.db
			.insert(projectMembers)
			.values({ projectId: p.id, userId: granted.id, createdAt: 0 });
		const people = await listProjectPeople(ctx, as(granted.id), p.id);
		expect(people.map((x) => x.name)).toEqual(["Ana", "Gina"]);
	});
});
