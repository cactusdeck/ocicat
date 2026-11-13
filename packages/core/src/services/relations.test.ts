import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { projects, taskEvents, taskRelations } from "../db/schema";
import {
	expectDefined,
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { toTaskEventDTO } from "./events";
import { addRelation, removeRelation } from "./relations";
import { getTaskById } from "./taskReads";

async function setup() {
	const s = await setupTasks();
	const statusId = s.status("Por hacer").id;
	const a = await seedTask(s.ctx, { projectId: s.project.id, statusId });
	const b = await seedTask(s.ctx, { projectId: s.project.id, statusId });
	return { ...s, statusId, a, b };
}

const eventsOf = async (
	ctx: Awaited<ReturnType<typeof setup>>["ctx"],
	taskId: string,
) =>
	(await ctx.db.select().from(taskEvents).where(eq(taskEvents.taskId, taskId)))
		.map(toTaskEventDTO)
		.filter((e) => e.kind.startsWith("relation_"));

describe("addRelation", () => {
	it("A blocks B is outgoing on A and incoming on B, with an event on both", async () => {
		const { ctx, ana, a, b } = await setup();
		const rel = await addRelation(ctx, as(ana.id), a.id, {
			type: "blocks",
			taskId: b.id,
		});
		expect(rel.direction).toBe("outgoing");
		expect(rel.type).toBe("blocks");
		expect(rel.task.id).toBe(b.id);
		expect(rel.task.ref).toBe("PUL-2");
		const da = await getTaskById(ctx, as(ana.id), a.id);
		const db = await getTaskById(ctx, as(ana.id), b.id);
		expect(da.relations.map((r) => [r.direction, r.task.id])).toEqual([
			["outgoing", b.id],
		]);
		expect(db.relations.map((r) => [r.direction, r.task.id])).toEqual([
			["incoming", a.id],
		]);
		expect((await eventsOf(ctx, a.id)).map((e) => e.data)).toEqual([
			{ type: "blocks", taskId: b.id, direction: "outgoing" },
		]);
		expect((await eventsOf(ctx, b.id)).map((e) => e.data)).toEqual([
			{ type: "blocks", taskId: a.id, direction: "incoming" },
		]);
	});

	it("finds the other task by KEY-N inside the same workspace, across projects", async () => {
		const { ctx, ana, ws, a, statusId } = await setup();
		const other = await seedProject(ctx, { workspaceId: ws.id, key: "WEB" });
		const w = await seedTask(ctx, {
			projectId: other.project.id,
			statusId: expectDefined(other.statuses[0]).id,
		});
		const rel = await addRelation(ctx, as(ana.id), a.id, {
			type: "relates",
			taskId: "web-1",
		});
		expect(rel.task.id).toBe(w.id);
		expect(rel.task.ref).toBe("WEB-1");
		expect(statusId).toBeTruthy();
	});

	it("a task cannot relate to itself, by id or by its ref", async () => {
		const { ctx, ana, a } = await setup();
		for (const taskId of [a.id, "PUL-1"]) {
			const e = await rejection(
				addRelation(ctx, as(ana.id), a.id, { type: "relates", taskId }),
			);
			expect(e?.code).toBe("validation");
			expect(e?.details?.field).toBe("taskId");
			expect(e?.message).toMatch(/misma/);
		}
	});

	it("rejects the same relation twice and the inverse of blocks, relates and duplicates", async () => {
		const { ctx, ana, a, b } = await setup();
		await addRelation(ctx, as(ana.id), a.id, { type: "blocks", taskId: b.id });
		await addRelation(ctx, as(ana.id), a.id, {
			type: "duplicates",
			taskId: b.id,
		});
		await addRelation(ctx, as(ana.id), a.id, {
			type: "relates",
			taskId: b.id,
		});
		const attempts = [
			[a.id, "blocks", b.id],
			[b.id, "blocks", a.id],
			[a.id, "duplicates", b.id],
			[b.id, "duplicates", a.id],
			[a.id, "relates", b.id],
			[b.id, "relates", a.id],
		] as const;
		for (const [from, type, to] of attempts) {
			const e = await rejection(
				addRelation(ctx, as(ana.id), from, { type, taskId: to }),
			);
			expect(e?.code).toBe("conflict");
			expect(e?.message?.length).toBeGreaterThan(10);
		}
		expect(await ctx.db.select().from(taskRelations)).toHaveLength(3);
	});

	it("the inverse of blocks says what is wrong", async () => {
		const { ctx, ana, a, b } = await setup();
		await addRelation(ctx, as(ana.id), a.id, { type: "blocks", taskId: b.id });
		const e = await rejection(
			addRelation(ctx, as(ana.id), b.id, { type: "blocks", taskId: a.id }),
		);
		expect(e?.message).toMatch(/bloquea/);
	});

	it("a guest with a grant cannot add relations (forbidden)", async () => {
		const { ctx, ws, project, a, b } = await setup();
		const g = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: g.id,
			role: "guest",
		});
		const { projectMembers } = await import("../db/schema");
		await ctx.db
			.insert(projectMembers)
			.values({ projectId: project.id, userId: g.id, createdAt: 0 });
		const e = await rejection(
			addRelation(ctx, as(g.id), a.id, { type: "blocks", taskId: b.id }),
		);
		expect(e?.code).toBe("forbidden");
	});

	it("a relation toward a task in a restricted project the actor cannot read is not_found", async () => {
		const { ctx, ana, bob, ws, a } = await setup();
		const secret = await seedProject(ctx, {
			workspaceId: ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		const s = await seedTask(ctx, {
			projectId: secret.project.id,
			statusId: expectDefined(secret.statuses[0]).id,
		});
		for (const taskId of [s.id, "SEC-1"]) {
			const e = await rejection(
				addRelation(ctx, as(bob.id), a.id, { type: "relates", taskId }),
			);
			expect(e?.code).toBe("not_found");
		}
		// the same answer as for a task that does not exist
		const missing = await rejection(
			addRelation(ctx, as(bob.id), a.id, { type: "relates", taskId: "nope" }),
		);
		expect(missing?.code).toBe("not_found");
		expect(await ctx.db.select().from(taskRelations)).toHaveLength(0);
		// the admin can
		const ok = await addRelation(ctx, as(ana.id), a.id, {
			type: "relates",
			taskId: s.id,
		});
		expect(ok.task.id).toBe(s.id);
	});

	it("someone who cannot read the source gets not_found; a task from another workspace is not_found", async () => {
		const { ctx, bob, ws, a, b } = await setup();
		const outsider = await seedUser(ctx);
		const e = await rejection(
			addRelation(ctx, as(outsider.id), a.id, {
				type: "relates",
				taskId: b.id,
			}),
		);
		expect(e?.code).toBe("not_found");
		const { seedWorkspace } = await import("../testing/fixtures");
		const w2 = await seedWorkspace(ctx, { slug: "otro" });
		await seedMembership(ctx, {
			workspaceId: w2.id,
			userId: bob.id,
			role: "member",
		});
		const p2 = await seedProject(ctx, { workspaceId: w2.id, key: "OTR" });
		const foreign = await seedTask(ctx, {
			projectId: p2.project.id,
			statusId: expectDefined(p2.statuses[0]).id,
		});
		const e2 = await rejection(
			addRelation(ctx, as(bob.id), a.id, {
				type: "relates",
				taskId: foreign.id,
			}),
		);
		expect(e2?.code).toBe("not_found");
		expect(ws.id).not.toBe(w2.id);
	});

	it("whoever cannot see B sees hiddenRelationCount 1 on A", async () => {
		const { ctx, ana, bob, ws, a } = await setup();
		const secret = await seedProject(ctx, {
			workspaceId: ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		const s = await seedTask(ctx, {
			projectId: secret.project.id,
			statusId: expectDefined(secret.statuses[0]).id,
		});
		await addRelation(ctx, as(ana.id), a.id, { type: "relates", taskId: s.id });
		const seen = await getTaskById(ctx, as(bob.id), a.id);
		expect(seen.relations).toHaveLength(0);
		expect(seen.hiddenRelationCount).toBe(1);
	});

	it("an archived source project is a conflict", async () => {
		const { ctx, ana, project, a, b } = await setup();
		await ctx.db
			.update(projects)
			.set({ archivedAt: 1 })
			.where(eq(projects.id, project.id));
		const e = await rejection(
			addRelation(ctx, as(ana.id), a.id, { type: "relates", taskId: b.id }),
		);
		expect(e?.code).toBe("conflict");
	});

	it("rejects an invalid type with a validation error", async () => {
		const { ctx, ana, a, b } = await setup();
		const e = await rejection(
			addRelation(ctx, as(ana.id), a.id, {
				type: "friends" as never,
				taskId: b.id,
			}),
		);
		expect(e?.code).toBe("validation");
	});
});

describe("removeRelation", () => {
	it("removes it from either end and records relation_removed on both tasks", async () => {
		const { ctx, ana, bob, a, b } = await setup();
		const rel = await addRelation(ctx, as(ana.id), a.id, {
			type: "blocks",
			taskId: b.id,
		});
		await removeRelation(ctx, as(bob.id), rel.id);
		expect(await ctx.db.select().from(taskRelations)).toHaveLength(0);
		const removed = (id: string) =>
			eventsOf(ctx, id).then((l) =>
				l.filter((e) => e.kind === "relation_removed").map((e) => e.data),
			);
		expect(await removed(a.id)).toEqual([
			{ type: "blocks", taskId: b.id, direction: "outgoing" },
		]);
		expect(await removed(b.id)).toEqual([
			{ type: "blocks", taskId: a.id, direction: "incoming" },
		]);
	});

	it("unknown relation and invisible relation are both not_found; read-only guest is forbidden", async () => {
		const { ctx, ana, ws, project, a, b } = await setup();
		const rel = await addRelation(ctx, as(ana.id), a.id, {
			type: "relates",
			taskId: b.id,
		});
		const outsider = await seedUser(ctx);
		expect(
			(await rejection(removeRelation(ctx, as(outsider.id), rel.id)))?.code,
		).toBe("not_found");
		expect(
			(await rejection(removeRelation(ctx, as(ana.id), "nope")))?.code,
		).toBe("not_found");
		const g = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: g.id,
			role: "guest",
		});
		const { projectMembers } = await import("../db/schema");
		await ctx.db
			.insert(projectMembers)
			.values({ projectId: project.id, userId: g.id, createdAt: 0 });
		expect((await rejection(removeRelation(ctx, as(g.id), rel.id)))?.code).toBe(
			"forbidden",
		);
		expect(await ctx.db.select().from(taskRelations)).toHaveLength(1);
	});

	it("lets someone who can write only the target end remove it", async () => {
		const { ctx, ana, ws, a } = await setup();
		const secret = await seedProject(ctx, {
			workspaceId: ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		const s = await seedTask(ctx, {
			projectId: secret.project.id,
			statusId: expectDefined(secret.statuses[0]).id,
		});
		const rel = await addRelation(ctx, as(ana.id), s.id, {
			type: "blocks",
			taskId: a.id,
		});
		const member = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: member.id,
			role: "member",
		});
		await removeRelation(ctx, as(member.id), rel.id);
		expect(await ctx.db.select().from(taskRelations)).toHaveLength(0);
	});
});
