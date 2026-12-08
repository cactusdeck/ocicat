import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { memberships, users } from "../db/schema";
import {
	seedMembership,
	seedSetup,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import {
	createWorkspace,
	getWorkspace,
	listWorkspaces,
	updateWorkspace,
} from "./workspaces";

const as = (userId: string): Actor => ({ kind: "user", userId, via: "web" });

describe("createWorkspace", () => {
	it("makes the creator an admin and derives the slug from the name", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		const ws = await createWorkspace(ctx, as(user.id), { name: "Mi Equipo" });
		expect(ws.slug).toBe("mi-equipo");
		const [m] = await ctx.db
			.select()
			.from(memberships)
			.where(eq(memberships.workspaceId, ws.id));
		expect(m).toMatchObject({ userId: user.id, role: "admin" });
	});

	it("rejects a slug shaped like an id", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		await expect(
			createWorkspace(ctx, as(user.id), {
				name: "x",
				slug: "0b5a8f0e-3c1d-4e7a-9f2b-6d4c8a1e5f30",
			}),
		).rejects.toMatchObject({ code: "validation", details: { field: "slug" } });
	});

	it("falls back to 'equipo' for names with no usable slug", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		const ws = await createWorkspace(ctx, as(user.id), { name: "!" });
		expect(ws.slug).toBe("equipo");
	});

	it("falls back to 'team' for an English speaker", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		await ctx.db
			.update(users)
			.set({ locale: "en" })
			.where(eq(users.id, user.id));
		const ws = await createWorkspace(ctx, as(user.id), { name: "!" });
		expect(ws.slug).toBe("team");
	});

	it("rejects a taken slug with a suggestion for the first free one", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		await seedWorkspace(ctx, { slug: "ventas-2" });
		await createWorkspace(ctx, as(user.id), { name: "x", slug: "ventas" });
		await expect(
			createWorkspace(ctx, as(user.id), { name: "Ventas" }),
		).rejects.toMatchObject({
			code: "conflict",
			text: { es: "Ya existe un espacio con esa dirección" },
			details: { field: "slug", suggestion: "ventas-3" },
		});
	});

	it("keeps suggestions within the slug length limit", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		const slug = "a".repeat(40);
		await createWorkspace(ctx, as(user.id), { name: "x", slug });
		await expect(
			createWorkspace(ctx, as(user.id), { name: "y", slug }),
		).rejects.toMatchObject({
			details: { suggestion: `${"a".repeat(38)}-2` },
		});
	});

	it("is limited to instance admins", async () => {
		const ctx = await createTestCtx();
		await seedSetup(ctx);
		const other = await seedUser(ctx);
		await expect(
			createWorkspace(ctx, as(other.id), { name: "Otro" }),
		).rejects.toMatchObject({ code: "forbidden" });
	});

	it("validates input", async () => {
		const ctx = await createTestCtx();
		const { user } = await seedSetup(ctx);
		await expect(
			createWorkspace(ctx, as(user.id), { name: "A", slug: "Bad Slug" }),
		).rejects.toMatchObject({ code: "validation" });
	});
});

describe("listWorkspaces / getWorkspace", () => {
	it("lists only own workspaces; instance admins see all", async () => {
		const ctx = await createTestCtx();
		const { user: admin, workspace } = await seedSetup(ctx);
		const bob = await seedUser(ctx);
		const b = await seedWorkspace(ctx, { name: "Alfa" });
		await seedWorkspace(ctx, { name: "Ajeno" });
		await seedMembership(ctx, { workspaceId: b.id, userId: bob.id });
		expect((await listWorkspaces(ctx, as(bob.id))).map((w) => w.id)).toEqual([
			b.id,
		]);
		const all = await listWorkspaces(ctx, as(admin.id));
		expect(all.map((w) => w.name)).toEqual(["Ajeno", "Alfa", workspace.name]);
	});

	it("gets by id or slug; outsiders and unknown refs get not_found", async () => {
		const ctx = await createTestCtx();
		await seedSetup(ctx);
		const bob = await seedUser(ctx);
		const w = await seedWorkspace(ctx, { slug: "alfa" });
		await seedMembership(ctx, { workspaceId: w.id, userId: bob.id });
		expect((await getWorkspace(ctx, as(bob.id), "alfa")).id).toBe(w.id);
		expect((await getWorkspace(ctx, as(bob.id), w.id)).slug).toBe("alfa");
		const eve = await seedUser(ctx);
		await expect(getWorkspace(ctx, as(eve.id), "alfa")).rejects.toMatchObject({
			code: "not_found",
		});
		await expect(getWorkspace(ctx, as(eve.id), "nope")).rejects.toMatchObject({
			code: "not_found",
			text: { es: "No encontramos ese espacio de trabajo" },
		});
	});
});

describe("updateWorkspace", () => {
	it("lets admins rename and change slug; members are forbidden", async () => {
		const ctx = await createTestCtx();
		const { user, workspace } = await seedSetup(ctx);
		const bob = await seedUser(ctx);
		await seedMembership(ctx, { workspaceId: workspace.id, userId: bob.id });
		await expect(
			updateWorkspace(ctx, as(bob.id), workspace.id, { name: "X" }),
		).rejects.toMatchObject({ code: "forbidden" });
		const updated = await updateWorkspace(ctx, as(user.id), workspace.slug, {
			name: "Nuevo",
			slug: "nuevo",
		});
		expect(updated).toMatchObject({ name: "Nuevo", slug: "nuevo" });
		expect((await getWorkspace(ctx, as(user.id), "nuevo")).id).toBe(
			workspace.id,
		);
	});

	it("allows keeping the same slug and conflicts on another's slug", async () => {
		const ctx = await createTestCtx();
		const { user, workspace } = await seedSetup(ctx);
		await seedWorkspace(ctx, { slug: "ocupado" });
		await expect(
			updateWorkspace(ctx, as(user.id), workspace.id, {
				slug: workspace.slug,
			}),
		).resolves.toMatchObject({ slug: workspace.slug });
		await expect(
			updateWorkspace(ctx, as(user.id), workspace.id, { slug: "ocupado" }),
		).rejects.toMatchObject({
			code: "conflict",
			details: { field: "slug", suggestion: "ocupado-2" },
		});
	});
});
