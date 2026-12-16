import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { projectMembers, statuses, taskEvents, tasks } from "../db/schema";
import {
	expectDefined,
	seedMembership,
	seedProject,
	seedSetup,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { withInsertSpy } from "../testing/insertSpy";
import { recordEvents, recordTaskEvents, toTaskEventDTO } from "./events";
import {
	completedAtFor,
	createStatus,
	deleteStatus,
	listStatuses,
	moveStatus,
	updateStatus,
} from "./statuses";

const as = (userId: string): Actor => ({ kind: "user", userId, via: "web" });

async function setupProject() {
	const ctx = await createTestCtx();
	const { user: ana, workspace } = await seedSetup(ctx);
	const { project, statuses: sts } = await seedProject(ctx, {
		workspaceId: workspace.id,
		key: "PUL",
	});
	const byName = (name: string) =>
		expectDefined(
			sts.find((s) => s.name === name),
			name,
		);
	const rejection = (p: Promise<unknown>) =>
		p.then(
			() => null,
			(e: { code?: string; details?: Record<string, unknown> }) => e,
		);
	return { ctx, ana, ws: workspace.id, project, byName, rejection };
}

describe("completedAtFor", () => {
	it("keeps or sets the instant for done and canceled, clears it otherwise", () => {
		expect(completedAtFor("done", null, 10)).toBe(10);
		expect(completedAtFor("canceled", 5, 10)).toBe(5);
		expect(completedAtFor("started", 5, 10)).toBeNull();
		expect(completedAtFor("unstarted", null, 10)).toBeNull();
	});
});

describe("createStatus / listStatuses", () => {
	it("adds the status at the end of its own category, not after Done and Canceled", async () => {
		const { ctx, ana, project } = await setupProject();
		const before = (await listStatuses(ctx, as(ana.id), project.id)).map(
			(s) => s.category,
		);
		const started = await createStatus(ctx, as(ana.id), project.id, {
			name: "Bloqueado",
			category: "started",
			color: "red",
		});
		expect(started.taskCount).toBe(0);
		const unstarted = await createStatus(ctx, as(ana.id), project.id, {
			name: "Ideas",
			category: "unstarted",
			color: "gray",
		});
		const list = await listStatuses(ctx, as(ana.id), project.id);
		expect(list).toHaveLength(before.length + 2);
		const categories = list.map((s) => s.category);
		// The categories stay in their groups, in order.
		expect(categories).toEqual(
			[...categories].sort(
				(a, b) =>
					["unstarted", "started", "done", "canceled"].indexOf(a) -
					["unstarted", "started", "done", "canceled"].indexOf(b),
			),
		);
		const ids = list.map((s) => s.id);
		expect(ids.indexOf(unstarted.id)).toBe(categories.lastIndexOf("unstarted"));
		expect(ids.indexOf(started.id)).toBe(categories.lastIndexOf("started"));
	});

	it("places the status right after afterStatusId, or first with null", async () => {
		const { ctx, ana, project, byName } = await setupProject();
		const names = async () =>
			(await listStatuses(ctx, as(ana.id), project.id)).map((s) => s.name);
		// Between the two statuses in progress.
		await createStatus(ctx, as(ana.id), project.id, {
			name: "Bloqueado",
			category: "started",
			color: "red",
			afterStatusId: byName("En curso").id,
		});
		// Before the first status of the board.
		await createStatus(ctx, as(ana.id), project.id, {
			name: "Ideas",
			category: "unstarted",
			color: "gray",
			afterStatusId: null,
		});
		// Right after the last status of its group (the edge towards Done).
		await createStatus(ctx, as(ana.id), project.id, {
			name: "Ready to ship",
			category: "started",
			color: "blue",
			afterStatusId: byName("En revisión").id,
		});
		expect(await names()).toEqual([
			"Ideas",
			"Por hacer",
			"En curso",
			"Bloqueado",
			"En revisión",
			"Ready to ship",
			"Hecho",
			"Cancelado",
		]);
	});

	it("rejects an afterStatusId that would split or leave the category's group", async () => {
		const { ctx, ana, project, byName, rejection } = await setupProject();
		const tries = [
			// A started status between the done and the canceled ones: away from its group.
			{ category: "started", afterStatusId: byName("Hecho").id },
			// A done status first, before the not started one.
			{ category: "done", afterStatusId: null },
			// A canceled status between the two in progress: inside another group.
			{ category: "canceled", afterStatusId: byName("En curso").id },
		] as const;
		for (const [i, t] of tries.entries()) {
			const e = await rejection(
				createStatus(ctx, as(ana.id), project.id, {
					name: `Outside ${i}`,
					color: "blue",
					...t,
				}),
			);
			expect(e?.code).toBe("validation");
			expect(e?.details?.field).toBe("afterStatusId");
		}
		expect(await listStatuses(ctx, as(ana.id), project.id)).toHaveLength(5);
	});

	it("rejects an afterStatusId of another project", async () => {
		const { ctx, ana, ws, project, rejection } = await setupProject();
		const { statuses: others } = await seedProject(ctx, {
			workspaceId: ws,
			key: "OTR",
		});
		const e = await rejection(
			createStatus(ctx, as(ana.id), project.id, {
				name: "Foreign",
				category: "started",
				color: "blue",
				afterStatusId: expectDefined(others[1], "other").id,
			}),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("afterStatusId");
	});

	it("rejects a repeated name ignoring case, with field name", async () => {
		const { ctx, ana, project, rejection } = await setupProject();
		const e = await rejection(
			createStatus(ctx, as(ana.id), project.id, {
				name: " hecho ",
				category: "done",
				color: "green",
			}),
		);
		expect(e?.code).toBe("conflict");
		expect(e?.details?.field).toBe("name");
	});

	it("allows 30 statuses and rejects the 31st with validation", async () => {
		const { ctx, ana, project, rejection } = await setupProject();
		for (let i = 0; i < 25; i++)
			await createStatus(ctx, as(ana.id), project.id, {
				name: `Extra ${i}`,
				category: "started",
				color: "blue",
			});
		expect(await listStatuses(ctx, as(ana.id), project.id)).toHaveLength(30);
		const e = await rejection(
			createStatus(ctx, as(ana.id), project.id, {
				name: "One more",
				category: "started",
				color: "blue",
			}),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details?.limit).toBe(30);
	});

	it("an archived project refuses edits with conflict", async () => {
		const { ctx, ana, project, rejection } = await setupProject();
		const { projects } = await import("../db/schema");
		await ctx.db
			.update(projects)
			.set({ archivedAt: 1 })
			.where(eq(projects.id, project.id));
		const e = await rejection(
			createStatus(ctx, as(ana.id), project.id, {
				name: "X",
				category: "started",
				color: "blue",
			}),
		);
		expect(e?.code).toBe("conflict");
		expect(await listStatuses(ctx, as(ana.id), project.id)).toHaveLength(5);
	});

	it("a guest with a grant can list but not create; a stranger gets not_found", async () => {
		const { ctx, ws, project, rejection } = await setupProject();
		const guest = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws,
			userId: guest.id,
			role: "guest",
		});
		await ctx.db
			.insert(projectMembers)
			.values({ projectId: project.id, userId: guest.id, createdAt: 1 });
		expect(await listStatuses(ctx, as(guest.id), project.id)).toHaveLength(5);
		const e = await rejection(
			createStatus(ctx, as(guest.id), project.id, {
				name: "X",
				category: "started",
				color: "blue",
			}),
		);
		expect(e?.code).toBe("forbidden");
		const stranger = await seedUser(ctx);
		expect(
			(await rejection(listStatuses(ctx, as(stranger.id), project.id)))?.code,
		).toBe("not_found");
		expect(
			(
				await rejection(
					createStatus(ctx, as(stranger.id), project.id, {
						name: "X",
						category: "started",
						color: "blue",
					}),
				)
			)?.code,
		).toBe("not_found");
	});
});

