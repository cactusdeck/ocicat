import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import {
	makeNotification,
	makeView,
	seedLabel,
	seedProject,
	seedTask,
	seedTeam,
} from "../testing/fixtures";
import { rejection, setupTasks } from "../testing/taskFixtures";
import { listActivity } from "./activity";
import { createComment } from "./comments";
import { listLabels } from "./labels";
import { listMembers } from "./members";
import { listNotifications, unreadCount } from "./notifications";
import { listProjects } from "./projects";
import { addRelation } from "./relations";
import { getTask, listTasks } from "./taskReads";
import { listTeams } from "./teams";
import { listViews } from "./views";
import { getWorkspace, listWorkspaces } from "./workspaces";

/** A token of Ana limited to PUL (read scope unless told otherwise); WEB exists but is outside it. */
async function world(scope: "read" | "write" = "read") {
	const w = await setupTasks();
	const { ctx, ana, ws, project: pul, status } = w;
	const web = (await seedProject(ctx, { workspaceId: ws.id, key: "WEB" }))
		.project;
	const inPul = await seedTask(ctx, {
		projectId: pul.id,
		statusId: status("Por hacer").id,
		title: "in PUL",
	});
	const webStatus = await ctx.db.query.statuses.findFirst({
		where: (s, { eq }) => eq(s.projectId, web.id),
	});
	if (!webStatus) throw new Error("no status");
	const inWeb = await seedTask(ctx, {
		projectId: web.id,
		statusId: webStatus.id,
		title: "in WEB",
	});
	const token: Actor = {
		kind: "user",
		userId: ana.id,
		via: "api",
		token: {
			id: "tok",
			workspaceId: ws.id,
			scope,
			projectIds: [pul.id],
			clientName: null,
		},
	};
	const session: Actor = { kind: "user", userId: ana.id, via: "web" };
	return { ...w, web, inPul, inWeb, token, session };
}

