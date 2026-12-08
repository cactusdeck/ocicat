import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { teamMembers, teams, type users } from "../db/schema";
import {
	seedMembership,
	seedSetup,
	seedTeam,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { updateMember } from "./members";
import {
	addTeamMember,
	createTeam,
	deleteTeam,
	listTeams,
	removeTeamMember,
	updateTeam,
} from "./teams";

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
	return { ctx, ana, ws, add };
}

const code = (p: Promise<unknown>) =>
	p.then(
		() => null,
		(e: { code?: string }) => e.code ?? "other",
	);

describe("createTeam / listTeams", () => {
	it("creates a team and lists teams ordered by name", async () => {
		const { ctx, ana, ws } = await setupWs();
		const b = await createTeam(ctx, as(ana.id), ws, { name: "Beta" });
		await createTeam(ctx, as(ana.id), ws, { name: "Alfa" });
		expect(b).toEqual({ id: expect.any(String), name: "Beta", memberIds: [] });
		const list = await listTeams(ctx, as(ana.id), ws);
		expect(list.map((t) => t.name)).toEqual(["Alfa", "Beta"]);
	});

	it("rejects duplicate names case-insensitively and trimmed", async () => {
		const { ctx, ana, ws } = await setupWs();
		await createTeam(ctx, as(ana.id), ws, { name: "Design" });
		await expect(
			createTeam(ctx, as(ana.id), ws, { name: " design " }),
		).rejects.toMatchObject({
			code: "conflict",
			text: { es: "Ya existe un equipo con ese nombre" },
		});
	});

	it("allows the same name in another workspace", async () => {
		const { ctx, ana, ws } = await setupWs();
		const other = await seedWorkspace(ctx);
		await createTeam(ctx, as(ana.id), ws, { name: "Design" });
		await expect(
			createTeam(ctx, as(ana.id), other.id, { name: "Design" }),
		).resolves.toMatchObject({ name: "Design" });
	});

	it("lets members read but not manage; outsiders see not_found", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const member = await add("member");
		const outsider = await seedUser(ctx);
		await createTeam(ctx, as(ana.id), ws, { name: "A" });
		expect(await listTeams(ctx, as(member.id), ws)).toHaveLength(1);
		expect(await code(createTeam(ctx, as(member.id), ws, { name: "B" }))).toBe(
			"forbidden",
		);
		expect(await code(listTeams(ctx, as(outsider.id), ws))).toBe("not_found");
	});

	it("validates the name", async () => {
		const { ctx, ana, ws } = await setupWs();
		expect(await code(createTeam(ctx, as(ana.id), ws, { name: "" }))).toBe(
			"validation",
		);
	});

	it("lists member ids of each team", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const m = await add("member");
		await seedTeam(ctx, { workspaceId: ws, id: "t1", memberIds: [m.id] });
		const [t] = await listTeams(ctx, as(ana.id), ws);
		expect(t?.memberIds).toEqual([m.id]);
	});
});

describe("updateTeam / deleteTeam", () => {
	it("renames, keeps members, and rejects a duplicate name", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const m = await add("member");
		const a = await seedTeam(ctx, {
			workspaceId: ws,
			name: "A",
			memberIds: [m.id],
		});
		await seedTeam(ctx, { workspaceId: ws, name: "B" });
		expect(await updateTeam(ctx, as(ana.id), a.id, { name: "C" })).toEqual({
			id: a.id,
			name: "C",
			memberIds: [m.id],
		});
		expect(await code(updateTeam(ctx, as(ana.id), a.id, { name: " b" }))).toBe(
			"conflict",
		);
	});

	it("allows renaming a team to a case change of its own name", async () => {
		const { ctx, ana, ws } = await setupWs();
		const a = await seedTeam(ctx, { workspaceId: ws, name: "design" });
		await expect(
			updateTeam(ctx, as(ana.id), a.id, { name: "Design" }),
		).resolves.toMatchObject({ name: "Design" });
	});

	it("deletes a team and its member rows", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const m = await add("member");
		const a = await seedTeam(ctx, { workspaceId: ws, memberIds: [m.id] });
		await deleteTeam(ctx, as(ana.id), a.id);
		expect(await ctx.db.select().from(teams)).toHaveLength(0);
		expect(await ctx.db.select().from(teamMembers)).toHaveLength(0);
	});

	it("members cannot manage; unknown or invisible teams are not_found", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const m = await add("member");
		const outsider = await seedUser(ctx);
		const a = await seedTeam(ctx, { workspaceId: ws });
		expect(await code(updateTeam(ctx, as(m.id), a.id, { name: "X" }))).toBe(
			"forbidden",
		);
		expect(await code(deleteTeam(ctx, as(m.id), a.id))).toBe("forbidden");
		expect(await code(deleteTeam(ctx, as(outsider.id), a.id))).toBe(
			"not_found",
		);
		await expect(deleteTeam(ctx, as(ana.id), "nope")).rejects.toMatchObject({
			code: "not_found",
			text: { es: "No encontramos ese equipo" },
		});
		await expect(deleteTeam(ctx, as(outsider.id), a.id)).rejects.toMatchObject({
			text: { es: "No encontramos ese equipo" },
		});
	});
});

