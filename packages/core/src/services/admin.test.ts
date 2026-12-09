import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { memberships, users } from "../db/schema";
import {
	expectDefined,
	seedMembership,
	seedSetup,
	seedUser,
	seedWorkspace,
} from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import {
	claimWorkspaceAdmin,
	createUserResetLink,
	listInstanceUsers,
	listInstanceWorkspaces,
	setInstanceAdmin,
} from "./admin";
import { createSession } from "./auth";
import { setUserDisabled } from "./members";

const toHexDigest = async (value: string) =>
	[
		...new Uint8Array(
			await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
		),
	]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");

const as = (userId: string): Actor => ({ kind: "user", userId, via: "web" });

async function setup() {
	const ctx = await createTestCtx();
	const { user: ana, workspace } = await seedSetup(ctx);
	const member = await seedUser(ctx, { name: "Marta" });
	await seedMembership(ctx, { workspaceId: workspace.id, userId: member.id });
	return { ctx, ana, ws: workspace, member };
}

describe("instance administration is only for instance admins", () => {
	it("a regular member gets forbidden on all four", async () => {
		const { ctx, ana, member } = await setup();
		const me = as(member.id);
		await expect(listInstanceUsers(ctx, me)).rejects.toMatchObject({
			code: "forbidden",
		});
		await expect(
			setInstanceAdmin(ctx, me, ana.id, { isInstanceAdmin: false }),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(listInstanceWorkspaces(ctx, me)).rejects.toMatchObject({
			code: "forbidden",
		});
		await expect(claimWorkspaceAdmin(ctx, me, "x")).rejects.toMatchObject({
			code: "forbidden",
		});
		// Permission before existence: same answer for an id that does not exist.
		await expect(
			setInstanceAdmin(ctx, me, "ghost", { isInstanceAdmin: true }),
		).rejects.toMatchObject({ code: "forbidden" });
	});

	it("permission comes before input validation: a bad body from a member is forbidden, not 422", async () => {
		const { ctx, ana, member } = await setup();
		await expect(
			setInstanceAdmin(ctx, as(member.id), ana.id, {} as never),
		).rejects.toMatchObject({ code: "forbidden" });
		await expect(
			setInstanceAdmin(ctx, as(ana.id), ana.id, {} as never),
		).rejects.toMatchObject({ code: "validation" });
	});
});

describe("listInstanceUsers", () => {
	it("lists people and agents by name with hasPassword, last seen and space count", async () => {
		const { ctx, ana, member } = await setup();
		await seedUser(ctx, { kind: "agent", email: null, name: "Bot" });
		await createSession(ctx, ctx.db, member.id);
		const list = await listInstanceUsers(ctx, as(ana.id));
		expect(list.map((u) => u.name)).toEqual(["Ana", "Bot", "Marta"]);
		const ana2 = expectDefined(list.find((u) => u.id === ana.id));
		expect(ana2.hasPassword).toBe(true);
		expect(ana2.workspaceCount).toBe(1);
		const marta = expectDefined(list.find((u) => u.id === member.id));
		expect(marta.hasPassword).toBe(false);
		expect(marta.lastSeenAt).toBe(ctx.now());
		expect(expectDefined(list.find((u) => u.name === "Bot")).lastSeenAt).toBe(
			null,
		);
	});
});

describe("setInstanceAdmin", () => {
	it("promotes a person and is idempotent", async () => {
		const { ctx, ana, member } = await setup();
		const first = await setInstanceAdmin(ctx, as(ana.id), member.id, {
			isInstanceAdmin: true,
		});
		expect(first.isInstanceAdmin).toBe(true);
		const again = await setInstanceAdmin(ctx, as(ana.id), member.id, {
			isInstanceAdmin: true,
		});
		expect(again.isInstanceAdmin).toBe(true);
	});

	it("rejects an agent and a disabled account with field userId", async () => {
		const { ctx, ana } = await setup();
		const bot = await seedUser(ctx, { kind: "agent", email: null });
		const off = await seedUser(ctx, { disabledAt: 1 });
		for (const id of [bot.id, off.id])
			await expect(
				setInstanceAdmin(ctx, as(ana.id), id, { isInstanceAdmin: true }),
			).rejects.toMatchObject({
				code: "validation",
				details: { field: "userId" },
			});
	});

	it("refuses to remove the last active admin, also oneself", async () => {
		const { ctx, ana } = await setup();
		await expect(
			setInstanceAdmin(ctx, as(ana.id), ana.id, { isInstanceAdmin: false }),
		).rejects.toMatchObject({
			code: "conflict",
			text: { es: "La instalación necesita al menos un administrador" },
		});
		expect(
			expectDefined(
				(await ctx.db.select().from(users).where(eq(users.id, ana.id)))[0],
			).isInstanceAdmin,
		).toBe(true);
	});

	it("does not count a disabled admin as a remaining one", async () => {
		const { ctx, ana } = await setup();
		await seedUser(ctx, { isInstanceAdmin: true, disabledAt: 1 });
		await expect(
			setInstanceAdmin(ctx, as(ana.id), ana.id, { isInstanceAdmin: false }),
		).rejects.toMatchObject({ code: "conflict" });
	});

	it("allows demoting when another active admin remains", async () => {
		const { ctx, ana, member } = await setup();
		await setInstanceAdmin(ctx, as(ana.id), member.id, {
			isInstanceAdmin: true,
		});
		const dto = await setInstanceAdmin(ctx, as(member.id), ana.id, {
			isInstanceAdmin: false,
		});
		expect(dto.isInstanceAdmin).toBe(false);
	});

	it("unknown user is not_found for an admin", async () => {
		const { ctx, ana } = await setup();
		await expect(
			setInstanceAdmin(ctx, as(ana.id), "ghost", { isInstanceAdmin: true }),
		).rejects.toMatchObject({ code: "not_found" });
	});
});

describe("lock-out protection elsewhere in the admin screens", () => {
	it("an admin cannot disable themselves nor the last enabled admin", async () => {
		const { ctx, ana, member } = await setup();
		await expect(
			setUserDisabled(ctx, as(ana.id), ana.id, true),
		).rejects.toMatchObject({ code: "conflict" });
		await setInstanceAdmin(ctx, as(ana.id), member.id, {
			isInstanceAdmin: true,
		});
		await setUserDisabled(ctx, as(ana.id), member.id, true);
		const other = await seedUser(ctx, { isInstanceAdmin: true });
		await setUserDisabled(ctx, as(other.id), ana.id, true);
		await expect(
			setUserDisabled(ctx, as(other.id), other.id, true),
		).rejects.toMatchObject({ code: "conflict" });
	});

	it("the reset link is for instance admins only, even a workspace admin is refused", async () => {
		const { ctx, ana, ws, member } = await setup();
		const { url } = await createUserResetLink(ctx, as(ana.id), member.id);
		expect(url.startsWith("https://ocicat.test/reset/")).toBe(true);
		const wsAdmin = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: wsAdmin.id,
			role: "admin",
		});
		await expect(
			createUserResetLink(ctx, as(wsAdmin.id), member.id),
		).rejects.toMatchObject({ code: "forbidden" });
	});
});