describe("what a token may read in the workspace (R1)", () => {
	it("workspace.read: the workspace and the list of workspaces (only the token's)", async () => {
		const w = await world();
		expect((await getWorkspace(w.ctx, w.token, w.ws.id)).id).toBe(w.ws.id);
		const { seedWorkspace, seedMembership } = await import(
			"../testing/fixtures"
		);
		const other = await seedWorkspace(w.ctx);
		await seedMembership(w.ctx, {
			workspaceId: other.id,
			userId: w.ana.id,
			role: "member",
		});
		expect(
			(await listWorkspaces(w.ctx, w.session)).map((x) => x.id).sort(),
		).toEqual([w.ws.id, other.id].sort());
		expect((await listWorkspaces(w.ctx, w.token)).map((x) => x.id)).toEqual([
			w.ws.id,
		]);
		expect(
			(await rejection(getWorkspace(w.ctx, w.token, other.id)))?.code,
		).toBe("not_found");
	});

	it("member.read: members are listed WITHOUT e-mails for a token, with them for the session", async () => {
		const w = await world();
		const viaToken = await listMembers(w.ctx, w.token, w.ws.id);
		expect(viaToken.map((m) => m.user.name).sort()).toEqual(
			["Bob", w.ana.name].sort(),
		);
		for (const m of viaToken) expect(m.user.email).toBeNull();
		expect(JSON.stringify(viaToken)).not.toContain("@");
		const viaSession = await listMembers(w.ctx, w.session, w.ws.id);
		for (const m of viaSession) expect(m.user.email).toContain("@");
	});

	it("team.read: teams are listed", async () => {
		const w = await world();
		const team = await seedTeam(w.ctx, { workspaceId: w.ws.id, name: "Core" });
		expect((await listTeams(w.ctx, w.token, w.ws.id)).map((t) => t.id)).toEqual(
			[team.id],
		);
	});

	it("labels of the workspace are listed", async () => {
		const w = await world();
		const label = await seedLabel(w.ctx, { workspaceId: w.ws.id, name: "bug" });
		expect(
			(await listLabels(w.ctx, w.token, w.ws.id)).map((l) => l.id),
		).toEqual([label.id]);
	});

	it("projects, tasks and history of an outside project do not exist for the token", async () => {
		const w = await world();
		expect(
			(await listProjects(w.ctx, w.token, w.ws.id)).map((p) => p.key),
		).toEqual(["PUL"]);
		expect(
			(await listProjects(w.ctx, w.session, w.ws.id)).map((p) => p.key).sort(),
		).toEqual(["PUL", "WEB"]);
		expect(
			(await rejection(listTasks(w.ctx, w.token, { projectId: w.web.id })))
				?.code,
		).toBe("not_found");
		expect(
			(await listTasks(w.ctx, w.token, { projectId: w.project.id })).items,
		).toHaveLength(1);
		expect(
			(await rejection(getTask(w.ctx, w.token, w.ws.id, "WEB-1")))?.code,
		).toBe("not_found");
		expect(
			(await rejection(listActivity(w.ctx, w.token, w.inWeb.id)))?.code,
		).toBe("not_found");
		expect(
			(await listActivity(w.ctx, w.token, w.inPul.id)).items,
		).toBeDefined();
	});

	it("views: workspace and PUL views are listed; those of WEB are not_found; shared views of WEB never leak into the list", async () => {
		const w = await world();
		const wsView = await makeView(w.ctx, {
			workspaceId: w.ws.id,
			ownerId: w.ana.id,
			shared: true,
			name: "global",
		});
		const pulView = await makeView(w.ctx, {
			workspaceId: w.ws.id,
			projectId: w.project.id,
			ownerId: w.ana.id,
			shared: true,
			name: "pul",
		});
		await makeView(w.ctx, {
			workspaceId: w.ws.id,
			projectId: w.web.id,
			ownerId: w.ana.id,
			shared: true,
			name: "web",
		});
		expect(
			(
				await listViews(w.ctx, w.token, {
					workspaceId: w.ws.id,
					projectId: null,
				})
			).map((v) => v.id),
		).toEqual([wsView.id]);
		expect(
			(
				await listViews(w.ctx, w.token, {
					workspaceId: w.ws.id,
					projectId: w.project.id,
				})
			).map((v) => v.id),
		).toEqual([pulView.id]);
		expect(
			(
				await rejection(
					listViews(w.ctx, w.token, {
						workspaceId: w.ws.id,
						projectId: w.web.id,
					}),
				)
			)?.code,
		).toBe("not_found");
	});

	it("inbox: only notices about readable projects, and the unread count agrees", async () => {
		const w = await world();
		await makeNotification(w.ctx, {
			userId: w.ana.id,
			workspaceId: w.ws.id,
			taskId: w.inPul.id,
		});
		await makeNotification(w.ctx, {
			userId: w.ana.id,
			workspaceId: w.ws.id,
			taskId: w.inWeb.id,
		});
		const viaToken = await listNotifications(w.ctx, w.token, w.ws.id, {
			unread: true,
		});
		expect(viaToken.items.map((n) => n.task?.ref)).toEqual(["PUL-1"]);
		expect(viaToken.unread).toBe(1);
		expect(await unreadCount(w.ctx, w.token, w.ws.id)).toBe(1);
		const viaSession = await listNotifications(w.ctx, w.session, w.ws.id, {
			unread: true,
		});
		expect(viaSession.unread).toBe(2);
		// The whole list too: nothing of a project outside the token's list, not even its kind or time.
		const allViaToken = await listNotifications(w.ctx, w.token, w.ws.id, {});
		expect(allViaToken.items.map((n) => n.task?.ref)).toEqual(["PUL-1"]);
		const allViaSession = await listNotifications(
			w.ctx,
			w.session,
			w.ws.id,
			{},
		);
		expect(allViaSession.items).toHaveLength(2);
	});

	it("relations to a task of an outside project are hidden and only counted", async () => {
		const w = await world("write");
		await addRelation(w.ctx, w.session, w.inPul.id, {
			taskId: w.inWeb.id,
			type: "relates",
		});
		const viaToken = await getTask(w.ctx, w.token, w.ws.id, "PUL-1");
		expect(viaToken.relations).toEqual([]);
		expect(viaToken.hiddenRelationCount).toBe(1);
		const viaSession = await getTask(w.ctx, w.session, w.ws.id, "PUL-1");
		expect(viaSession.relations).toHaveLength(1);
		expect(viaSession.hiddenRelationCount).toBe(0);
	});

	it("a read token cannot write; a write token limited to PUL cannot write into WEB", async () => {
		const r = await world("read");
		expect(
			(
				await rejection(
					createComment(r.ctx, r.token, r.inPul.id, { body: "hello" }),
				)
			)?.code,
		).toBe("forbidden");
		const w = await world("write");
		expect(
			(await createComment(w.ctx, w.token, w.inPul.id, { body: "hello" })).body,
		).toBe("hello");
		expect(
			(
				await rejection(
					createComment(w.ctx, w.token, w.inWeb.id, { body: "hello" }),
				)
			)?.code,
		).toBe("not_found");
	});
});
