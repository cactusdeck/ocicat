import { generateNKeysBetween } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { taskRelations, tasks } from "../db/schema";
import {
	expectDefined,
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { txStatements } from "../testing/queryCount";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { listDependencies, MAX_CYCLE_EDGES } from "./dependencies";
import { addRelation } from "./relations";

async function setup() {
	const s = await setupTasks();
	const statusId = s.status("Por hacer").id;
	const mk = (projectId = s.project.id, statusIdOf = statusId) =>
		seedTask(s.ctx, { projectId, statusId: statusIdOf });
	return { ...s, statusId, mk };
}

const edge = (
	ctx: Awaited<ReturnType<typeof setup>>["ctx"],
	from: string,
	to: string,
	type = "blocks",
) =>
	ctx.db.insert(taskRelations).values({
		id: crypto.randomUUID(),
		fromTaskId: from,
		toTaskId: to,
		type,
		createdBy: null,
		createdAt: ctx.now(),
	});

describe("addRelation: transitive cycles", () => {
	it("rejects C blocks A when A blocks B and B blocks C, naming the path", async () => {
		const { ctx, ana, mk } = await setup();
		const [a, b, c] = [await mk(), await mk(), await mk()];
		await addRelation(ctx, as(ana.id), a.id, { type: "blocks", taskId: b.id });
		await addRelation(ctx, as(ana.id), b.id, { type: "blocks", taskId: c.id });
		const e = await rejection(
			addRelation(ctx, as(ana.id), c.id, { type: "blocks", taskId: a.id }),
		);
		expect(e?.code).toBe("conflict");
		expect(e?.details?.field).toBe("taskId");
		expect(e?.details?.path).toEqual(["PUL-3", "PUL-1", "PUL-2", "PUL-3"]);
		expect(e?.message).toContain("PUL-3 → PUL-1 → PUL-2 → PUL-3");
		const rows = await ctx.db.select().from(taskRelations);
		expect(rows).toHaveLength(2);
	});

	it("still rejects the direct two-task cycle", async () => {
		const { ctx, ana, mk } = await setup();
		const [a, b] = [await mk(), await mk()];
		await addRelation(ctx, as(ana.id), a.id, { type: "blocks", taskId: b.id });
		const e = await rejection(
			addRelation(ctx, as(ana.id), b.id, { type: "blocks", taskId: a.id }),
		);
		expect(e?.code).toBe("conflict");
	});

	it("does not treat relates or duplicates as part of a blocking cycle", async () => {
		const { ctx, ana, mk } = await setup();
		const [a, b, c] = [await mk(), await mk(), await mk()];
		await addRelation(ctx, as(ana.id), a.id, { type: "blocks", taskId: b.id });
		await addRelation(ctx, as(ana.id), b.id, { type: "relates", taskId: c.id });
		const ok = await addRelation(ctx, as(ana.id), c.id, {
			type: "blocks",
			taskId: a.id,
		});
		expect(ok.type).toBe("blocks");
		// "relates" itself never closes a cycle, however it is chained.
		await addRelation(ctx, as(ana.id), a.id, { type: "relates", taskId: c.id });
	});

	it("caps the displayed path at 10 refs", async () => {
		const { ctx, ana, mk } = await setup();
		const ts = [];
		for (let i = 0; i < 14; i++) ts.push(await mk());
		for (let i = 0; i < 13; i++)
			await edge(ctx, expectDefined(ts[i]).id, expectDefined(ts[i + 1]).id);
		const e = await rejection(
			addRelation(ctx, as(ana.id), expectDefined(ts[13]).id, {
				type: "blocks",
				taskId: expectDefined(ts[0]).id,
			}),
		);
		expect(e?.code).toBe("conflict");
		expect(e?.details?.path).toHaveLength(10);
		expect(e?.message).toContain("…");
	});

	it("does not name a task the person cannot read inside the path", async () => {
		const s = await setup();
		const secret = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		const hidden = await seedTask(s.ctx, {
			projectId: secret.project.id,
			statusId: expectDefined(secret.statuses[0]).id,
			title: "Plan secreto",
		});
		const [a, b] = [await s.mk(), await s.mk()];
		await edge(s.ctx, a.id, hidden.id);
		await edge(s.ctx, hidden.id, b.id);
		const e = await rejection(
			addRelation(s.ctx, as(s.bob.id), b.id, {
				type: "blocks",
				taskId: a.id,
			}),
		);
		expect(e?.code).toBe("conflict");
		const text = JSON.stringify({ m: e?.message, d: e?.details });
		expect(text).not.toContain("SEC-1");
		expect(text).not.toContain("secreto");
		expect(e?.details?.path).toEqual(["PUL-2", "PUL-1", null, "PUL-2"]);
		expect(text).toContain("PUL-2");
		expect(text).toContain("PUL-1");
	});

	it("collapses consecutive hidden tasks into one null entry", async () => {
		const s = await setup();
		const secret = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		const st = expectDefined(secret.statuses[0]).id;
		const h1 = await seedTask(s.ctx, {
			projectId: secret.project.id,
			statusId: st,
		});
		const h2 = await seedTask(s.ctx, {
			projectId: secret.project.id,
			statusId: st,
		});
		const [a, b] = [await s.mk(), await s.mk()];
		await edge(s.ctx, a.id, h1.id);
		await edge(s.ctx, h1.id, h2.id);
		await edge(s.ctx, h2.id, b.id);
		const e = await rejection(
			addRelation(s.ctx, as(s.bob.id), b.id, { type: "blocks", taskId: a.id }),
		);
		expect(e?.details?.path).toEqual(["PUL-2", "PUL-1", null, "PUL-2"]);
		expect(e?.message).not.toContain("null");
	});

	it("ignores edges through deleted tasks, and names a live readable one", async () => {
		const { ctx, ana, mk } = await setup();
		const [a, b, c] = [await mk(), await mk(), await mk()];
		await edge(ctx, a.id, b.id);
		await edge(ctx, b.id, c.id);
		await ctx.db
			.update(tasks)
			.set({ deletedAt: ctx.now() })
			.where(eq(tasks.id, b.id));
		const ok = await addRelation(ctx, as(ana.id), c.id, {
			type: "blocks",
			taskId: a.id,
		});
		expect(ok.type).toBe("blocks");
		await ctx.db
			.update(tasks)
			.set({ deletedAt: null })
			.where(eq(tasks.id, b.id));
		const d = await mk();
		const e = await rejection(
			addRelation(ctx, as(ana.id), d.id, { type: "blocks", taskId: a.id }).then(
				() =>
					addRelation(ctx, as(ana.id), c.id, { type: "blocks", taskId: d.id }),
			),
		);
		expect(e?.details?.path).toContain("PUL-2");
	});

	it("walks a long chain in a fixed number of statements, not one per hop", async () => {
		const chainStatements = async (hops: number) => {
			const { ctx, ana, mk } = await setup();
			const chain = [await mk()];
			for (let i = 0; i < hops; i++) {
				const next = await mk();
				await edge(ctx, expectDefined(chain[chain.length - 1]).id, next.id);
				chain.push(next);
			}
			const extra = await mk();
			const sqls = await txStatements(ctx, () =>
				addRelation(ctx, as(ana.id), extra.id, {
					type: "blocks",
					taskId: expectDefined(chain[0]).id,
				}),
			);
			// Closing the loop is still found, with the whole path.
			const e = await rejection(
				addRelation(ctx, as(ana.id), expectDefined(chain[hops]).id, {
					type: "blocks",
					taskId: extra.id,
				}),
			);
			expect(e?.code).toBe("conflict");
			return sqls.length;
		};
		expect(await chainStatements(200)).toBe(await chainStatements(20));
	});

	it("ends on blocking edges that already form a loop (made outside these rules)", async () => {
		const { ctx, ana, mk } = await setup();
		const [a, b, c] = [await mk(), await mk(), await mk()];
		await edge(ctx, a.id, b.id);
		await edge(ctx, b.id, a.id);
		const ok = await addRelation(ctx, as(ana.id), c.id, {
			type: "blocks",
			taskId: a.id,
		});
		expect(ok.type).toBe("blocks");
		const e = await rejection(
			addRelation(ctx, as(ana.id), b.id, { type: "blocks", taskId: c.id }),
		);
		expect(e?.details?.path).toEqual(["PUL-2", "PUL-3", "PUL-1", "PUL-2"]);
	});

	it("names the shortest path when there are several", async () => {
		const { ctx, ana, mk } = await setup();
		const [a, b, c, d, e] = [
			await mk(),
			await mk(),
			await mk(),
			await mk(),
			await mk(),
		];
		// a → b → c → d → e, and a shortcut a → d.
		await edge(ctx, a.id, b.id);
		await edge(ctx, b.id, c.id);
		await edge(ctx, c.id, d.id);
		await edge(ctx, d.id, e.id);
		await edge(ctx, a.id, d.id);
		const refused = await rejection(
			addRelation(ctx, as(ana.id), e.id, { type: "blocks", taskId: a.id }),
		);
		expect(refused?.details?.path).toEqual([
			"PUL-5",
			"PUL-1",
			"PUL-4",
			"PUL-5",
		]);
	});

	it("accepts a 5,000-edge chain without a cycle in reasonable time", async () => {
		const { ctx, ana, mk, statusId, project } = await setup();
		const start = await mk();
		const ranks = generateNKeysBetween("a5", null, 5000);
		const rows = Array.from({ length: 5000 }, (_, i) => ({
			id: crypto.randomUUID(),
			number: 1000 + i,
			title: `n${i}`,
			searchText: `n${i}`,
			description: "",
			priority: "none",
			projectId: project.id,
			statusId,
			rank: expectDefined(ranks[i]),
			createdAt: ctx.now(),
			updatedAt: ctx.now(),
		}));
		for (let i = 0; i < rows.length; i += 50)
			await ctx.db.insert(tasks).values(rows.slice(i, i + 50));
		const ids = [start.id, ...rows.map((r) => r.id)];
		const rels = ids.slice(1).map((to, i) => ({
			id: crypto.randomUUID(),
			fromTaskId: expectDefined(ids[i]),
			toTaskId: to,
			type: "blocks",
			createdBy: null,
			createdAt: ctx.now(),
		}));
		for (let i = 0; i < rels.length; i += 100)
			await ctx.db.insert(taskRelations).values(rels.slice(i, i + 100));
		const extra = await mk();
		const t0 = performance.now();
		await addRelation(ctx, as(ana.id), extra.id, {
			type: "blocks",
			taskId: start.id,
		});
		const ms = performance.now() - t0;
		// The whole chain is one recursive query (it used to be one per hop: 6–7 s
		// on a real PostgreSQL), so the same bound holds on every engine.
		expect(ms).toBeLessThan(5000);
		// Closing the loop from the far end is found, too.
		const e = await rejection(
			addRelation(ctx, as(ana.id), expectDefined(ids[5000]), {
				type: "blocks",
				taskId: extra.id,
			}),
		);
		expect(e?.code).toBe("conflict");
	}, 60_000);

	it("refuses, instead of guessing, when the chain is longer than the search bound", async () => {
		const { ctx, ana, mk, statusId, project } = await setup();
		const ranks = generateNKeysBetween("a5", null, 5002);
		const rows = Array.from({ length: 5002 }, (_, i) => ({
			id: crypto.randomUUID(),
			number: 1000 + i,
			title: `n${i}`,
			searchText: `n${i}`,
			description: "",
			priority: "none",
			projectId: project.id,
			statusId,
			rank: expectDefined(ranks[i]),
			createdAt: ctx.now(),
			updatedAt: ctx.now(),
		}));
		for (let i = 0; i < rows.length; i += 50)
			await ctx.db.insert(tasks).values(rows.slice(i, i + 50));
		const rels = rows.slice(1).map((r, i) => ({
			id: crypto.randomUUID(),
			fromTaskId: expectDefined(rows[i]).id,
			toTaskId: r.id,
			type: "blocks",
			createdBy: null,
			createdAt: ctx.now(),
		}));
		for (let i = 0; i < rels.length; i += 100)
			await ctx.db.insert(taskRelations).values(rels.slice(i, i + 100));
		const extra = await mk();
		const e = await rejection(
			addRelation(ctx, as(ana.id), extra.id, {
				type: "blocks",
				taskId: expectDefined(rows[0]).id,
			}),
		);
		expect(e?.code).toBe("conflict");
		expect(e?.text?.es).toContain("5.000");
		// What tells this refusal apart (the MCP says it in the token owner's language).
		expect(e?.details).toEqual({ field: "taskId", limit: MAX_CYCLE_EDGES });
	}, 60_000);
});

describe("listDependencies", () => {
	it("returns only live blocks relations between tasks of the project", async () => {
		const { ctx, ana, mk } = await setup();
		const [a, b, c, d] = [await mk(), await mk(), await mk(), await mk()];
		await edge(ctx, a.id, b.id);
		await edge(ctx, b.id, c.id);
		await edge(ctx, a.id, c.id, "relates");
		await edge(ctx, c.id, d.id, "duplicates");
		const r = await listDependencies(ctx, as(ana.id), a.projectId);
		expect(
			r.dependencies.map((x) => [x.fromTaskId, x.toTaskId]).sort(),
		).toEqual(
			[
				[a.id, b.id],
				[b.id, c.id],
			].sort(),
		);
		expect(r.dependencies.every((x) => typeof x.id === "string")).toBe(true);
		expect(r.external).toEqual([]);
	});

	it("leaves out relations whose either end was deleted", async () => {
		const { ctx, ana, mk } = await setup();
		const [a, b, c] = [await mk(), await mk(), await mk()];
		await edge(ctx, a.id, b.id);
		await edge(ctx, b.id, c.id);
		await ctx.db
			.update(tasks)
			.set({ deletedAt: ctx.now() })
			.where(eq(tasks.id, b.id));
		const r = await listDependencies(ctx, as(ana.id), a.projectId);
		expect(r.dependencies).toEqual([]);
		expect(r.external).toEqual([]);
	});

	it("counts ends in another readable project as external, by direction", async () => {
		const { ctx, ana, ws, mk } = await setup();
		const web = await seedProject(ctx, { workspaceId: ws.id, key: "WEB" });
		const w = await seedTask(ctx, {
			projectId: web.project.id,
			statusId: expectDefined(web.statuses[0]).id,
		});
		const w2 = await seedTask(ctx, {
			projectId: web.project.id,
			statusId: expectDefined(web.statuses[0]).id,
		});
		const [a, b] = [await mk(), await mk()];
		await edge(ctx, a.id, w.id); // a blocks something outside
		await edge(ctx, a.id, w2.id);
		await edge(ctx, w.id, b.id); // b is blocked from outside
		const r = await listDependencies(ctx, as(ana.id), a.projectId);
		expect(r.dependencies).toEqual([]);
		expect(r.external).toEqual(
			expect.arrayContaining([
				{ taskId: a.id, direction: "blocks", count: 2 },
				{ taskId: b.id, direction: "blockedBy", count: 1 },
			]),
		);
		expect(r.external).toHaveLength(2);
	});

	it("never shows or counts an end the person cannot read", async () => {
		const { ctx, bob, ws, mk, project } = await setup();
		const secret = await seedProject(ctx, {
			workspaceId: ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		const hidden = await seedTask(ctx, {
			projectId: secret.project.id,
			statusId: expectDefined(secret.statuses[0]).id,
		});
		const a = await mk();
		await edge(ctx, a.id, hidden.id);
		await edge(ctx, hidden.id, a.id);
		const r = await listDependencies(ctx, as(bob.id), project.id);
		expect(r).toEqual({ dependencies: [], external: [] });
		expect(JSON.stringify(r)).not.toContain(hidden.id);
	});

	it("gives the same answer from both ends of each relation: inside, across projects, hidden, deleted and unrelated", async () => {
		const { ctx, ana, bob, ws, mk, project } = await setup();
		const other = async (
			key: string,
			visibility: "workspace" | "restricted" = "workspace",
		) => {
			const p = await seedProject(ctx, { workspaceId: ws.id, key, visibility });
			const statusId = expectDefined(p.statuses[0]).id;
			return () => seedTask(ctx, { projectId: p.project.id, statusId });
		};
		const [a, b, c, gone] = [await mk(), await mk(), await mk(), await mk()];
		const web = await other("WEB");
		const [w1, w2] = [await web(), await web()];
		const sec = await other("SEC", "restricted");
		const s1 = await sec();
		const oth = await other("OTH");
		const [o1, o2] = [await oth(), await oth()];
		await ctx.db
			.update(tasks)
			.set({ deletedAt: ctx.now() })
			.where(eq(tasks.id, gone.id));
		// Written in the order of their ids, which is the order the answer keeps.
		const links: [string, string, string, string?][] = [
			["r01", a.id, b.id],
			["r02", b.id, c.id],
			["r03", c.id, a.id, "relates"],
			["r04", a.id, gone.id],
			["r05", a.id, w1.id],
			["r06", a.id, w2.id],
			["r07", w1.id, b.id],
			["r08", c.id, s1.id],
			["r09", s1.id, a.id],
			["r10", o1.id, o2.id],
			["r11", o1.id, w1.id],
			["r12", b.id, w1.id, "duplicates"],
			["r13", w2.id, c.id],
		];
		for (const [id, from, to, type = "blocks"] of links)
			await ctx.db.insert(taskRelations).values({
				id,
				fromTaskId: from,
				toTaskId: to,
				type,
				createdBy: null,
				createdAt: ctx.now(),
			});
		const inside = [
			{ id: "r01", fromTaskId: a.id, toTaskId: b.id },
			{ id: "r02", fromTaskId: b.id, toTaskId: c.id },
		];
		// Bob cannot read SEC: its ends are neither shown nor counted.
		expect(await listDependencies(ctx, as(bob.id), project.id)).toEqual({
			dependencies: inside,
			external: [
				{ taskId: a.id, direction: "blocks", count: 2 },
				{ taskId: b.id, direction: "blockedBy", count: 1 },
				{ taskId: c.id, direction: "blockedBy", count: 1 },
			],
		});
		// Ana reads every project.
		expect(await listDependencies(ctx, as(ana.id), project.id)).toEqual({
			dependencies: inside,
			external: [
				{ taskId: a.id, direction: "blocks", count: 2 },
				{ taskId: b.id, direction: "blockedBy", count: 1 },
				{ taskId: c.id, direction: "blocks", count: 1 },
				{ taskId: a.id, direction: "blockedBy", count: 1 },
				{ taskId: c.id, direction: "blockedBy", count: 1 },
			],
		});
	});

	it("answers the same not_found as a missing project when the project is unreadable", async () => {
		const { ctx, bob, ws } = await setup();
		const secret = await seedProject(ctx, {
			workspaceId: ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		const stranger = await seedUser(ctx, { name: "Ext" });
		await seedMembership(ctx, { workspaceId: ws.id, userId: stranger.id });
		const e1 = await rejection(
			listDependencies(ctx, as(bob.id), secret.project.id),
		);
		const e2 = await rejection(listDependencies(ctx, as(bob.id), "no-such"));
		expect(e1?.code).toBe("not_found");
		expect(e1?.message).toBe(e2?.message);
	});
});
