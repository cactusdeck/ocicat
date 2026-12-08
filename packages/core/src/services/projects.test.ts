import { DEFAULT_STATUSES } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import {
	projectKeys,
	projectMembers,
	projects,
	projectTeams,
	statuses,
	users,
} from "../db/schema";
import {
	expectDefined,
	seedMembership,
	seedProject,
	seedSetup,
	seedTeam,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { withInsertSpy } from "../testing/insertSpy";
import {
	createProject,
	getProject,
	getProjectAccess,
	listProjects,
	loadProjectFor,
	resolveProject,
	setProjectAccess,
	setProjectArchived,
	updateProject,
} from "./projects";

const as = (userId: string): Actor => ({ kind: "user", userId, via: "web" });

async function setupWs() {
	const ctx = await createTestCtx();
	const { user: ana, workspace } = await seedSetup(ctx);
	const ws = workspace.id;
	const add = async (
		role: string,
		overrides: Partial<typeof users.$inferInsert> = {},
	) => {
		const u = await seedUser(ctx, overrides);
		await seedMembership(ctx, { workspaceId: ws, userId: u.id, role });
		return u;
	};
	const code = (p: Promise<unknown>) =>
		p.then(
			() => null,
			(e: { code?: string }) => e.code ?? "other",
		);
	/** `projects.key` and `project_keys` must agree on the current key. */
	const keysAgree = async (projectId: string) => {
		const [p] = await ctx.db
			.select()
			.from(projects)
			.where(eq(projects.id, projectId));
		const rows = await ctx.db
			.select()
			.from(projectKeys)
			.where(eq(projectKeys.projectId, projectId));
		expect(rows.map((r) => r.key)).toContain(expectDefined(p).key);
		return rows.map((r) => r.key).sort();
	};
	return { ctx, ana, ws, add, code, keysAgree };
}

describe("createProject", () => {
	it("derives the key and creates the five statuses in the creator's language", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const p = await createProject(ctx, as(ana.id), ws, { name: "Pulso" });
		expect(p.key).toBe("PUL");
		expect(p.visibility).toBe("workspace");
		expect(p.statuses.every((s) => s.taskCount === 0)).toBe(true);
		const en = await add("member", { locale: "en" });
		const e = await createProject(ctx, as(en.id), ws, { name: "English" });
		expect(e.statuses.map((s) => s.name)).toEqual(
			DEFAULT_STATUSES.en.map((s) => s.name),
		);
		const es = await add("member", { locale: "es" });
		const q = await createProject(ctx, as(es.id), ws, { name: "Other" });
		expect(q.statuses.map((s) => s.name)).toEqual(
			DEFAULT_STATUSES.es.map((s) => s.name),
		);
		const sys = await createProject(ctx, { kind: "system" }, ws, {
			name: "Sys",
		});
		expect(sys.statuses[0]?.name).toBe("To do");
	});

	it("numbers a repeated derived key and rejects a repeated explicit one with a suggestion", async () => {
		const { ctx, ana, ws, code } = await setupWs();
		await createProject(ctx, as(ana.id), ws, { name: "Pulso" });
		expect(
			(await createProject(ctx, as(ana.id), ws, { name: "Pulso" })).key,
		).toBe("PUL2");
		await expect(
			createProject(ctx, as(ana.id), ws, { name: "X", key: "pul" }),
		).rejects.toMatchObject({
			code: "conflict",
			details: { field: "key", suggestion: "PUL3" },
		});
		expect(
			await code(createProject(ctx, as(ana.id), ws, { name: "X", key: "PUL" })),
		).toBe("conflict");
	});

	it("the same key may exist in another workspace", async () => {
		const { ctx, ana, ws } = await setupWs();
		const other = await seedWorkspace(ctx);
		await seedMembership(ctx, {
			workspaceId: other.id,
			userId: ana.id,
			role: "admin",
		});
		await createProject(ctx, as(ana.id), ws, { name: "Pulso" });
		expect(
			(await createProject(ctx, as(ana.id), other.id, { name: "Pulso" })).key,
		).toBe("PUL");
	});

	it("guests cannot create; outsiders get not_found", async () => {
		const { ctx, ws, add, code } = await setupWs();
		const g = await add("guest");
		const out = await seedUser(ctx);
		expect(await code(createProject(ctx, as(g.id), ws, { name: "A" }))).toBe(
			"forbidden",
		);
		expect(await code(createProject(ctx, as(out.id), ws, { name: "A" }))).toBe(
			"not_found",
		);
	});

	it("adds a member who restricts a project without including themselves", async () => {
		const { ctx, ws, add } = await setupWs();
		const m = await add("member");
		const p = await createProject(ctx, as(m.id), ws, {
			name: "Secreto",
			visibility: "restricted",
		});
		expect((await getProjectAccess(ctx, as(m.id), p.id)).memberIds).toEqual([
			m.id,
		]);
		expect((await getProject(ctx, as(m.id), ws, p.id)).id).toBe(p.id);
	});

	it("does not add the creator when a team already lets them in, nor an admin", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const m = await add("member");
		const team = await seedTeam(ctx, { workspaceId: ws, memberIds: [m.id] });
		const viaTeam = await createProject(ctx, as(m.id), ws, {
			name: "Equipo",
			visibility: "restricted",
			teamIds: [team.id],
		});
		expect(
			(await getProjectAccess(ctx, as(m.id), viaTeam.id)).memberIds,
		).toEqual([]);
		const byAdmin = await createProject(ctx, as(ana.id), ws, {
			name: "Admin",
			visibility: "restricted",
		});
		expect(
			(await getProjectAccess(ctx, as(ana.id), byAdmin.id)).memberIds,
		).toEqual([]);
	});

	it("rejects teams of another workspace, and members that are not active in this one", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const other = await seedWorkspace(ctx);
		const foreign = await seedTeam(ctx, { workspaceId: other.id });
		const stranger = await seedUser(ctx);
		const off = await add("member", { disabledAt: 1 });
		await expect(
			createProject(ctx, as(ana.id), ws, { name: "A", teamIds: [foreign.id] }),
		).rejects.toMatchObject({
			code: "validation",
			details: { field: "teamIds" },
		});
		for (const id of [stranger.id, off.id])
			await expect(
				createProject(ctx, as(ana.id), ws, { name: "A", memberIds: [id] }),
			).rejects.toMatchObject({
				code: "validation",
				details: { field: "memberIds" },
			});
		expect(await ctx.db.select().from(projects)).toHaveLength(0);
	});

	it("stores the project, its key row and its statuses together", async () => {
		const { ctx, ana, ws, keysAgree } = await setupWs();
		const p = await createProject(ctx, as(ana.id), ws, { name: "Pulso" });
		expect(await keysAgree(p.id)).toEqual(["PUL"]);
		expect(
			await ctx.db.select().from(statuses).where(eq(statuses.projectId, p.id)),
		).toHaveLength(5);
	});
});

