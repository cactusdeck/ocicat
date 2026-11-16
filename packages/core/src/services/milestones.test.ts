import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { projectMembers, tasks } from "../db/schema";
import {
	seedMembership,
	seedMilestone,
	seedProject,
	seedTask,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import {
	createMilestone,
	deleteMilestone,
	getMilestone,
	listMilestones,
	updateMilestone,
} from "./milestones";

async function setup() {
	const s = await setupTasks();
	const guest = await seedUser(s.ctx, { name: "Gus" });
	await seedMembership(s.ctx, {
		workspaceId: s.ws.id,
		userId: guest.id,
		role: "guest",
	});
	await s.ctx.db
		.insert(projectMembers)
		.values({ projectId: s.project.id, userId: guest.id, createdAt: 1 });
	const stranger = await seedUser(s.ctx, { name: "Sam" });
	return {
		...s,
		admin: as(s.ana.id),
		member: as(s.bob.id),
		guest: as(guest.id),
		stranger: as(stranger.id),
	};
}

describe("milestone CRUD", () => {
	it("lets a member and an admin create, read, edit, close and delete", async () => {
		const s = await setup();
		for (const actor of [s.member, s.admin]) {
			const m = await createMilestone(s.ctx, actor, s.ws.id, {
				name: `Hito de ${actor === s.admin ? "admin" : "miembro"}`,
				description: "Para la beta",
				targetDate: "2026-12-31",
			});
			expect(m).toMatchObject({
				workspaceId: s.ws.id,
				description: "Para la beta",
				targetDate: "2026-12-31",
				closedAt: null,
			});
			expect(m.progress.percent).toBe(0);
			expect(await getMilestone(s.ctx, actor, m.id)).toEqual(m);
			const edited = await updateMilestone(s.ctx, actor, m.id, {
				name: "Renombrado",
				targetDate: null,
			});
			expect(edited).toMatchObject({ name: "Renombrado", targetDate: null });
			const closed = await updateMilestone(s.ctx, actor, m.id, {
				closed: true,
			});
			expect(closed.closedAt).toBe(s.ctx.now());
			const reopened = await updateMilestone(s.ctx, actor, m.id, {
				closed: false,
			});
			expect(reopened.closedAt).toBeNull();
			await deleteMilestone(s.ctx, actor, m.id);
			expect((await rejection(getMilestone(s.ctx, actor, m.id)))?.code).toBe(
				"not_found",
			);
		}
	});

	it("resolves the workspace by slug as well", async () => {
		const s = await setup();
		await createMilestone(s.ctx, s.admin, s.ws.slug, { name: "Por slug" });
		expect(await listMilestones(s.ctx, s.admin, s.ws.slug, {})).toHaveLength(1);
	});

	it("lists open milestones by default, all on request, by date then name", async () => {
		const s = await setup();
		await createMilestone(s.ctx, s.admin, s.ws.id, {
			name: "B",
			targetDate: "2026-12-01",
		});
		await createMilestone(s.ctx, s.admin, s.ws.id, { name: "Sin fecha" });
		await createMilestone(s.ctx, s.admin, s.ws.id, {
			name: "A",
			targetDate: "2026-11-20",
		});
		const done = await createMilestone(s.ctx, s.admin, s.ws.id, {
			name: "Hecho",
			targetDate: "2026-10-01",
		});
		await updateMilestone(s.ctx, s.admin, done.id, { closed: true });
		const names = async (include?: "open" | "all") =>
			(await listMilestones(s.ctx, s.admin, s.ws.id, { include })).map(
				(m) => m.name,
			);
		expect(await names()).toEqual(["A", "B", "Sin fecha"]);
		expect(await names("all")).toEqual(["Hecho", "A", "B", "Sin fecha"]);
	});

	it("rejects a duplicate name without caring for case or accents, also when editing", async () => {
		const s = await setup();
		await createMilestone(s.ctx, s.admin, s.ws.id, { name: "Versión 1" });
		const err = await rejection(
			createMilestone(s.ctx, s.member, s.ws.id, { name: "  version 1 " }),
		);
		expect(err?.code).toBe("conflict");
		const other = await createMilestone(s.ctx, s.admin, s.ws.id, {
			name: "Otro",
		});
		expect(
			(
				await rejection(
					updateMilestone(s.ctx, s.admin, other.id, { name: "VERSIÓN 1" }),
				)
			)?.code,
		).toBe("conflict");
		// Its own name, only recased, is fine.
		await updateMilestone(s.ctx, s.admin, other.id, { name: "OTRO" });
		// Another workspace may reuse the name.
		const ws2 = await seedWorkspace(s.ctx);
		const ana2 = as(s.ana.id);
		await seedMembership(s.ctx, {
			workspaceId: ws2.id,
			userId: s.ana.id,
			role: "admin",
		});
		await createMilestone(s.ctx, ana2, ws2.id, { name: "Versión 1" });
	});

	it("keeps a closed milestone's name taken", async () => {
		const s = await setup();
		const m = await createMilestone(s.ctx, s.admin, s.ws.id, { name: "Viejo" });
		await updateMilestone(s.ctx, s.admin, m.id, { closed: true });
		expect(
			(
				await rejection(
					createMilestone(s.ctx, s.admin, s.ws.id, { name: "viejo" }),
				)
			)?.code,
		).toBe("conflict");
	});

	it("allows at most 200 open milestones, closed ones not counting", async () => {
		const s = await setup();
		for (let i = 0; i < 200; i++)
			await seedMilestone(s.ctx, { workspaceId: s.ws.id, name: `M${i}` });
		const err = await rejection(
			createMilestone(s.ctx, s.admin, s.ws.id, { name: "Uno más" }),
		);
		expect(err?.code).toBe("conflict");
		expect(err?.details?.limit).toBe(200);
		const [first] = await listMilestones(s.ctx, s.admin, s.ws.id, {});
		if (!first) throw new Error("none");
		await updateMilestone(s.ctx, s.admin, first.id, { closed: true });
		const added = await createMilestone(s.ctx, s.admin, s.ws.id, {
			name: "Uno más",
		});
		// Reopening also needs room.
		expect(
			(
				await rejection(
					updateMilestone(s.ctx, s.admin, first.id, { closed: false }),
				)
			)?.code,
		).toBe("conflict");
		expect(added.name).toBe("Uno más");
	});

	it("rejects an impossible date and an empty edit with validation", async () => {
		const s = await setup();
		expect(
			(
				await rejection(
					createMilestone(s.ctx, s.admin, s.ws.id, {
						name: "X",
						targetDate: "2026-02-30",
					}),
				)
			)?.code,
		).toBe("validation");
		const m = await createMilestone(s.ctx, s.admin, s.ws.id, { name: "Y" });
		expect(
			(await rejection(updateMilestone(s.ctx, s.admin, m.id, {})))?.code,
		).toBe("validation");
	});

	it("leaves the tasks without milestone when it is deleted, with no task events", async () => {
		const s = await setup();
		const m = await createMilestone(s.ctx, s.admin, s.ws.id, { name: "Se va" });
		const t = await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status("Por hacer").id,
			milestoneId: m.id,
		});
		const before = s.ctx.published.length;
		await deleteMilestone(s.ctx, s.admin, m.id);
		const [row] = await s.ctx.db.select().from(tasks).where(eq(tasks.id, t.id));
		expect(row?.milestoneId).toBeNull();
		const events = s.ctx.published.slice(before).map((p) => p.event.type);
		expect(events).toEqual(["milestones"]);
	});
});

