import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import {
	seedLabel,
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { createAgent } from "./agents";
import { maskEmail, resolveRefs } from "./refs";

function validOf<T>(e: { details?: Record<string, unknown> } | null): T[] {
	const v = e?.details?.valid;
	if (!Array.isArray(v)) throw new Error("no valid list");
	return v as T[];
}

async function world() {
	const w = await setupTasks();
	const { ctx, ana, bob, ws, project: pul, status } = w;
	const web = (
		await seedProject(ctx, {
			workspaceId: ws.id,
			key: "WEB",
			name: "Web Site",
		})
	).project;
	const task = await seedTask(ctx, {
		projectId: pul.id,
		statusId: status("Por hacer").id,
		title: "One more",
	});
	const bug = await seedLabel(ctx, { workspaceId: ws.id, name: "Bug" });
	const accent = await seedLabel(ctx, { workspaceId: ws.id, name: "Diseño" });
	const token = (
		projectIds: string[] | null,
		userId = ana.id,
		scope: "read" | "write" = "write",
	): Actor => ({
		kind: "user",
		userId,
		via: "mcp",
		token: { id: "t", workspaceId: ws.id, scope, projectIds, clientName: null },
	});
	return { ...w, web, task, bug, accent, token, a: as(ana.id), b: as(bob.id) };
}

describe("resolveRefs", () => {
	it("resolves a task by key (any case, old key) and by id", async () => {
		const { ctx, a, ws, task, project } = await world();
		const r = await resolveRefs(ctx, a, ws.id, { task: "pul-1" });
		expect(r.task?.id).toBe(task.id);
		expect(r.project?.id).toBe(project.id);
		expect((await resolveRefs(ctx, a, ws.id, { task: task.id })).task?.id).toBe(
			task.id,
		);
		const { projectKeys } = await import("../db/schema");
		await ctx.db.insert(projectKeys).values({
			workspaceId: ws.id,
			key: "OLD",
			projectId: project.id,
			createdAt: 1,
		});
		expect((await resolveRefs(ctx, a, ws.id, { task: "OLD-1" })).task?.id).toBe(
			task.id,
		);
	});

	it("unknown task: validation with field, no valid list", async () => {
		const { ctx, a, ws } = await world();
		const e = await rejection(resolveRefs(ctx, a, ws.id, { task: "PUL-99" }));
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("task");
		expect(e?.details?.valid).toEqual([]);
	});

	it("resolves a project by key, name without accents/case, and id", async () => {
		const { ctx, a, ws, web, project } = await world();
		for (const ref of ["web", "WEB", "web site", "WÉB Sïte", web.id])
			expect(
				(await resolveRefs(ctx, a, ws.id, { project: ref })).project?.id,
			).toBe(web.id);
		expect(
			(await resolveRefs(ctx, a, ws.id, { project: "pul" })).project?.id,
		).toBe(project.id);
	});

	it("unknown project lists the readable ones", async () => {
		const { ctx, a, ws } = await world();
		const e = await rejection(
			resolveRefs(ctx, a, ws.id, { project: "nothing" }),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("project");
		const valid = e?.details?.valid as {
			id: string;
			name: string;
			hint: string;
		}[];
		expect(valid.map((v) => v.hint).sort()).toEqual(["PUL", "WEB"]);
	});

	it("people: me/yo, e-mail, name (accents, case), id", async () => {
		const { ctx, a, ws, ana, bob } = await world();
		const luz = await seedUser(ctx, { name: "Lúz Peña", email: "luz@x.com" });
		await seedMembership(ctx, { workspaceId: ws.id, userId: luz.id });
		const r = await resolveRefs(ctx, a, ws.id, {
			people: ["me", "YO", bob.email as string, "LUZ pena", ana.id],
		});
		expect(r.people).toEqual([ana.id, bob.id, luz.id]);
	});

	it("ambiguous 'Ana' lists both, e-mails masked", async () => {
		const { ctx, a, ws, ana } = await world();
		const ana2 = await seedUser(ctx, { name: "ana", email: "zeta@x.com" });
		await seedMembership(ctx, { workspaceId: ws.id, userId: ana2.id });
		await ctx.db
			.update((await import("../db/schema")).users)
			.set({ name: "Ana" })
			.where(
				(await import("drizzle-orm")).eq(
					(await import("../db/schema")).users.id,
					ana.id,
				),
			);
		const e = await rejection(resolveRefs(ctx, a, ws.id, { people: ["Ana"] }));
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("people");
		const valid = e?.details?.valid as { id: string; hint: string }[];
		expect(valid).toHaveLength(2);
		expect(valid.map((v) => v.id).sort()).toEqual([ana.id, ana2.id].sort());
		expect(valid.find((v) => v.id === ana2.id)?.hint).toBe("z***@x.com");
		expect(JSON.stringify(e?.details)).not.toContain("zeta@x.com");
	});

	it("unknown person lists members (masked), never people of other workspaces", async () => {
		const { ctx, a, ws } = await world();
		const out = await seedUser(ctx, { name: "Forastera", email: "f@out.com" });
		const e = await rejection(
			resolveRefs(ctx, a, ws.id, { people: ["forastera"] }),
		);
		expect(e?.details?.field).toBe("people");
		const text = JSON.stringify(e?.details);
		expect(text).not.toContain(out.id);
		expect(text).not.toContain("f@out.com");
		const byEmail = await rejection(
			resolveRefs(ctx, a, ws.id, { people: ["f@out.com"] }),
		);
		expect(byEmail?.code).toBe("validation");
	});

	it("agents resolve as people, with a hint", async () => {
		const { ctx, a, ana, ws } = await world();
		const bot = await createAgent(ctx, as(ana.id), {
			workspaceId: ws.id,
			name: "Triage bot",
		});
		const r = await resolveRefs(ctx, a, ws.id, { people: ["triage BOT"] });
		expect(r.people).toEqual([bot.id]);
	});

	it("a token never matches or lists disabled people", async () => {
		const { ctx, a, ws } = await world();
		const gone = await seedUser(ctx, {
			name: "Gone",
			email: "g@x.com",
			disabledAt: 1,
		});
		await seedMembership(ctx, { workspaceId: ws.id, userId: gone.id });
		const e = await rejection(resolveRefs(ctx, a, ws.id, { people: ["gone"] }));
		expect(e?.code).toBe("validation");
		expect(JSON.stringify(e?.details)).not.toContain(gone.id);
	});

	it("status by name inside the task's project, or the given project", async () => {
		const { ctx, a, ws, status, web, task } = await world();
		const r = await resolveRefs(ctx, a, ws.id, {
			task: "PUL-1",
			status: "por hacer",
		});
		expect(r.statusId).toBe(status("Por hacer").id);
		const r2 = await resolveRefs(ctx, a, ws.id, {
			project: "WEB",
			status: "Por hacer",
		});
		expect(r2.project?.id).toBe(web.id);
		expect(r2.statusId).not.toBe(status("Por hacer").id);
		expect(task.id).toBeTruthy();
	});

	it("status missing in that project lists that project's statuses only", async () => {
		const { ctx, a, ws } = await world();
		const e = await rejection(
			resolveRefs(ctx, a, ws.id, { project: "WEB", status: "Hecho!" }),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("status");
		const valid = e?.details?.valid as { id: string; name: string }[];
		expect(valid.map((v) => v.name)).toContain("Por hacer");
		const statuses = await ctx.db.query.statuses.findMany();
		const webIds = new Set(
			statuses
				.filter((s) => valid.some((v) => v.id === s.id))
				.map((s) => s.projectId),
		);
		expect(webIds.size).toBe(1);
	});

	it("status without any project is a validation error naming the field", async () => {
		const { ctx, a, ws } = await world();
		const e = await rejection(resolveRefs(ctx, a, ws.id, { status: "Hecho" }));
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("status");
	});

	it("labels by name (accents/case) and id; unknown lists the labels", async () => {
		const { ctx, a, ws, bug, accent } = await world();
		const r = await resolveRefs(ctx, a, ws.id, {
			labels: ["BUG", "diseno", bug.id],
		});
		expect(r.labels).toEqual([bug.id, accent.id]);
		const e = await rejection(resolveRefs(ctx, a, ws.id, { labels: ["zzz"] }));
		expect(e?.details?.field).toBe("labels");
		expect(validOf<{ name: string }>(e).map((v) => v.name)).toEqual([
			"Bug",
			"Diseño",
		]);
	});

	it("caps valid at 20 options", async () => {
		const { ctx, a, ws } = await world();
		for (let i = 0; i < 25; i++)
			await seedLabel(ctx, { workspaceId: ws.id, name: `L${i}` });
		const e = await rejection(resolveRefs(ctx, a, ws.id, { labels: ["nope"] }));
		expect(validOf<unknown>(e).length).toBe(20);
	});

	it("custom field names for the error", async () => {
		const { ctx, a, ws } = await world();
		const e = await rejection(
			resolveRefs(
				ctx,
				a,
				ws.id,
				{ people: ["nobody"] },
				{ fields: { people: "assignees" } },
			),
		);
		expect(e?.details?.field).toBe("assignees");
	});
});

describe("resolveRefs never reaches outside what the actor reads (R1)", () => {
	it("restricted project: hidden from a member, in no valid list, as if missing", async () => {
		const { ctx, b, ws } = await world();
		const secret = (
			await seedProject(ctx, {
				workspaceId: ws.id,
				key: "SEC",
				name: "Secret",
				visibility: "restricted",
			})
		).project;
		const { projects } = await import("../db/schema");
		const hidden = await rejection(
			resolveRefs(ctx, b, ws.id, { project: "SEC" }),
		);
		const missing = await rejection(
			resolveRefs(ctx, b, ws.id, { project: "ZZZ" }),
		);
		expect(hidden?.code).toBe("validation");
		expect(hidden?.message).toBe(missing?.message?.replace("ZZZ", "SEC"));
		for (const e of [hidden, missing])
			expect(JSON.stringify(e?.details)).not.toMatch(/SEC|Secret/);
		expect(
			(await resolveRefs(ctx, b, ws.id, { project: "WEB" })).project?.key,
		).toBe("WEB");
		void secret;
		void projects;
	});

	it("restricted task and its statuses are invisible too", async () => {
		const { ctx, b, ws } = await world();
		const sec = (
			await seedProject(ctx, {
				workspaceId: ws.id,
				key: "SEC",
				visibility: "restricted",
			})
		).project;
		const st = await ctx.db.query.statuses.findFirst({
			where: (s, { eq }) => eq(s.projectId, sec.id),
		});
		await seedTask(ctx, { projectId: sec.id, statusId: st?.id ?? "" });
		const t = await rejection(resolveRefs(ctx, b, ws.id, { task: "SEC-1" }));
		expect(t?.code).toBe("validation");
		const s = await rejection(
			resolveRefs(ctx, b, ws.id, { project: "SEC", status: "Por hacer" }),
		);
		expect(s?.details?.field).toBe("project");
	});

	it("token limited to PUL: WEB resolves nowhere (task, project, status, valid)", async () => {
		const { ctx, token, ws, project, web } = await world();
		const t = token([project.id]);
		const wst = await ctx.db.query.statuses.findFirst({
			where: (s, { eq }) => eq(s.projectId, web.id),
		});
		await seedTask(ctx, { projectId: web.id, statusId: wst?.id ?? "" });
		for (const refs of [
			{ task: "WEB-1" },
			{ project: "WEB" },
			{ project: "Web Site", status: "Por hacer" },
		]) {
			const e = await rejection(resolveRefs(ctx, t, ws.id, refs));
			expect(e?.code).toBe("validation");
			expect(JSON.stringify(e?.details)).not.toMatch(/WEB|Site/);
		}
		const list = await rejection(resolveRefs(ctx, t, ws.id, { project: "zz" }));
		expect(validOf<{ hint: string }>(list).map((v) => v.hint)).toEqual(["PUL"]);
		expect(
			(await resolveRefs(ctx, t, ws.id, { project: "pul" })).project?.id,
		).toBe(project.id);
	});

	it("token of workspace A gets nothing in workspace B", async () => {
		const { ctx, token } = await world();
		const { seedWorkspace } = await import("../testing/fixtures");
		const other = await seedWorkspace(ctx);
		const e = await rejection(
			resolveRefs(ctx, token(null), other.id, { project: "PUL" }),
		);
		expect(e?.code).toBe("not_found");
	});

	it("a person outside the workspace cannot resolve it", async () => {
		const { ctx, ws } = await world();
		const out = await seedUser(ctx, {});
		const e = await rejection(
			resolveRefs(ctx, as(out.id), ws.id, { people: ["me"] }),
		);
		expect(e?.code).toBe("not_found");
	});

	it("a guest only resolves themself among people", async () => {
		const { ctx, ws, ana } = await world();
		const g = await seedUser(ctx, { name: "Invitada", email: "g@x.com" });
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: g.id,
			role: "guest",
		});
		expect(
			(await resolveRefs(ctx, as(g.id), ws.id, { people: ["yo"] })).people,
		).toEqual([g.id]);
		const e = await rejection(
			resolveRefs(ctx, as(g.id), ws.id, { people: ["Ana"] }),
		);
		expect(e?.code).toBe("validation");
		expect(JSON.stringify(e?.details)).not.toContain(ana.id);
	});
});

describe("maskEmail (final wave M11)", () => {
	it("works on code points and hides a one-character local part entirely", () => {
		expect(maskEmail("zeta@x.com")).toBe("z***@x.com");
		expect(maskEmail("a@x.com")).toBe("***@x.com");
		// An emoji is one character, never split into half a surrogate pair.
		expect(maskEmail("😀ana@x.com")).toBe("😀***@x.com");
		expect(maskEmail("😀@x.com")).toBe("***@x.com");
		expect(maskEmail("@x.com")).toBe("***");
		expect(maskEmail(null)).toBe("agent");
	});
});