describe("resolveProject / updateProject", () => {
	it("keeps the old key resolving after a rename and reserves it", async () => {
		const { ctx, ana, ws, keysAgree } = await setupWs();
		const p = await createProject(ctx, as(ana.id), ws, { name: "Pulso" });
		const updated = await updateProject(ctx, as(ana.id), p.id, { key: "WEB" });
		expect(updated.key).toBe("WEB");
		expect((await resolveProject(ctx.db, ws, "pul")).id).toBe(p.id);
		expect((await resolveProject(ctx.db, ws, "WEB")).id).toBe(p.id);
		expect((await resolveProject(ctx.db, ws, p.id)).id).toBe(p.id);
		expect((await getProject(ctx, as(ana.id), ws, "PUL")).key).toBe("WEB");
		await expect(
			createProject(ctx, as(ana.id), ws, { name: "Other", key: "PUL" }),
		).rejects.toMatchObject({ code: "conflict" });
		expect(await keysAgree(p.id)).toEqual(["PUL", "WEB"]);
		// Going back to an old own key is fine.
		expect(
			(await updateProject(ctx, as(ana.id), p.id, { key: "PUL" })).key,
		).toBe("PUL");
		expect(await keysAgree(p.id)).toEqual(["PUL", "WEB"]);
	});

	it("a failed rename leaves key and history untouched", async () => {
		const { ctx, ana, ws, keysAgree } = await setupWs();
		const a = await createProject(ctx, as(ana.id), ws, { name: "Alfa" });
		const b = await createProject(ctx, as(ana.id), ws, { name: "Beta" });
		await expect(
			updateProject(ctx, as(ana.id), b.id, { key: a.key, name: "Nuevo" }),
		).rejects.toMatchObject({
			code: "conflict",
			details: { field: "key", suggestion: expect.stringMatching(/^ALF\d$/) },
		});
		expect(await keysAgree(b.id)).toEqual([b.key]);
		expect((await getProject(ctx, as(ana.id), ws, b.id)).name).toBe("Beta");
	});

	it.each(["sqlite", "postgres"] as const)(
		"a key taken between the check and the insert is a conflict, not a raw error (%s)",
		async (dialect) => {
			const ctx = await createTestCtx({ dialect });
			const { user: ana, workspace } = await seedSetup(ctx);
			const a = await createProject(ctx, as(ana.id), workspace.id, {
				name: "Alfa",
			});
			const b = await createProject(ctx, as(ana.id), workspace.id, {
				name: "Beta",
			});
			// Another writer took the key after the check: the insert collides.
			const racing = withInsertSpy(ctx, (table, row) => {
				if (table === projectKeys)
					(row as unknown as { key: string }).key = a.key;
			});
			await expect(
				updateProject(racing, as(ana.id), b.id, {
					key: "FRESH",
					name: "Other",
				}),
			).rejects.toMatchObject({
				code: "conflict",
				details: { field: "key", suggestion: expect.any(String) },
			});
			expect((await getProject(ctx, as(ana.id), workspace.id, b.id)).name).toBe(
				"Beta",
			);
		},
		30_000, // starting a PGlite takes seconds on a loaded machine
	);

	it("updates the other fields and rejects unknown refs", async () => {
		const { ctx, ana, ws, code } = await setupWs();
		const p = await createProject(ctx, as(ana.id), ws, { name: "Pulso" });
		const u = await updateProject(ctx, as(ana.id), p.id, {
			name: "Nuevo",
			color: "blue",
			icon: "rocket",
			description: "hello",
		});
		expect(u).toMatchObject({
			name: "Nuevo",
			color: "blue",
			icon: "rocket",
			description: "hello",
			key: "PUL",
		});
		expect(await code(resolveProject(ctx.db, ws, "NOPE"))).toBe("not_found");
		expect(await code(updateProject(ctx, as(ana.id), p.id, {}))).toBe(
			"validation",
		);
	});

	it("does not resolve a project through another workspace", async () => {
		const { ctx, ana, ws, code } = await setupWs();
		const other = await seedWorkspace(ctx);
		const p = await createProject(ctx, as(ana.id), ws, { name: "Pulso" });
		expect(await code(resolveProject(ctx.db, other.id, p.id))).toBe(
			"not_found",
		);
		expect(await code(resolveProject(ctx.db, other.id, "PUL"))).toBe(
			"not_found",
		);
	});
});