describe("who sees milestones", () => {
	it("answers not_found to a guest on every route, and to a stranger", async () => {
		const s = await setup();
		const m = await createMilestone(s.ctx, s.admin, s.ws.id, {
			name: "Secreto",
		});
		for (const who of [s.guest, s.stranger]) {
			const codes = await Promise.all([
				rejection(listMilestones(s.ctx, who, s.ws.id, {})),
				rejection(getMilestone(s.ctx, who, m.id)),
				rejection(createMilestone(s.ctx, who, s.ws.id, { name: "Nuevo" })),
				rejection(updateMilestone(s.ctx, who, m.id, { name: "Nuevo" })),
				rejection(deleteMilestone(s.ctx, who, m.id)),
			]);
			expect(codes.map((e) => e?.code)).toEqual(Array(5).fill("not_found"));
		}
		// The guest cannot tell a real id from an invented one.
		expect(
			(await rejection(getMilestone(s.ctx, s.guest, "nope")))?.message,
		).toBe((await rejection(getMilestone(s.ctx, s.guest, m.id)))?.message);
	});

	it("lets a read token read milestones but not change them", async () => {
		const s = await setup();
		const m = await createMilestone(s.ctx, s.admin, s.ws.id, {
			name: "Lectura",
		});
		const reader = {
			...s.admin,
			via: "api" as const,
			token: {
				id: "t1",
				workspaceId: s.ws.id,
				scope: "read" as const,
				projectIds: null,
				clientName: null,
			},
		};
		expect((await getMilestone(s.ctx, reader, m.id)).name).toBe("Lectura");
		expect(
			(await rejection(updateMilestone(s.ctx, reader, m.id, { name: "Z" })))
				?.code,
		).toBe("forbidden");
	});
});