describe("addTeamMember / removeTeamMember", () => {
	it("adds a member idempotently and removes them idempotently", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const m = await add("member");
		const t = await seedTeam(ctx, { workspaceId: ws });
		await addTeamMember(ctx, as(ana.id), t.id, m.id);
		const again = await addTeamMember(ctx, as(ana.id), t.id, m.id);
		expect(again.memberIds).toEqual([m.id]);
		const gone = await removeTeamMember(ctx, as(ana.id), t.id, m.id);
		expect(gone.memberIds).toEqual([]);
		await expect(
			removeTeamMember(ctx, as(ana.id), t.id, m.id),
		).resolves.toMatchObject({ memberIds: [] });
	});

	it("rejects a disabled account", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const off = await add("member", { disabledAt: 1 });
		const t = await seedTeam(ctx, { workspaceId: ws });
		await expect(
			addTeamMember(ctx, as(ana.id), t.id, off.id),
		).rejects.toMatchObject({
			code: "validation",
			text: { es: "Esa cuenta está desactivada" },
			details: { field: "userId" },
		});
	});

	it("rejects people outside the workspace", async () => {
		const { ctx, ana, ws } = await setupWs();
		const stranger = await seedUser(ctx);
		const t = await seedTeam(ctx, { workspaceId: ws });
		const err = await addTeamMember(ctx, as(ana.id), t.id, stranger.id).catch(
			(e: unknown) => e,
		);
		expect(err).toMatchObject({
			code: "validation",
			text: { es: "Esa persona no pertenece a este espacio" },
			details: { field: "userId" },
		});
	});

	it("rejects guests", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const g = await add("guest");
		const t = await seedTeam(ctx, { workspaceId: ws });
		const err = await addTeamMember(ctx, as(ana.id), t.id, g.id).catch(
			(e: unknown) => e,
		);
		expect(err).toMatchObject({
			code: "validation",
			text: { es: "Las personas invitadas no pueden estar en equipos" },
			details: { field: "userId" },
		});
	});

	it("members cannot manage; outsiders get not_found", async () => {
		const { ctx, ws, add } = await setupWs();
		const m = await add("member");
		const outsider = await seedUser(ctx);
		const t = await seedTeam(ctx, { workspaceId: ws });
		expect(await code(addTeamMember(ctx, as(m.id), t.id, m.id))).toBe(
			"forbidden",
		);
		expect(await code(removeTeamMember(ctx, as(m.id), t.id, m.id))).toBe(
			"forbidden",
		);
		expect(await code(addTeamMember(ctx, as(outsider.id), t.id, m.id))).toBe(
			"not_found",
		);
	});
});

describe("updateMember to guest", () => {
	it("removes the person from the workspace's teams only", async () => {
		const { ctx, ana, ws, add } = await setupWs();
		const m = await add("member");
		const other = await seedWorkspace(ctx);
		await seedMembership(ctx, { workspaceId: other.id, userId: m.id });
		await seedTeam(ctx, { workspaceId: ws, memberIds: [m.id] });
		const t2 = await seedTeam(ctx, {
			workspaceId: other.id,
			memberIds: [m.id],
		});
		const dto = await updateMember(ctx, as(ana.id), ws, m.id, {
			role: "guest",
		});
		expect(dto.teamIds).toEqual([]);
		const rows = await ctx.db.select().from(teamMembers);
		expect(rows).toEqual([{ teamId: t2.id, userId: m.id }]);
	});
});