describe("hidden projects", () => {
	it("everything answers not_found to someone without access", async () => {
		const { ctx, ana, ws, add, code } = await setupWs();
		const m = await add("member");
		const g = await add("guest");
		const p = await createProject(ctx, as(ana.id), ws, {
			name: "Secreto",
			visibility: "restricted",
		});
		for (const who of [m, g]) {
			expect(await code(getProject(ctx, as(who.id), ws, p.id))).toBe(
				"not_found",
			);
			expect(await code(getProject(ctx, as(who.id), ws, "SEC"))).toBe(
				"not_found",
			);
			expect(
				await code(updateProject(ctx, as(who.id), p.id, { name: "x" })),
			).toBe("not_found");
			expect(await code(setProjectArchived(ctx, as(who.id), p.id, true))).toBe(
				"not_found",
			);
			expect(await code(getProjectAccess(ctx, as(who.id), p.id))).toBe(
				"not_found",
			);
			expect(
				await code(
					setProjectAccess(ctx, as(who.id), p.id, {
						visibility: "workspace",
						teamIds: [],
						memberIds: [],
					}),
				),
			).toBe("not_found");
			expect(await listProjects(ctx, as(who.id), ws)).toEqual([]);
		}
		expect(await code(getProject(ctx, as(m.id), ws, "ZZZ"))).toBe("not_found");
		expect((await getProject(ctx, as(ana.id), ws, p.id)).visibility).toBe(
			"restricted",
		);
	});

	it("a guest sees only what was granted, and cannot edit it", async () => {
		const { ctx, ana, ws, add, code } = await setupWs();
		const g = await add("guest");
		expect(await listProjects(ctx, as(g.id), ws)).toEqual([]);
		const a = await createProject(ctx, as(ana.id), ws, { name: "Alfa" });
		await createProject(ctx, as(ana.id), ws, { name: "Beta" });
		await setProjectAccess(ctx, as(ana.id), a.id, {
			visibility: "workspace",
			teamIds: [],
			memberIds: [g.id],
		});
		expect((await listProjects(ctx, as(g.id), ws)).map((p) => p.id)).toEqual([
			a.id,
		]);
		expect(await code(updateProject(ctx, as(g.id), a.id, { name: "x" }))).toBe(
			"forbidden",
		);
	});
});

