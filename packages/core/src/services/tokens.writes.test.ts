import type { ViewConfig } from "@cactusdeck/pulso-shared";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { memberships, notifications, taskLabels, views } from "../db/schema";
import {
	makeNotification,
	makeView,
	seedInvitation,
	seedLabel,
	seedMembership,
	seedProject,
	seedTask,
	seedWorkspace,
} from "../testing/fixtures";
import { rejection, setupTasks } from "../testing/taskFixtures";
import { logout } from "./auth";
import { acceptInvitation } from "./invitations";
import { createLabel, deleteLabel, updateLabel } from "./labels";
import { leaveWorkspace } from "./members";
import { markNotifications } from "./notifications";
import { requireSession } from "./tokens";
import { changePassword, updateProfile } from "./users";
import { createView, deleteView, updateView } from "./views";

const CONFIG: ViewConfig = {
	layout: "list",
	filter: { conditions: [] },
	sort: { field: "rank", dir: "asc" },
	groupBy: "status",
};

async function world(scope: "read" | "write" = "write", limited = true) {
	const w = await setupTasks();
	const { ctx, ana, ws, project: pul, status } = w;
	const web = (await seedProject(ctx, { workspaceId: ws.id, key: "WEB" }))
		.project;
	const webStatus = await ctx.db.query.statuses.findFirst({
		where: (s, { eq: e }) => e(s.projectId, web.id),
	});
	if (!webStatus) throw new Error("no status");
	const inPul = await seedTask(ctx, {
		projectId: pul.id,
		statusId: status("Por hacer").id,
	});
	const inWeb = await seedTask(ctx, {
		projectId: web.id,
		statusId: webStatus.id,
	});
	const tokenFor = (s: "read" | "write", lim: boolean): Actor => ({
		kind: "user",
		userId: ana.id,
		via: "api",
		token: {
			id: "tok",
			workspaceId: ws.id,
			scope: s,
			projectIds: lim ? [pul.id] : null,
			clientName: null,
		},
	});
	const session: Actor = {
		kind: "user",
		userId: ana.id,
		via: "web",
		sessionId: "s1",
	};
	return {
		...w,
		web,
		inPul,
		inWeb,
		token: tokenFor(scope, limited),
		tokenFor,
		session,
	};
}

describe("I1: label.manage needs a token without a project list", () => {
	it("a write token limited to PUL cannot create, rename, recolour or delete labels", async () => {
		const w = await world("write", true);
		const label = await seedLabel(w.ctx, { workspaceId: w.ws.id, name: "bug" });
		await w.ctx.db
			.insert(taskLabels)
			.values({ taskId: w.inWeb.id, labelId: label.id });
		expect(
			(
				await rejection(
					createLabel(w.ctx, w.token, w.ws.id, { name: "x", color: "red" }),
				)
			)?.code,
		).toBe("forbidden");
		expect(
			(
				await rejection(
					updateLabel(w.ctx, w.token, label.id, { name: "nuevo" }),
				)
			)?.code,
		).toBe("forbidden");
		expect(
			(
				await rejection(
					updateLabel(w.ctx, w.token, label.id, { color: "blue" }),
				)
			)?.code,
		).toBe("forbidden");
		expect((await rejection(deleteLabel(w.ctx, w.token, label.id)))?.code).toBe(
			"forbidden",
		);
		const links = await w.ctx.db
			.select()
			.from(taskLabels)
			.where(eq(taskLabels.labelId, label.id));
		expect(links).toHaveLength(1);
	});

	it("a write token without a list still manages labels; a read token never", async () => {
		const w = await world("write", false);
		expect(
			(await createLabel(w.ctx, w.token, w.ws.id, { name: "x", color: "red" }))
				.name,
		).toBe("x");
		const r = await world("read", false);
		expect(
			(
				await rejection(
					createLabel(r.ctx, r.token, r.ws.id, { name: "x", color: "red" }),
				)
			)?.code,
		).toBe("forbidden");
	});
});