describe("updateStatus", () => {
	it("renames and recolors; name must stay unique", async () => {
		const { ctx, ana, byName, rejection } = await setupProject();
		const s = await updateStatus(ctx, as(ana.id), byName("En curso").id, {
			name: "Trabajando",
			color: "blue",
		});
		expect(s.name).toBe("Trabajando");
		expect(s.color).toBe("blue");
		const e = await rejection(
			updateStatus(ctx, as(ana.id), byName("En curso").id, { name: "HECHO" }),
		);
		expect(e?.details?.field).toBe("name");
		// keeping its own name (other case) is fine
		await updateStatus(ctx, as(ana.id), byName("En curso").id, {
			name: "trabajando",
		});
	});

	it("recategorizing the last status of its category is a conflict", async () => {
		const { ctx, ana, byName, rejection } = await setupProject();
		const e = await rejection(
			updateStatus(ctx, as(ana.id), byName("Cancelado").id, {
				category: "started",
			}),
		);
		expect(e?.code).toBe("conflict");
		expect(e?.details?.category).toBe("canceled");
	});

	it("recategorizing to done sets completedAt on its tasks, back to started clears it, no events", async () => {
		const { ctx, ana, project, byName } = await setupProject();
		const review = byName("En revisión");
		const t = await seedTask(ctx, {
			projectId: project.id,
			statusId: review.id,
		});
		ctx.advance(1000);
		const now = ctx.now();
		const s = await updateStatus(ctx, as(ana.id), review.id, {
			category: "done",
		});
		expect(s.category).toBe("done");
		expect(s.taskCount).toBe(1);
		const [done] = await ctx.db.select().from(tasks).where(eq(tasks.id, t.id));
		expect(done?.completedAt).toBe(now);
		ctx.advance(1000);
		await updateStatus(ctx, as(ana.id), review.id, { category: "canceled" });
		const [kept] = await ctx.db.select().from(tasks).where(eq(tasks.id, t.id));
		expect(kept?.completedAt).toBe(now);
		await updateStatus(ctx, as(ana.id), review.id, { category: "started" });
		const [back] = await ctx.db.select().from(tasks).where(eq(tasks.id, t.id));
		expect(back?.completedAt).toBeNull();
		expect(await ctx.db.select().from(taskEvents)).toHaveLength(0);
	});

	it("an unknown status is not_found", async () => {
		const { ctx, ana, rejection } = await setupProject();
		expect(
			(await rejection(updateStatus(ctx, as(ana.id), "nope", { name: "X" })))
				?.code,
		).toBe("not_found");
	});
});