describe("milestone progress", () => {
	it("counts only the tasks the person can read", async () => {
		const s = await setup();
		const secret = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		const m = await createMilestone(s.ctx, s.admin, s.ws.id, { name: "Mixto" });
		await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status("Hecho").id,
			milestoneId: m.id,
			estimate: 3,
		});
		await seedTask(s.ctx, {
			projectId: secret.project.id,
			statusId: secret.statuses[0]?.id ?? "",
			milestoneId: m.id,
		});
		expect((await getMilestone(s.ctx, s.admin, m.id)).progress.tasks).toEqual({
			unstarted: 1,
			started: 0,
			done: 1,
			canceled: 0,
		});
		// Bob is a member, but not of the restricted project.
		const seen = await getMilestone(s.ctx, s.member, m.id);
		expect(seen.progress.tasks).toEqual({
			unstarted: 0,
			started: 0,
			done: 1,
			canceled: 0,
		});
		expect(seen.progress.points.done).toBe(3);
		expect(seen.progress.percent).toBe(100);
	});

	it("lets a token limited to one project see only that project's tasks", async () => {
		const s = await setup();
		const other = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OTR",
		});
		const m = await createMilestone(s.ctx, s.admin, s.ws.id, { name: "Dos" });
		await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status("Hecho").id,
			milestoneId: m.id,
		});
		await seedTask(s.ctx, {
			projectId: other.project.id,
			statusId: other.statuses[0]?.id ?? "",
			milestoneId: m.id,
		});
		const limited = {
			...s.admin,
			via: "api" as const,
			token: {
				id: "t2",
				workspaceId: s.ws.id,
				scope: "write" as const,
				projectIds: [s.project.id],
				clientName: null,
			},
		};
		const got = await getMilestone(s.ctx, limited, m.id);
		expect(got.progress.tasks).toEqual({
			unstarted: 0,
			started: 0,
			done: 1,
			canceled: 0,
		});
		const [listed] = await listMilestones(s.ctx, limited, s.ws.id, {});
		expect(listed?.progress).toEqual(got.progress);
	});

	it("lists each milestone with its own progress", async () => {
		const s = await setup();
		const a = await createMilestone(s.ctx, s.admin, s.ws.id, { name: "A" });
		const b = await createMilestone(s.ctx, s.admin, s.ws.id, { name: "B" });
		await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status("Hecho").id,
			milestoneId: a.id,
		});
		await seedTask(s.ctx, {
			projectId: s.project.id,
			statusId: s.status("Por hacer").id,
			milestoneId: b.id,
		});
		const list = await listMilestones(s.ctx, s.admin, s.ws.id, {});
		expect(list.map((m) => [m.name, m.progress.percent])).toEqual([
			["A", 100],
			["B", 0],
		]);
	});
});

describe("milestone live events", () => {
	it("announces a milestones group event per change, after the commit, and nothing on failure", async () => {
		const s = await setup();
		s.ctx.published.length = 0;
		const m = await createMilestone(s.ctx, s.admin, s.ws.id, {
			name: "En vivo",
		});
		await updateMilestone(s.ctx, s.admin, m.id, { name: "En vivo 2" });
		await deleteMilestone(s.ctx, s.admin, m.id);
		const events = s.ctx.published.map((p) => p.event);
		expect(events.map((e) => e.type)).toEqual([
			"milestones",
			"milestones",
			"milestones",
		]);
		expect(events[0]).toMatchObject({
			workspaceId: s.ws.id,
			projectId: null,
			actorId: s.ana.id,
		});
		s.ctx.published.length = 0;
		await rejection(createMilestone(s.ctx, s.admin, s.ws.id, { name: "" }));
		await rejection(updateMilestone(s.ctx, s.guest, "nope", { name: "X" }));
		expect(s.ctx.published).toEqual([]);
	});

	it("does not announce an edit that changes nothing", async () => {
		const s = await setup();
		const m = await createMilestone(s.ctx, s.admin, s.ws.id, { name: "Igual" });
		s.ctx.published.length = 0;
		await updateMilestone(s.ctx, s.admin, m.id, { name: "Igual" });
		expect(s.ctx.published).toEqual([]);
	});
});