describe("listProjects / archive", () => {
	it("lists by name, active by default, archived on request", async () => {
		const { ctx, ana, ws } = await setupWs();
		const b = await createProject(ctx, as(ana.id), ws, { name: "Beta" });
		const a = await createProject(ctx, as(ana.id), ws, { name: "Alfa" });
		await setProjectArchived(ctx, as(ana.id), b.id, true);
		expect((await listProjects(ctx, as(ana.id), ws)).map((p) => p.id)).toEqual([
			a.id,
		]);
		const archived = await listProjects(ctx, as(ana.id), ws, {
			archived: true,
		});
		expect(archived.map((p) => p.id)).toEqual([b.id]);
		expect(archived[0]?.archivedAt).toBe(ctx.now());
	});

	it("archived projects reject writes with conflict but can be read and restored", async () => {
		const { ctx, ana, ws, code } = await setupWs();
		const p = await createProject(ctx, as(ana.id), ws, { name: "Pulso" });
		await setProjectArchived(ctx, as(ana.id), p.id, true);
		expect(
			await code(updateProject(ctx, as(ana.id), p.id, { name: "x" })),
		).toBe("conflict");
		expect(
			await code(
				setProjectAccess(ctx, as(ana.id), p.id, {
					visibility: "workspace",
					teamIds: [],
					memberIds: [],
				}),
			),
		).toBe("conflict");
		expect(
			await code(loadProjectFor(ctx, as(ana.id), p.id, "project.write")),
		).toBe("conflict");
		await expect(
			loadProjectFor(ctx, as(ana.id), p.id, "project.read"),
		).resolves.toMatchObject({ id: p.id });
		expect(
			(await getProject(ctx, as(ana.id), ws, "PUL")).archivedAt,
		).not.toBeNull();
		expect(await getProjectAccess(ctx, as(ana.id), p.id)).toMatchObject({
			visibility: "workspace",
		});
		const restored = await setProjectArchived(ctx, as(ana.id), p.id, false);
		expect(restored.archivedAt).toBeNull();
		expect(
			(await updateProject(ctx, as(ana.id), p.id, { name: "Another" })).name,
		).toBe("Another");
	});

	it("only someone who can manage restores; a hidden archived project stays not_found", async () => {
		const { ctx, ana, ws, add, code } = await setupWs();
		const g = await add("guest");
		const p = await createProject(ctx, as(ana.id), ws, { name: "Pulso" });
		await setProjectArchived(ctx, as(ana.id), p.id, true);
		expect(await code(setProjectArchived(ctx, as(g.id), p.id, false))).toBe(
			"not_found",
		);
		expect(await code(getProjectAccess(ctx, as(g.id), p.id))).toBe("not_found");
	});
});