describe("I2a: leaveWorkspace refuses tokens", () => {
	it("forbidden for read and write tokens, in its own workspace; not_found for another one", async () => {
		const w = await world("write", false);
		const other = await seedWorkspace(w.ctx);
		await seedMembership(w.ctx, {
			workspaceId: other.id,
			userId: w.ana.id,
			role: "member",
		});
		for (const scope of ["read", "write"] as const)
			expect(
				(
					await rejection(
						leaveWorkspace(w.ctx, w.tokenFor(scope, false), w.ws.id),
					)
				)?.code,
			).toBe("forbidden");
		expect(
			(await rejection(leaveWorkspace(w.ctx, w.token, other.id)))?.code,
		).toBe("not_found");
		const rows = await w.ctx.db
			.select()
			.from(memberships)
			.where(eq(memberships.userId, w.ana.id));
		expect(rows).toHaveLength(2);
		await leaveWorkspace(w.ctx, { ...w.session }, other.id);
		expect(
			await w.ctx.db
				.select()
				.from(memberships)
				.where(eq(memberships.userId, w.ana.id)),
		).toHaveLength(1);
	});
});

describe("I2b: saved views need a write token", () => {
	const input = (
		w: Awaited<ReturnType<typeof world>>,
		over: Record<string, unknown> = {},
	) => ({
		workspaceId: w.ws.id,
		projectId: w.project.id,
		name: "mi vista",
		shared: false,
		config: CONFIG,
		...over,
	});

	it("a read token cannot create, edit, unshare or delete views (all forbidden, nothing changes)", async () => {
		const w = await world("read", false);
		expect((await rejection(createView(w.ctx, w.token, input(w))))?.code).toBe(
			"forbidden",
		);
		const mine = await makeView(w.ctx, {
			workspaceId: w.ws.id,
			projectId: w.project.id,
			ownerId: w.ana.id,
			shared: true,
			name: "equipo",
		});
		expect(
			(await rejection(updateView(w.ctx, w.token, mine.id, { name: "otro" })))
				?.code,
		).toBe("forbidden");
		expect(
			(await rejection(updateView(w.ctx, w.token, mine.id, { shared: false })))
				?.code,
		).toBe("forbidden");
		expect((await rejection(deleteView(w.ctx, w.token, mine.id)))?.code).toBe(
			"forbidden",
		);
		const [row] = await w.ctx.db
			.select()
			.from(views)
			.where(eq(views.id, mine.id));
		expect(row).toMatchObject({ name: "equipo", shared: true });
	});

	it("a write token with a list: project views of its list yes, workspace-level views no", async () => {
		const w = await world("write", true);
		const made = await createView(w.ctx, w.token, input(w));
		expect(made.name).toBe("mi vista");
		expect(
			(await updateView(w.ctx, w.token, made.id, { name: "renombrada" })).name,
		).toBe("renombrada");
		await deleteView(w.ctx, w.token, made.id);
		const wsView = await makeView(w.ctx, {
			workspaceId: w.ws.id,
			ownerId: w.ana.id,
			shared: true,
			name: "global",
		});
		expect(
			(
				await rejection(
					createView(w.ctx, w.token, input(w, { projectId: null })),
				)
			)?.code,
		).toBe("forbidden");
		expect(
			(await rejection(updateView(w.ctx, w.token, wsView.id, { name: "x" })))
				?.code,
		).toBe("forbidden");
		expect(
			(
				await rejection(
					updateView(w.ctx, w.token, wsView.id, { shared: false }),
				)
			)?.code,
		).toBe("forbidden");
		expect((await rejection(deleteView(w.ctx, w.token, wsView.id)))?.code).toBe(
			"forbidden",
		);
		expect(
			await w.ctx.db.select().from(views).where(eq(views.id, wsView.id)),
		).toHaveLength(1);
		// A view of a project outside the list does not exist for the token.
		expect(
			(
				await rejection(
					createView(w.ctx, w.token, input(w, { projectId: w.web.id })),
				)
			)?.code,
		).toBe("not_found");
	});

	it("a write token without a list may write workspace-level views", async () => {
		const w = await world("write", false);
		expect(
			(await createView(w.ctx, w.token, input(w, { projectId: null })))
				.projectId,
		).toBeNull();
	});
});