describe("createUserResetLink", () => {
	it("refuses agents, disabled accounts and unknown ids with a clear error; a person with no password gets a link", async () => {
		const { ctx, ana, member } = await setup();
		const agent = await seedUser(ctx, { kind: "agent", email: null });
		await expect(
			createUserResetLink(ctx, as(ana.id), agent.id),
		).rejects.toMatchObject({ code: "validation" });
		const off = await seedUser(ctx, { disabledAt: ctx.now() });
		await expect(
			createUserResetLink(ctx, as(ana.id), off.id),
		).rejects.toMatchObject({ code: "validation" });
		await expect(
			createUserResetLink(ctx, as(ana.id), "ghost"),
		).rejects.toMatchObject({ code: "not_found" });
		await ctx.db
			.update(users)
			.set({ passwordHash: null })
			.where(eq(users.id, member.id));
		const { url } = await createUserResetLink(ctx, as(ana.id), member.id);
		expect(url.startsWith("https://ocicat.test/reset/")).toBe(true);
	});

	it("is still instance-admin only when the actor loses the role while the link is being prepared", async () => {
		let beforeWrite: () => Promise<void> = async () => {};
		const ctx = await createTestCtx({
			sha256: async (value) => {
				await beforeWrite();
				return toHexDigest(value);
			},
		});
		const { user: ana, workspace } = await seedSetup(ctx);
		const member = await seedUser(ctx);
		await seedMembership(ctx, { workspaceId: workspace.id, userId: member.id });
		// The caller keeps admin rights over the space but loses the installation role.
		beforeWrite = async () => {
			await ctx.db
				.update(users)
				.set({ isInstanceAdmin: false })
				.where(eq(users.id, ana.id));
		};
		await expect(
			createUserResetLink(ctx, as(ana.id), member.id),
		).rejects.toMatchObject({ code: "forbidden" });
	});
});

describe("listInstanceWorkspaces and claimWorkspaceAdmin", () => {
	it("counts members, active admins and projects", async () => {
		const { ctx, ana, ws } = await setup();
		const [row] = await listInstanceWorkspaces(ctx, as(ana.id));
		expect(row).toMatchObject({
			workspace: { id: ws.id },
			memberCount: 2,
			activeAdminCount: 1,
			projectCount: 0,
		});
	});

	it("a space whose only admin is disabled has 0; claiming leaves 1", async () => {
		const { ctx, ana } = await setup();
		const orphan = await seedWorkspace(ctx, { name: "Orphan", slug: "orf" });
		const gone = await seedUser(ctx, { disabledAt: 1 });
		await seedMembership(ctx, {
			workspaceId: orphan.id,
			userId: gone.id,
			role: "admin",
		});
		const find = async () =>
			expectDefined(
				(await listInstanceWorkspaces(ctx, as(ana.id))).find(
					(w) => w.workspace.id === orphan.id,
				),
			);
		expect((await find()).activeAdminCount).toBe(0);
		await claimWorkspaceAdmin(ctx, as(ana.id), "orf");
		expect((await find()).activeAdminCount).toBe(1);
		expect((await find()).memberCount).toBe(2);
	});

	it("claim raises an existing member's role and is repeatable", async () => {
		const { ctx, ana } = await setup();
		const other = await seedWorkspace(ctx, { slug: "other" });
		await seedMembership(ctx, {
			workspaceId: other.id,
			userId: ana.id,
			role: "guest",
		});
		await claimWorkspaceAdmin(ctx, as(ana.id), other.id);
		await claimWorkspaceAdmin(ctx, as(ana.id), other.id);
		const rows = await ctx.db
			.select()
			.from(memberships)
			.where(eq(memberships.workspaceId, other.id));
		expect(rows).toHaveLength(1);
		expect(rows[0]?.role).toBe("admin");
	});

	it("claim on an unknown space is not_found", async () => {
		const { ctx, ana } = await setup();
		await expect(
			claimWorkspaceAdmin(ctx, as(ana.id), "nope"),
		).rejects.toMatchObject({ code: "not_found" });
	});
});