describe("setProjectAccess / getProjectAccess", () => {
	it("replaces teams and people; guests may get a direct grant", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const g = await add("guest");
		const m = await add("member");
		const t1 = await seedTeam(ctx, { workspaceId: ws });
		const t2 = await seedTeam(ctx, { workspaceId: ws });
		const p = await createProject(ctx, as(ana.id), ws, { name: "Pulso" });
		const first = await setProjectAccess(ctx, as(ana.id), p.id, {
			visibility: "restricted",
			teamIds: [t1.id, t1.id],
			memberIds: [g.id, m.id],
		});
		expect(first).toEqual({
			visibility: "restricted",
			teamIds: [t1.id],
			memberIds: [g.id, m.id].sort(),
		});
		const second = await setProjectAccess(ctx, as(ana.id), p.id, {
			visibility: "restricted",
			teamIds: [t2.id],
			memberIds: [],
		});
		expect(second).toEqual({
			visibility: "restricted",
			teamIds: [t2.id],
			memberIds: [],
		});
		expect(await ctx.db.select().from(projectTeams)).toHaveLength(1);
		expect(await ctx.db.select().from(projectMembers)).toHaveLength(0);
	});

	it("validates ids and leaves the access untouched on failure", async () => {
		const { ctx, ana, ws } = await setupWs();
		const other = await seedWorkspace(ctx);
		const foreign = await seedTeam(ctx, { workspaceId: other.id });
		const p = await createProject(ctx, as(ana.id), ws, { name: "Pulso" });
		await expect(
			setProjectAccess(ctx, as(ana.id), p.id, {
				visibility: "restricted",
				teamIds: [foreign.id],
				memberIds: [],
			}),
		).rejects.toMatchObject({
			code: "validation",
			details: { field: "teamIds" },
		});
		expect(await getProjectAccess(ctx, as(ana.id), p.id)).toMatchObject({
			visibility: "workspace",
		});
	});
});

describe("setProjectAccess keeps the actor inside; tolerates disabled grants", () => {
	it("a member restricting to another team stays in", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const m = await add("member");
		const team = await seedTeam(ctx, { workspaceId: ws });
		const p = await createProject(ctx, as(m.id), ws, { name: "Pulso" });
		const res = await setProjectAccess(ctx, as(m.id), p.id, {
			visibility: "restricted",
			teamIds: [team.id],
			memberIds: [],
		});
		expect(res.memberIds).toEqual([m.id]);
		expect((await getProject(ctx, as(m.id), ws, p.id)).id).toBe(p.id);
		expect(ana.id).not.toBe(m.id);
	});

	it("a member removing themselves from a restricted list stays in", async () => {
		const { ctx, ws, add } = await setupWs();
		const m = await add("member");
		const other = await add("member");
		const p = await createProject(ctx, as(m.id), ws, {
			name: "Pulso",
			visibility: "restricted",
			memberIds: [m.id, other.id],
		});
		const res = await setProjectAccess(ctx, as(m.id), p.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [other.id],
		});
		expect(res.memberIds.sort()).toEqual([m.id, other.id].sort());
	});

	it("is not added when a listed team keeps them in, nor for a workspace admin", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const m = await add("member");
		const team = await seedTeam(ctx, { workspaceId: ws, memberIds: [m.id] });
		const p = await createProject(ctx, as(m.id), ws, { name: "Pulso" });
		expect(
			(
				await setProjectAccess(ctx, as(m.id), p.id, {
					visibility: "restricted",
					teamIds: [team.id],
					memberIds: [],
				})
			).memberIds,
		).toEqual([]);
		expect(
			(
				await setProjectAccess(ctx, as(ana.id), p.id, {
					visibility: "restricted",
					teamIds: [],
					memberIds: [],
				})
			).memberIds,
		).toEqual([]);
	});

	it("people granted earlier and disabled since may stay; new disabled ones are rejected", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const later = await add("member");
		const fresh = await add("member", { disabledAt: 1 });
		const p = await createProject(ctx, as(ana.id), ws, {
			name: "Pulso",
			memberIds: [later.id],
		});
		await ctx.db
			.update(users)
			.set({ disabledAt: 5 })
			.where(eq(users.id, later.id));
		const res = await setProjectAccess(ctx, as(ana.id), p.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [later.id],
		});
		expect(res.memberIds).toEqual([later.id]);
		await expect(
			setProjectAccess(ctx, as(ana.id), p.id, {
				visibility: "restricted",
				teamIds: [],
				memberIds: [later.id, fresh.id],
			}),
		).rejects.toMatchObject({
			code: "validation",
			details: { field: "memberIds" },
		});
	});
});

describe("seeded projects", () => {
	it("work with the service helpers", async () => {
		const { ctx, ana, ws } = await setupWs();
		const { project } = await seedProject(ctx, {
			workspaceId: ws,
			key: "SEED",
		});
		expect((await getProject(ctx, as(ana.id), ws, "seed")).id).toBe(project.id);
	});
});