describe("I2c: markNotifications", () => {
	it("a read token cannot mark anything", async () => {
		const w = await world("read", false);
		const n = await makeNotification(w.ctx, {
			userId: w.ana.id,
			workspaceId: w.ws.id,
			taskId: w.inPul.id,
		});
		expect(
			(
				await rejection(
					markNotifications(w.ctx, w.token, w.ws.id, { all: true }),
				)
			)?.code,
		).toBe("forbidden");
		const [row] = await w.ctx.db
			.select()
			.from(notifications)
			.where(eq(notifications.id, n.id));
		expect(row?.readAt).toBeNull();
	});

	it("a write token limited to PUL marks only readable notices, by all or by id", async () => {
		const w = await world("write", true);
		const a = await makeNotification(w.ctx, {
			userId: w.ana.id,
			workspaceId: w.ws.id,
			taskId: w.inPul.id,
		});
		const b = await makeNotification(w.ctx, {
			userId: w.ana.id,
			workspaceId: w.ws.id,
			taskId: w.inWeb.id,
		});
		const readAt = async (id: string) =>
			(
				await w.ctx.db
					.select()
					.from(notifications)
					.where(eq(notifications.id, id))
			)[0]?.readAt;
		await markNotifications(w.ctx, w.token, w.ws.id, { all: true });
		expect(await readAt(a.id)).not.toBeNull();
		expect(await readAt(b.id)).toBeNull();
		await markNotifications(w.ctx, w.token, w.ws.id, { ids: [b.id] });
		expect(await readAt(b.id)).toBeNull();
		await markNotifications(w.ctx, w.session, w.ws.id, { all: true });
		expect(await readAt(b.id)).not.toBeNull();
	});
});

describe("M3: requireSession wants a real session", () => {
	it("a web actor without sessionId, a token, the system and null are refused", () => {
		const web: Actor = { kind: "user", userId: "u", via: "web" };
		expect(() => requireSession(web)).toThrow(
			expect.objectContaining({
				text: expect.objectContaining({ es: expect.stringMatching(/sesión/) }),
			}),
		);
		expect(() => requireSession({ ...web, sessionId: "s" })).not.toThrow();
		expect(() =>
			requireSession({
				...web,
				sessionId: "s",
				token: {
					id: "t",
					workspaceId: "w",
					scope: "write",
					projectIds: null,
					clientName: null,
				},
			}),
		).toThrow();
		expect(() => requireSession({ kind: "system" })).toThrow();
		expect(() => requireSession(null)).toThrow();
	});
});

describe("M4: account services refuse token actors in core", () => {
	it("profile, password, invitation acceptance and logout are forbidden", async () => {
		const w = await world("write", false);
		const inv = await seedInvitation(w.ctx, {
			workspaceId: w.ws.id,
			createdBy: w.ana.id,
		});
		const before = await w.ctx.db.query.users.findFirst({
			where: (u, { eq: e }) => e(u.id, w.ana.id),
		});
		expect(
			(await rejection(updateProfile(w.ctx, w.token, { name: "Hackeada" })))
				?.code,
		).toBe("forbidden");
		expect(
			(
				await rejection(
					changePassword(w.ctx, w.token, {
						currentPassword: "x",
						newPassword: "otra-clave-larga-1",
					}),
				)
			)?.code,
		).toBe("forbidden");
		expect(
			(await rejection(acceptInvitation(w.ctx, w.token, inv.token, {})))?.code,
		).toBe("forbidden");
		expect(
			(await rejection(logout(w.ctx, { ...w.token, sessionId: "s1" } as Actor)))
				?.code,
		).toBe("forbidden");
		const after = await w.ctx.db.query.users.findFirst({
			where: (u, { eq: e }) => e(u.id, w.ana.id),
		});
		expect(after?.name).toBe(before?.name);
		void and;
	});
});