describe("moveStatus", () => {
	it("afterStatusId null puts it first; otherwise right after the given one", async () => {
		const { ctx, ana, project, byName } = await setupProject();
		const done = byName("Hecho");
		await moveStatus(ctx, as(ana.id), done.id, { afterStatusId: null });
		let order = (await listStatuses(ctx, as(ana.id), project.id)).map(
			(s) => s.name,
		);
		expect(order[0]).toBe("Hecho");
		await moveStatus(ctx, as(ana.id), done.id, {
			afterStatusId: byName("En curso").id,
		});
		order = (await listStatuses(ctx, as(ana.id), project.id)).map(
			(s) => s.name,
		);
		expect(order).toEqual([
			"Por hacer",
			"En curso",
			"Hecho",
			"En revisión",
			"Cancelado",
		]);
		await moveStatus(ctx, as(ana.id), done.id, {
			afterStatusId: byName("Cancelado").id,
		});
		order = (await listStatuses(ctx, as(ana.id), project.id)).map(
			(s) => s.name,
		);
		expect(order.at(-1)).toBe("Hecho");
	});

	it("rejects a reference from another project", async () => {
		const { ctx, ana, ws, byName, rejection } = await setupProject();
		const other = await seedProject(ctx, { workspaceId: ws, key: "OTR" });
		const e = await rejection(
			moveStatus(ctx, as(ana.id), byName("Hecho").id, {
				afterStatusId: expectDefined(other.statuses[0]).id,
			}),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("afterStatusId");
	});
});

describe("deleteStatus", () => {
	it("moves live and soft-deleted tasks, keeps ranks, sets completedAt, records one status event per task, soft-deleted included", async () => {
		const { ctx, ana, project, byName } = await setupProject();
		const inProgress = byName("En curso");
		const done = byName("Hecho");
		const a = await seedTask(ctx, {
			projectId: project.id,
			statusId: inProgress.id,
		});
		const b = await seedTask(ctx, {
			projectId: project.id,
			statusId: inProgress.id,
		});
		const gone = await seedTask(ctx, {
			projectId: project.id,
			statusId: inProgress.id,
			deletedAt: 1,
		});
		ctx.advance(5000);
		const now = ctx.now();
		await deleteStatus(ctx, as(ana.id), inProgress.id, {
			replacementStatusId: done.id,
		});
		const rows = await ctx.db.select().from(tasks);
		expect(rows).toHaveLength(3);
		for (const r of rows) {
			expect(r.statusId).toBe(done.id);
			expect(r.completedAt).toBe(now);
		}
		const ranks = new Map(rows.map((r) => [r.id, r.rank]));
		expect(ranks.get(a.id)).toBe(a.rank);
		expect(ranks.get(gone.id)).toBe(gone.rank);
		const events = (await ctx.db.select().from(taskEvents)).map(toTaskEventDTO);
		expect(events.map((e) => e.taskId).sort()).toEqual(
			[a.id, b.id, gone.id].sort(),
		);
		for (const e of events) {
			expect(e.kind).toBe("status");
			expect(e.data).toEqual({
				from: inProgress.id,
				to: done.id,
				fromName: "En curso",
				toName: "Hecho",
			});
			expect(e.actorId).toBe(ana.id);
			expect(e.via).toBe("web");
			expect(e.createdAt).toBe(now);
		}
		const list = await listStatuses(ctx, as(ana.id), project.id);
		expect(list.find((s) => s.id === inProgress.id)).toBeUndefined();
		expect(list.find((s) => s.id === done.id)?.taskCount).toBe(2);
	});

	it("moving to a non-closing status clears completedAt", async () => {
		const { ctx, ana, project, byName } = await setupProject();
		const t = await seedTask(ctx, {
			projectId: project.id,
			statusId: byName("En revisión").id,
			completedAt: 9,
		});
		await deleteStatus(ctx, as(ana.id), byName("En revisión").id, {
			replacementStatusId: byName("En curso").id,
		});
		const [row] = await ctx.db.select().from(tasks).where(eq(tasks.id, t.id));
		expect(row?.completedAt).toBeNull();
	});

	it("the only status of a category cannot be deleted", async () => {
		const { ctx, ana, byName, rejection } = await setupProject();
		const e = await rejection(
			deleteStatus(ctx, as(ana.id), byName("Hecho").id, {
				replacementStatusId: byName("Cancelado").id,
			}),
		);
		expect(e?.code).toBe("conflict");
		expect(e?.details?.category).toBe("done");
	});

	it("requires a replacement from the same project and different", async () => {
		const { ctx, ana, ws, byName, rejection } = await setupProject();
		const other = await seedProject(ctx, { workspaceId: ws, key: "OTR" });
		for (const replacementStatusId of [
			byName("En revisión").id,
			expectDefined(other.statuses[0]).id,
			"nope",
		]) {
			const e = await rejection(
				deleteStatus(ctx, as(ana.id), byName("En revisión").id, {
					replacementStatusId,
				}),
			);
			expect(e?.code).toBe("validation");
			expect(e?.details?.field).toBe("replacementStatusId");
		}
	});

	it("a failed delete leaves tasks and status untouched", async () => {
		const { ctx, ana, project, byName, rejection } = await setupProject();
		const t = await seedTask(ctx, {
			projectId: project.id,
			statusId: byName("Hecho").id,
		});
		await rejection(
			deleteStatus(ctx, as(ana.id), byName("Hecho").id, {
				replacementStatusId: byName("Cancelado").id,
			}),
		);
		const [row] = await ctx.db.select().from(tasks).where(eq(tasks.id, t.id));
		expect(row?.statusId).toBe(byName("Hecho").id);
	});
});

describe("recordEvents", () => {
	it("writes system events with null actor and via system, and returns nothing for none", async () => {
		const { ctx, project, byName } = await setupProject();
		const t = await seedTask(ctx, {
			projectId: project.id,
			statusId: byName("Hecho").id,
		});
		await ctx.db.transaction(async (tx) => {
			await recordEvents(ctx, tx, { kind: "system" }, t.id, []);
			await recordEvents(ctx, tx, { kind: "system" }, t.id, [
				{ kind: "title", data: { from: "a", to: "b" } },
				{ kind: "restored", data: {} },
			]);
		});
		const rows = (await ctx.db.select().from(taskEvents)).map(toTaskEventDTO);
		expect(rows).toHaveLength(2);
		expect(rows.every((r) => r.actorId === null && r.via === "system")).toBe(
			true,
		);
		expect(rows.find((r) => r.kind === "title")?.data).toEqual({
			from: "a",
			to: "b",
		});
	});
});

describe("recordTaskEvents (bulk)", () => {
	it("inserts many tasks' events in chunks of at most 500 rows", async () => {
		const { ctx, project, byName } = await setupProject();
		const ids: string[] = [];
		for (let i = 0; i < 3; i++)
			ids.push(
				(
					await seedTask(ctx, {
						projectId: project.id,
						statusId: byName("Hecho").id,
					})
				).id,
			);
		const sizes: number[] = [];
		await ctx.db.transaction(async (tx) => {
			const spy = new Proxy(tx, {
				get(target, prop, receiver) {
					if (prop !== "insert") return Reflect.get(target, prop, receiver);
					return (table: Parameters<typeof tx.insert>[0]) => {
						const q = tx.insert(table);
						return {
							values: (rows: unknown[]) => {
								sizes.push(rows.length);
								return q.values(rows as never);
							},
						};
					};
				},
			});
			const entries = Array.from({ length: 1200 }, (_, i) => ({
				taskId: ids[i % 3] ?? "",
				events: [{ kind: "restored" as const, data: {} }],
			}));
			await recordTaskEvents(ctx, spy, { kind: "system" }, entries);
		});
		expect(sizes).toEqual([500, 500, 200]);
		expect(await ctx.db.select().from(taskEvents)).toHaveLength(1200);
	});

	it("records the actor's surface: api and mcp", async () => {
		const { ctx, ana, project, byName } = await setupProject();
		const t = await seedTask(ctx, {
			projectId: project.id,
			statusId: byName("Hecho").id,
		});
		for (const via of ["api", "mcp"] as const)
			await ctx.db.transaction((tx) =>
				recordEvents(ctx, tx, { kind: "user", userId: ana.id, via }, t.id, [
					{ kind: "restored", data: {} },
				]),
			);
		const rows = await ctx.db.select().from(taskEvents);
		expect(rows.map((r) => r.via).sort()).toEqual(["api", "mcp"]);
	});
});

describe("deleteStatus with many tasks", () => {
	it("moves 1,200 live tasks with one event each", async () => {
		const { ctx, ana, project, byName } = await setupProject();
		const from = byName("En curso");
		const { generateNKeysBetween } = await import("@ocicat/shared");
		const ranks = generateNKeysBetween(null, null, 1200);
		await ctx.db.insert(tasks).values(
			ranks.map((rank, i) => ({
				id: `t${i}`,
				projectId: project.id,
				number: i + 1,
				title: "t",
				searchText: "t",
				description: "",
				statusId: from.id,
				priority: "none",
				rank,
				createdAt: 1,
				updatedAt: 1,
			})),
		);
		await deleteStatus(ctx, as(ana.id), from.id, {
			replacementStatusId: byName("Hecho").id,
		});
		expect(await ctx.db.select().from(taskEvents)).toHaveLength(1200);
	});

	async function seedMany(n: number) {
		const s = await setupProject();
		const from = s.byName("En curso");
		const { generateNKeysBetween } = await import("@ocicat/shared");
		const ranks = generateNKeysBetween(null, null, n);
		for (let i = 0; i < n; i += 100)
			await s.ctx.db.insert(tasks).values(
				ranks.slice(i, i + 100).map((rank, j) => ({
					id: `t${i + j}`,
					projectId: s.project.id,
					number: i + j + 1,
					title: "t",
					searchText: "t",
					description: "",
					statusId: from.id,
					priority: "none",
					rank,
					createdAt: 1,
					updatedAt: 1,
				})),
			);
		return { ...s, from };
	}

	it("writes the history through deleteStatus in inserts of at most 500 rows, never one per task", async () => {
		const { ctx, ana, from, byName } = await seedMany(1200);
		const sizes: number[] = [];
		const spied = withInsertSpy(ctx, (table, rows) => {
			if (table === taskEvents) sizes.push(rows.length);
		});
		await deleteStatus(spied, as(ana.id), from.id, {
			replacementStatusId: byName("Hecho").id,
		});
		expect(sizes).toEqual([500, 500, 200]);
	});

	it("a status with no live tasks writes no history", async () => {
		const { ctx, ana, byName } = await setupProject();
		let inserts = 0;
		const spied = withInsertSpy(ctx, (table) => {
			if (table === taskEvents) inserts++;
		});
		await deleteStatus(spied, as(ana.id), byName("En curso").id, {
			replacementStatusId: byName("Hecho").id,
		});
		expect(inserts).toBe(0);
		expect(await ctx.db.select().from(taskEvents)).toHaveLength(0);
	});

	it("a failure in a later chunk rolls back the earlier chunks and the change", async () => {
		const { ctx, ana, from, byName } = await seedMany(1200);
		let chunks = 0;
		const spied = withInsertSpy(ctx, (table) => {
			if (table === taskEvents && ++chunks === 2) throw new Error("boom");
		});
		await expect(
			deleteStatus(spied, as(ana.id), from.id, {
				replacementStatusId: byName("Hecho").id,
			}),
		).rejects.toThrow("boom");
		expect(chunks).toBe(2);
		expect(await ctx.db.select().from(taskEvents)).toHaveLength(0);
		expect(
			await ctx.db.select().from(statuses).where(eq(statuses.id, from.id)),
		).toHaveLength(1);
		const moved = await ctx.db
			.select({ id: tasks.id })
			.from(tasks)
			.where(eq(tasks.statusId, from.id));
		expect(moved).toHaveLength(1200);
	});
});

describe("guards on existing statuses", () => {
	it("archived project: update, move and delete are conflicts", async () => {
		const { ctx, ana, project, byName, rejection } = await setupProject();
		const { projects } = await import("../db/schema");
		await ctx.db
			.update(projects)
			.set({ archivedAt: 1 })
			.where(eq(projects.id, project.id));
		const s = byName("En revisión");
		// One at a time: no refusal is left without a handler while an earlier one is awaited.
		for (const call of [
			() => updateStatus(ctx, as(ana.id), s.id, { name: "X" }),
			() => moveStatus(ctx, as(ana.id), s.id, { afterStatusId: null }),
			() =>
				deleteStatus(ctx, as(ana.id), s.id, {
					replacementStatusId: byName("En curso").id,
				}),
		])
			expect((await rejection(call()))?.code).toBe("conflict");
	});

	it("guest with a grant is forbidden; outsider gets not_found with a real id", async () => {
		const { ctx, ws, project, byName, rejection } = await setupProject();
		const guest = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws,
			userId: guest.id,
			role: "guest",
		});
		await ctx.db
			.insert(projectMembers)
			.values({ projectId: project.id, userId: guest.id, createdAt: 1 });
		const outsider = await seedUser(ctx);
		const s = byName("En revisión");
		const calls = (who: string) => [
			updateStatus(ctx, as(who), s.id, { name: "X" }),
			moveStatus(ctx, as(who), s.id, { afterStatusId: null }),
			deleteStatus(ctx, as(who), s.id, {
				replacementStatusId: byName("En curso").id,
			}),
		];
		// The calls start at once: each one's rejection is caught as it starts.
		const codes = async (who: string) =>
			(await Promise.all(calls(who).map((c) => rejection(c)))).map(
				(e) => e?.code,
			);
		expect(await codes(guest.id)).toEqual([
			"forbidden",
			"forbidden",
			"forbidden",
		]);
		expect(await codes(outsider.id)).toEqual([
			"not_found",
			"not_found",
			"not_found",
		]);
	});
});

