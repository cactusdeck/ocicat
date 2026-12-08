import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { labels, taskEvents, taskLabels, tasks } from "../db/schema";
import {
	expectDefined,
	seedLabel,
	seedMembership,
	seedProject,
	seedSetup,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { withInsertSpy } from "../testing/insertSpy";
import { toTaskEventDTO } from "./events";
import { createLabel, deleteLabel, listLabels, updateLabel } from "./labels";

const as = (userId: string): Actor => ({ kind: "user", userId, via: "web" });

async function setup() {
	const ctx = await createTestCtx();
	const { user: ana, workspace } = await seedSetup(ctx);
	const ws = workspace.id;
	const addUser = async (role: string) => {
		const u = await seedUser(ctx);
		await seedMembership(ctx, { workspaceId: ws, userId: u.id, role });
		return u;
	};
	const rejection = (p: Promise<unknown>) =>
		p.then(
			() => null,
			(e: { code?: string; details?: Record<string, unknown> }) => e,
		);
	return { ctx, ana, ws, addUser, rejection };
}

describe("labels", () => {
	it("creates, lists by name ignoring case, updates", async () => {
		const { ctx, ana, ws } = await setup();
		await createLabel(ctx, as(ana.id), ws, { name: "feature", color: "blue" });
		const bug = await createLabel(ctx, as(ana.id), ws, {
			name: "Bug",
			color: "red",
		});
		await createLabel(ctx, as(ana.id), ws, { name: "assist", color: "green" });
		expect((await listLabels(ctx, as(ana.id), ws)).map((l) => l.name)).toEqual([
			"assist",
			"Bug",
			"feature",
		]);
		const u = await updateLabel(ctx, as(ana.id), bug.id, { color: "amber" });
		expect(u).toMatchObject({ name: "Bug", color: "amber" });
	});

	it("names are unique per workspace ignoring case, in create and update", async () => {
		const { ctx, ana, ws, rejection } = await setup();
		const bug = await createLabel(ctx, as(ana.id), ws, {
			name: "bug",
			color: "red",
		});
		const other = await createLabel(ctx, as(ana.id), ws, {
			name: "another",
			color: "red",
		});
		const e1 = await rejection(
			createLabel(ctx, as(ana.id), ws, { name: "BUG", color: "blue" }),
		);
		expect(e1?.code).toBe("conflict");
		expect(e1?.details?.field).toBe("name");
		const e2 = await rejection(
			updateLabel(ctx, as(ana.id), other.id, { name: "Bug" }),
		);
		expect(e2?.details?.field).toBe("name");
		await updateLabel(ctx, as(ana.id), bug.id, { name: "BUG" });
	});

	it("members manage labels; guests read but get forbidden; outsiders get not_found", async () => {
		const { ctx, ws, addUser, rejection } = await setup();
		const member = await addUser("member");
		const guest = await addUser("guest");
		const label = await createLabel(ctx, as(member.id), ws, {
			name: "bug",
			color: "red",
		});
		expect(await listLabels(ctx, as(guest.id), ws)).toHaveLength(1);
		// One at a time: no refusal is left without a handler while an earlier one is awaited.
		for (const call of [
			() => createLabel(ctx, as(guest.id), ws, { name: "x", color: "red" }),
			() => updateLabel(ctx, as(guest.id), label.id, { name: "y" }),
			() => deleteLabel(ctx, as(guest.id), label.id),
		])
			expect((await rejection(call()))?.code).toBe("forbidden");
		const outsider = await seedUser(ctx);
		for (const call of [
			() => listLabels(ctx, as(outsider.id), ws),
			() => updateLabel(ctx, as(outsider.id), label.id, { name: "y" }),
			() => deleteLabel(ctx, as(outsider.id), label.id),
		])
			expect((await rejection(call()))?.code).toBe("not_found");
		expect(await ctx.db.select().from(labels)).toHaveLength(1);
	});

	it("deleting a label records label_removed on every task that had it", async () => {
		const { ctx, ana, ws } = await setup();
		const { project, statuses: sts } = await seedProject(ctx, {
			workspaceId: ws,
		});
		const statusId = expectDefined(sts[0]).id;
		const bug = await seedLabel(ctx, { workspaceId: ws, name: "bug" });
		const keep = await seedLabel(ctx, { workspaceId: ws, name: "keep" });
		const t1 = await seedTask(ctx, { projectId: project.id, statusId });
		const t2 = await seedTask(ctx, { projectId: project.id, statusId });
		const t3 = await seedTask(ctx, { projectId: project.id, statusId });
		await ctx.db.insert(taskLabels).values([
			{ taskId: t1.id, labelId: bug.id },
			{ taskId: t2.id, labelId: bug.id },
			{ taskId: t2.id, labelId: keep.id },
			{ taskId: t3.id, labelId: keep.id },
		]);
		await deleteLabel(ctx, as(ana.id), bug.id);
		const events = (await ctx.db.select().from(taskEvents)).map(toTaskEventDTO);
		expect(events).toHaveLength(2);
		expect(events.map((e) => e.taskId).sort()).toEqual([t1.id, t2.id].sort());
		for (const e of events) {
			expect(e.kind).toBe("label_removed");
			expect(e.data).toEqual({ labelId: bug.id, name: "bug" });
		}
		expect(
			await ctx.db.select().from(labels).where(eq(labels.id, bug.id)),
		).toHaveLength(0);
		expect(await ctx.db.select().from(taskLabels)).toHaveLength(2);
	});

	it("writes events for soft-deleted tasks too, so a restored task explains itself", async () => {
		const { ctx, ana, ws } = await setup();
		const { project, statuses: sts } = await seedProject(ctx, {
			workspaceId: ws,
		});
		const statusId = expectDefined(sts[0]).id;
		const bug = await seedLabel(ctx, { workspaceId: ws, name: "bug" });
		const live = await seedTask(ctx, { projectId: project.id, statusId });
		const gone = await seedTask(ctx, {
			projectId: project.id,
			statusId,
			deletedAt: 1,
		});
		await ctx.db.insert(taskLabels).values([
			{ taskId: live.id, labelId: bug.id },
			{ taskId: gone.id, labelId: bug.id },
		]);
		await deleteLabel(ctx, as(ana.id), bug.id);
		const events = await ctx.db.select().from(taskEvents);
		expect(events.map((e) => e.taskId).sort()).toEqual(
			[live.id, gone.id].sort(),
		);
		expect(await ctx.db.select().from(taskLabels)).toHaveLength(0);
	});

	async function labelOnMany(n: number) {
		const s = await setup();
		const { project, statuses: sts } = await seedProject(s.ctx, {
			workspaceId: s.ws,
		});
		const statusId = expectDefined(sts[0]).id;
		const bug = await seedLabel(s.ctx, { workspaceId: s.ws, name: "bug" });
		const { generateNKeysBetween } = await import("@cactusdeck/pulso-shared");
		const ranks = generateNKeysBetween(null, null, n);
		for (let i = 0; i < n; i += 100) {
			const part = ranks.slice(i, i + 100).map((rank, j) => ({
				id: `t${i + j}`,
				projectId: project.id,
				number: i + j + 1,
				title: "t",
				searchText: "t",
				description: "",
				statusId,
				priority: "none",
				rank,
				createdAt: 1,
				updatedAt: 1,
			}));
			await s.ctx.db.insert(tasks).values(part);
			await s.ctx.db
				.insert(taskLabels)
				.values(part.map((t) => ({ taskId: t.id, labelId: bug.id })));
		}
		return { ...s, bug };
	}

	it("writes the history through deleteLabel in inserts of at most 500 rows", async () => {
		const { ctx, ana, bug } = await labelOnMany(1200);
		const sizes: number[] = [];
		const spied = withInsertSpy(ctx, (table, rows) => {
			if (table === taskEvents) sizes.push(rows.length);
		});
		await deleteLabel(spied, as(ana.id), bug.id);
		expect(sizes).toEqual([500, 500, 200]);
	});

	it("a label on no live task writes no history", async () => {
		const { ctx, ana, ws } = await setup();
		const bug = await seedLabel(ctx, { workspaceId: ws, name: "bug" });
		let inserts = 0;
		const spied = withInsertSpy(ctx, (table) => {
			if (table === taskEvents) inserts++;
		});
		await deleteLabel(spied, as(ana.id), bug.id);
		expect(inserts).toBe(0);
	});

	it("a failure in a later chunk rolls back the earlier chunks and the delete", async () => {
		const { ctx, ana, bug } = await labelOnMany(1200);
		let chunks = 0;
		const spied = withInsertSpy(ctx, (table) => {
			if (table === taskEvents && ++chunks === 2) throw new Error("boom");
		});
		await expect(deleteLabel(spied, as(ana.id), bug.id)).rejects.toThrow(
			"boom",
		);
		expect(await ctx.db.select().from(taskEvents)).toHaveLength(0);
		expect(
			await ctx.db.select().from(labels).where(eq(labels.id, bug.id)),
		).toHaveLength(1);
		expect(await ctx.db.select().from(taskLabels)).toHaveLength(1200);
	});

	it("label writes are unaffected by an archived project", async () => {
		const { ctx, ana, ws } = await setup();
		const { project } = await seedProject(ctx, { workspaceId: ws });
		const { projects } = await import("../db/schema");
		await ctx.db
			.update(projects)
			.set({ archivedAt: 1 })
			.where(eq(projects.id, project.id));
		const l = await createLabel(ctx, as(ana.id), ws, {
			name: "x",
			color: "red",
		});
		await updateLabel(ctx, as(ana.id), l.id, { name: "y" });
		await deleteLabel(ctx, as(ana.id), l.id);
	});
});