describe("move and recategorize edge cases", () => {
	it("moving after itself is a no-op; repeated moves into one gap keep positions unique", async () => {
		const { ctx, ana, project, byName } = await setupProject();
		const before = await listStatuses(ctx, as(ana.id), project.id);
		const done = byName("Hecho");
		await moveStatus(ctx, as(ana.id), done.id, { afterStatusId: done.id });
		expect(await listStatuses(ctx, as(ana.id), project.id)).toEqual(before);
		const anchor = byName("Por hacer").id;
		await moveStatus(ctx, as(ana.id), byName("Cancelado").id, {
			afterStatusId: anchor,
		});
		await moveStatus(ctx, as(ana.id), byName("En revisión").id, {
			afterStatusId: anchor,
		});
		const list = await listStatuses(ctx, as(ana.id), project.id);
		expect(list.map((s) => s.name)).toEqual([
			"Por hacer",
			"En revisión",
			"Cancelado",
			"En curso",
			"Hecho",
		]);
		expect(new Set(list.map((s) => s.position)).size).toBe(5);
	});

	it("recategorizing a status that is not the last of its category works and syncs completedAt", async () => {
		const { ctx, ana, project, byName } = await setupProject();
		const t = await seedTask(ctx, {
			projectId: project.id,
			statusId: byName("En curso").id,
		});
		ctx.advance(10);
		const now = ctx.now();
		const s = await updateStatus(ctx, as(ana.id), byName("En curso").id, {
			category: "done",
		});
		expect(s.category).toBe("done");
		const [row] = await ctx.db.select().from(tasks).where(eq(tasks.id, t.id));
		expect(row?.completedAt).toBe(now);
	});
});
