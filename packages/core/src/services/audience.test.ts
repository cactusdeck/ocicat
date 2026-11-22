import type { LiveEvent } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	memberships,
	projectMembers,
	projectTeams,
	sessions,
	users,
} from "../db/schema";
import {
	seedMembership,
	seedProject,
	seedTask,
	seedTeam,
	seedUser,
} from "../testing/fixtures";
import { as, setupTasks } from "../testing/taskFixtures";
import { sessionValid } from "./auth";
import { createAudience } from "./realtime";

const base = { actorId: null, at: 1 };
const mk = {
	task: (ws: string, projectId: string, taskId = "t"): LiveEvent => ({
		type: "task",
		op: "updated",
		workspaceId: ws,
		projectId,
		taskId,
		ref: "X-1",
		...base,
	}),
	comments: (ws: string, projectId: string): LiveEvent => ({
		type: "comments",
		workspaceId: ws,
		projectId,
		taskId: "t",
		ref: "X-1",
		...base,
	}),
	project: (
		ws: string,
		projectId: string,
		op: "updated" | "statuses" = "updated",
	): LiveEvent => ({
		type: "project",
		op,
		workspaceId: ws,
		projectId,
		...base,
	}),
	group: (
		type: "labels" | "views" | "members",
		ws: string,
		projectId: string | null,
	): LiveEvent => ({ type, workspaceId: ws, projectId, ...base }),
	notification: (ws: string): LiveEvent => ({
		type: "notification",
		workspaceId: ws,
		unread: 1,
	}),
};

/** Every kind of person the audience must tell apart, in one workspace. */
async function audienceWorld() {
	const { ctx, ana, bob, ws, project: open } = await setupTasks();
	const mkUser = async (
		name: string,
		role: "admin" | "member" | "guest" | null,
		over: Partial<Parameters<typeof seedUser>[1]> = {},
	) => {
		const u = await seedUser(ctx, { name, ...over });
		if (role)
			await seedMembership(ctx, { workspaceId: ws.id, userId: u.id, role });
		return u;
	};
	const memberDirect = bob;
	const memberTeam = await mkUser("Tim", "member");
	const memberNone = await mkUser("Nina", "member");
	const guestDirect = await mkUser("Gus", "guest");
	const guestNone = await mkUser("Gil", "guest");
	const exMember = await mkUser("Eva", null);
	const disabled = await mkUser("Dan", "member", { disabledAt: 5 });
	const instanceAdmin = await mkUser("Ian", null, { isInstanceAdmin: true });
	const team = await seedTeam(ctx, {
		workspaceId: ws.id,
		memberIds: [memberTeam.id, disabled.id],
	});
	const { project: restricted } = await seedProject(ctx, {
		workspaceId: ws.id,
		key: "SEC",
		visibility: "restricted",
	});
	await ctx.db.insert(projectMembers).values(
		[memberDirect, guestDirect, disabled].map((u) => ({
			projectId: restricted.id,
			userId: u.id,
			createdAt: 1,
		})),
	);
	await ctx.db
		.insert(projectTeams)
		.values({ projectId: restricted.id, teamId: team.id });
	return {
		ctx,
		ws,
		open,
		restricted,
		people: {
			admin: ana,
			memberDirect,
			memberTeam,
			memberNone,
			guestDirect,
			guestNone,
			exMember,
			disabled,
			instanceAdmin,
		},
	};
}

describe("Audience.canReceive: role x event matrix", () => {
	// columns: open project (task/comments/project), restricted project (same),
	// workspace-wide labels/members/views, views of the restricted project,
	// notification (never through the audience: targeted only)
	const expected = {
		admin: [true, true, true, true, false],
		memberDirect: [true, true, true, true, false],
		memberTeam: [true, true, true, true, false],
		memberNone: [true, false, true, false, false],
		guestDirect: [false, true, true, true, false],
		guestNone: [false, false, true, false, false],
		exMember: [false, false, false, false, false],
		disabled: [false, false, false, false, false],
		instanceAdmin: [true, true, true, true, false],
	} as const;

	for (const [who, cols] of Object.entries(expected)) {
		it(`${who}: ${cols.map((c) => (c ? "Y" : "n")).join(" ")}`, async () => {
			const w = await audienceWorld();
			const aud = createAudience(w.ctx);
			const id = w.people[who as keyof typeof w.people].id;
			const ev = (projectId: string) => [
				mk.task(w.ws.id, projectId),
				mk.comments(w.ws.id, projectId),
				mk.project(w.ws.id, projectId),
			];
			const got = async (events: LiveEvent[]) =>
				Promise.all(events.map((e) => aud.canReceive(id, e)));
			expect(await got(ev(w.open.id))).toEqual([cols[0], cols[0], cols[0]]);
			expect(await got(ev(w.restricted.id))).toEqual([
				cols[1],
				cols[1],
				cols[1],
			]);
			expect(
				await got([
					mk.group("labels", w.ws.id, null),
					mk.group("members", w.ws.id, null),
					mk.group("views", w.ws.id, null),
				]),
			).toEqual([cols[2], cols[2], cols[2]]);
			expect(await got([mk.group("views", w.ws.id, w.restricted.id)])).toEqual([
				cols[3],
			]);
			expect(await got([mk.notification(w.ws.id)])).toEqual([cols[4]]);
		});
	}

	it("labels and members that name a restricted project are delivered only to who can read it", async () => {
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		for (const type of ["labels", "members"] as const) {
			const ev = mk.group(type, w.ws.id, w.restricted.id);
			expect(await aud.canReceive(w.people.memberNone.id, ev)).toBe(false);
			expect(await aud.canReceive(w.people.guestNone.id, ev)).toBe(false);
			expect(await aud.canReceive(w.people.admin.id, ev)).toBe(true);
			expect(await aud.canReceive(w.people.memberDirect.id, ev)).toBe(true);
		}
	});

	it("a member of another workspace receives nothing of this one", async () => {
		const w = await audienceWorld();
		const other = await seedUser(w.ctx);
		const aud = createAudience(w.ctx);
		expect(await aud.canReceive(other.id, mk.task(w.ws.id, w.open.id))).toBe(
			false,
		);
		expect(
			await aud.canReceive(other.id, mk.group("labels", w.ws.id, null)),
		).toBe(false);
	});

	it("an unknown project id is never delivered (not even to an admin)", async () => {
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		expect(
			await aud.canReceive(w.people.admin.id, mk.task(w.ws.id, "ghost")),
		).toBe(false);
	});

	it("archived projects are still readable", async () => {
		const w = await audienceWorld();
		const { project: old } = await seedProject(w.ctx, {
			workspaceId: w.ws.id,
			key: "OLD",
			archivedAt: 1,
		});
		const aud = createAudience(w.ctx);
		expect(
			await aud.canReceive(w.people.memberNone.id, mk.project(w.ws.id, old.id)),
		).toBe(true);
	});

	it("a `subscription` event goes only to who can read its project", async () => {
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		const ev = (projectId: string, taskId: string | null): LiveEvent => ({
			type: "subscription",
			workspaceId: w.ws.id,
			projectId,
			taskId,
			at: 1,
		});
		for (const taskId of ["t", null]) {
			expect(
				await aud.canReceive(
					w.people.memberDirect.id,
					ev(w.restricted.id, taskId),
				),
			).toBe(true);
			expect(
				await aud.canReceive(
					w.people.memberNone.id,
					ev(w.restricted.id, taskId),
				),
			).toBe(false);
			expect(
				await aud.canReceive(w.people.memberNone.id, ev(w.open.id, taskId)),
			).toBe(true);
		}
	});
});

describe("Audience cache: forget, invalidation by event, TTL", () => {
	it("forget(user, ws) takes effect on the very next canReceive", async () => {
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		const bob = w.people.memberDirect.id;
		const ev = mk.task(w.ws.id, w.restricted.id);
		expect(await aud.canReceive(bob, ev)).toBe(true);
		await w.ctx.db.delete(projectMembers).where(eq(projectMembers.userId, bob));
		// cached: still true until someone says access changed
		expect(await aud.canReceive(bob, ev)).toBe(true);
		aud.forget(bob, w.ws.id);
		expect(await aud.canReceive(bob, ev)).toBe(false);
	});

	it("forget(user) clears every workspace of that person; forget() clears all; forget(undefined, ws) one workspace", async () => {
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		const { people } = w;
		for (const p of [people.admin, people.memberDirect])
			await aud.canReceive(p.id, mk.task(w.ws.id, w.open.id));
		expect(aud.size()).toBe(2);
		aud.forget(people.admin.id);
		expect(aud.size()).toBe(1);
		aud.forget(undefined, "other-workspace");
		expect(aud.size()).toBe(1);
		aud.forget(undefined, w.ws.id);
		expect(aud.size()).toBe(0);
		await aud.canReceive(people.admin.id, mk.task(w.ws.id, w.open.id));
		aud.forget();
		expect(aud.size()).toBe(0);
	});

	it("a removal through setProjectAccess alone is seen by the next event (project access clears the whole workspace)", async () => {
		const { setProjectAccess } = await import("./projects");
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		const bob = w.people.memberDirect.id;
		const tim = w.people.memberTeam.id;
		const ev = mk.task(w.ws.id, w.restricted.id);
		expect(await aud.canReceive(bob, ev)).toBe(true);
		expect(await aud.canReceive(tim, ev)).toBe(true);
		w.ctx.published.length = 0;
		await setProjectAccess(w.ctx, as(w.people.admin.id), w.restricted.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [w.people.guestDirect.id],
		});
		const accessEvent = w.ctx.published.map((i) => i.event)[0];
		expect(accessEvent).toMatchObject({ type: "project", op: "access" });
		if (!accessEvent) throw new Error("no event");
		// nobody called forget: the access event itself empties the cache
		expect(await aud.canReceive(bob, accessEvent)).toBe(false);
		expect(await aud.canReceive(tim, ev)).toBe(false);
		expect(await aud.canReceive(bob, ev)).toBe(false);
		expect(await aud.canReceive(w.people.guestDirect.id, ev)).toBe(true);
	});

	it("project created/archived/unarchived/access and members events clear every person of that workspace only", async () => {
		const w = await audienceWorld();
		const other = await setupTasks();
		const aud = createAudience(w.ctx);
		const prime = async () => {
			for (const p of [w.people.admin, w.people.memberNone])
				await aud.canReceive(p.id, mk.task(w.ws.id, w.open.id));
		};
		const clearing: LiveEvent[] = [
			{
				type: "project",
				op: "created",
				workspaceId: w.ws.id,
				projectId: "x",
				...base,
			},
			{
				type: "project",
				op: "archived",
				workspaceId: w.ws.id,
				projectId: "x",
				...base,
			},
			{
				type: "project",
				op: "unarchived",
				workspaceId: w.ws.id,
				projectId: "x",
				...base,
			},
			{
				type: "project",
				op: "access",
				workspaceId: w.ws.id,
				projectId: "x",
				...base,
			},
			mk.group("members", w.ws.id, null),
		];
		for (const e of clearing) {
			await prime();
			expect(aud.size()).toBe(2);
			aud.observe(e);
			expect(aud.size()).toBe(0);
		}
		// other kinds, and other workspaces, leave the cache alone
		await prime();
		for (const e of [
			mk.task(w.ws.id, w.open.id),
			mk.comments(w.ws.id, w.open.id),
			mk.project(w.ws.id, w.open.id),
			mk.project(w.ws.id, w.open.id, "statuses"),
			mk.group("labels", w.ws.id, null),
			mk.group("views", w.ws.id, null),
			mk.notification(w.ws.id),
			mk.group("members", other.ws.id, null),
		])
			aud.observe(e);
		expect(aud.size()).toBe(2);
	});

	it("a new project becomes visible after its `created` event, not before", async () => {
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		const nina = w.people.memberNone.id;
		await aud.canReceive(nina, mk.task(w.ws.id, w.open.id));
		const { project: fresh } = await seedProject(w.ctx, {
			workspaceId: w.ws.id,
			key: "NEW",
		});
		expect(await aud.canReceive(nina, mk.task(w.ws.id, fresh.id))).toBe(false);
		const created: LiveEvent = {
			type: "project",
			op: "created",
			workspaceId: w.ws.id,
			projectId: fresh.id,
			...base,
		};
		expect(await aud.canReceive(nina, created)).toBe(true);
	});

	it("the same event object clears once (delivering to N people does not refill N times)", async () => {
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		const e = mk.group("members", w.ws.id, null);
		const ids = [
			w.people.admin.id,
			w.people.memberNone.id,
			w.people.guestNone.id,
		];
		for (const id of ids) await aud.canReceive(id, e);
		expect(aud.size()).toBe(3);
	});

	it("entries expire after the TTL (REVALIDATE_MS) without anyone calling forget", async () => {
		const { REVALIDATE_MS } = await import("@cactusdeck/pulso-shared");
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		const nina = w.people.memberNone.id;
		const ev = mk.task(w.ws.id, w.open.id);
		expect(await aud.canReceive(nina, ev)).toBe(true);
		await w.ctx.db.delete(memberships).where(eq(memberships.userId, nina));
		w.ctx.advance(REVALIDATE_MS - 1);
		expect(await aud.canReceive(nina, ev)).toBe(true);
		w.ctx.advance(1);
		expect(await aud.canReceive(nina, ev)).toBe(false);
	});

	it("sweep drops expired entries nobody asked about again (no unbounded growth)", async () => {
		const { REVALIDATE_MS } = await import("@cactusdeck/pulso-shared");
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		for (const p of Object.values(w.people))
			await aud.canReceive(p.id, mk.task(w.ws.id, w.open.id));
		expect(aud.size()).toBe(9);
		w.ctx.advance(REVALIDATE_MS - 1);
		aud.sweep();
		expect(aud.size()).toBe(9);
		w.ctx.advance(1);
		aud.sweep();
		expect(aud.size()).toBe(0);
	});

	it("an answer computed before a forget is never stored (the fill is redone)", async () => {
		const w = await audienceWorld();
		const bob = w.people.memberDirect.id;
		const { project: second } = await seedProject(w.ctx, {
			workspaceId: w.ws.id,
			key: "SE2",
			visibility: "restricted",
		});
		await w.ctx.db
			.insert(projectMembers)
			.values({ projectId: second.id, userId: bob, createdAt: 1 });
		// stop the fill at its third project.read, after the grants were read
		let reads = 0;
		let release: () => void = () => undefined;
		const gate = new Promise<void>((r) => {
			release = r;
		});
		let reached: () => void = () => undefined;
		const waiting = new Promise<void>((r) => {
			reached = r;
		});
		w.ctx.policies = [
			async ({ action }, next) => {
				if (action === "project.read" && ++reads === 3) {
					reached();
					await gate;
				}
				return next();
			},
		];
		const aud = createAudience(w.ctx);
		const pending = aud.canReceive(bob, mk.task(w.ws.id, second.id));
		await waiting;
		await w.ctx.db.delete(projectMembers).where(eq(projectMembers.userId, bob));
		aud.forget(bob, w.ws.id);
		release();
		expect(await pending).toBe(false);
		expect(await aud.canReceive(bob, mk.task(w.ws.id, w.restricted.id))).toBe(
			false,
		);
	});
});

describe("Audience cache: number of queries", () => {
	it("a fill costs a fixed number of queries, the same with 1 or 30 projects; hits cost none", async () => {
		const { countQueries } = await import("../testing/queryCount");
		const small = await audienceWorld();
		const big = await audienceWorld();
		for (let i = 0; i < 30; i++)
			await seedProject(big.ctx, {
				workspaceId: big.ws.id,
				key: `Z${i}`,
				visibility: i % 2 ? "restricted" : "workspace",
			});
		const fill = async (w: typeof small) => {
			const aud = createAudience(w.ctx);
			const id = w.people.memberTeam.id;
			const ev = mk.task(w.ws.id, w.restricted.id);
			const first = await countQueries(w.ctx, () => aud.canReceive(id, ev));
			const again = await countQueries(w.ctx, () => aud.canReceive(id, ev));
			const otherEvent = await countQueries(w.ctx, () =>
				aud.canReceive(id, mk.group("labels", w.ws.id, null)),
			);
			return [first.queries, again.queries, otherEvent.queries];
		};
		const a = await fill(small);
		const b = await fill(big);
		expect(a).toEqual(b);
		expect(a[0]).toBeGreaterThan(0);
		expect(a[0]).toBe(8);
		expect(a[1]).toBe(0);
		expect(a[2]).toBe(0);
	});

	it("concurrent canReceive calls for one person share a single fill", async () => {
		const { countQueries } = await import("../testing/queryCount");
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		const id = w.people.memberTeam.id;
		const ev = mk.task(w.ws.id, w.restricted.id);
		const one = await countQueries(w.ctx, () =>
			createAudience(w.ctx).canReceive(id, ev),
		);
		aud.forget();
		const many = await countQueries(w.ctx, () =>
			Promise.all([1, 2, 3, 4, 5].map(() => aud.canReceive(id, ev))),
		);
		expect(many.queries).toBe(one.queries);
		expect(many.result).toEqual([true, true, true, true, true]);
	});
});

describe("Audience.stillAllowed and sessionValid", () => {
	async function withSession(
		w: Awaited<ReturnType<typeof audienceWorld>>,
		userId: string,
		over: Partial<typeof sessions.$inferInsert> = {},
	) {
		const id = w.ctx.newId();
		await w.ctx.db.insert(sessions).values({
			id,
			tokenHash: `h-${id}`,
			userId,
			createdAt: w.ctx.now(),
			expiresAt: w.ctx.now() + 100_000,
			lastSeenAt: w.ctx.now(),
			userAgent: null,
			...over,
		});
		return id;
	}

	it("true for admin, member, guest (with a live session) and instance admin", async () => {
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		for (const who of [
			"admin",
			"memberDirect",
			"memberNone",
			"guestNone",
			"instanceAdmin",
		] as const) {
			const p = w.people[who];
			const sid = await withSession(w, p.id);
			expect(await aud.stillAllowed(p.id, w.ws.id, sid)).toBe(true);
		}
	});

	it("false for ex-member, disabled person, unknown session, someone else's session, expired session, unknown workspace", async () => {
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		const { people } = w;
		const exSid = await withSession(w, people.exMember.id);
		expect(await aud.stillAllowed(people.exMember.id, w.ws.id, exSid)).toBe(
			false,
		);
		const disSid = await withSession(w, people.disabled.id);
		expect(await aud.stillAllowed(people.disabled.id, w.ws.id, disSid)).toBe(
			false,
		);
		expect(await aud.stillAllowed(people.admin.id, w.ws.id, "nope")).toBe(
			false,
		);
		const adminSid = await withSession(w, people.admin.id);
		expect(
			await aud.stillAllowed(people.memberNone.id, w.ws.id, adminSid),
		).toBe(false);
		const old = await withSession(w, people.memberNone.id, {
			expiresAt: w.ctx.now(),
		});
		expect(await aud.stillAllowed(people.memberNone.id, w.ws.id, old)).toBe(
			false,
		);
		const ok = await withSession(w, people.memberNone.id);
		expect(await aud.stillAllowed(people.memberNone.id, "ghost", ok)).toBe(
			false,
		);
		expect(await aud.stillAllowed(people.instanceAdmin.id, "ghost", ok)).toBe(
			false,
		);
	});

	it("turns false the moment the session is deleted, the person is removed or disabled (never cached)", async () => {
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		const nina = w.people.memberNone;
		const sid = await withSession(w, nina.id);
		expect(await aud.stillAllowed(nina.id, w.ws.id, sid)).toBe(true);
		await w.ctx.db
			.update(users)
			.set({ disabledAt: 1 })
			.where(eq(users.id, nina.id));
		expect(await aud.stillAllowed(nina.id, w.ws.id, sid)).toBe(false);
		await w.ctx.db
			.update(users)
			.set({ disabledAt: null })
			.where(eq(users.id, nina.id));
		expect(await aud.stillAllowed(nina.id, w.ws.id, sid)).toBe(true);
		await w.ctx.db.delete(memberships).where(eq(memberships.userId, nina.id));
		expect(await aud.stillAllowed(nina.id, w.ws.id, sid)).toBe(false);
		await w.ctx.db.delete(sessions).where(eq(sessions.id, sid));
		expect(await sessionValid(w.ctx, sid)).toBe(false);
	});

	it("never extends or writes the session", async () => {
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		const sid = await withSession(w, w.people.admin.id, {
			lastSeenAt: 1,
			expiresAt: w.ctx.now() + 1_000,
		});
		const before = await w.ctx.db
			.select()
			.from(sessions)
			.where(eq(sessions.id, sid));
		w.ctx.advance(500);
		expect(await aud.stillAllowed(w.people.admin.id, w.ws.id, sid)).toBe(true);
		expect(await sessionValid(w.ctx, sid)).toBe(true);
		const after = await w.ctx.db
			.select()
			.from(sessions)
			.where(eq(sessions.id, sid));
		expect(after).toEqual(before);
	});
});

describe("Audience.resolveScope / canSee (presence scopes)", () => {
	it("resolves readable projects and tasks to their project; everything else is null", async () => {
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		const [st] = await w.ctx.db.query.statuses.findMany({
			where: (t, { eq: e }) => e(t.projectId, w.restricted.id),
			limit: 1,
		});
		if (!st) throw new Error("no status");
		const task = await seedTask(w.ctx, {
			projectId: w.restricted.id,
			statusId: st.id,
		});
		const gone = await seedTask(w.ctx, {
			projectId: w.restricted.id,
			statusId: st.id,
			deletedAt: 3,
		});
		const nina = w.people.memberNone.id;
		const bob = w.people.memberDirect.id;
		expect(
			await aud.resolveScope(bob, w.ws.id, { projectId: w.restricted.id }),
		).toEqual({
			scope: { projectId: w.restricted.id },
			workspaceId: w.ws.id,
			projectId: w.restricted.id,
		});
		expect(await aud.resolveScope(bob, w.ws.id, { taskId: task.id })).toEqual({
			scope: { taskId: task.id },
			workspaceId: w.ws.id,
			projectId: w.restricted.id,
		});
		expect(
			await aud.resolveScope(nina, w.ws.id, { projectId: w.restricted.id }),
		).toBeNull();
		expect(
			await aud.resolveScope(nina, w.ws.id, { taskId: task.id }),
		).toBeNull();
		expect(
			await aud.resolveScope(bob, w.ws.id, { taskId: gone.id }),
		).toBeNull();
		expect(
			await aud.resolveScope(bob, w.ws.id, { taskId: "ghost" }),
		).toBeNull();
		expect(
			await aud.resolveScope(bob, w.ws.id, { projectId: "ghost" }),
		).toBeNull();
		expect(
			await aud.resolveScope(bob, "other-ws", { projectId: w.restricted.id }),
		).toBeNull();
	});

	it("canSee answers from the cache", async () => {
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		expect(
			await aud.canSee(w.people.memberNone.id, w.ws.id, w.restricted.id),
		).toBe(false);
		expect(
			await aud.canSee(w.people.memberTeam.id, w.ws.id, w.restricted.id),
		).toBe(true);
	});

	it("an unreadable here never shows in a snapshot", async () => {
		const { createPresence } = await import("./presence");
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		const pr = createPresence(w.ctx.now);
		const scope = { projectId: w.restricted.id };
		for (const [conn, who] of [
			["c1", w.people.memberNone],
			["c2", w.people.memberTeam],
		] as const) {
			const r = await aud.resolveScope(who.id, w.ws.id, scope);
			pr.here(conn, who.id, r ? [r.scope] : []);
		}
		expect(pr.snapshot(scope).map((p) => p.userId)).toEqual([
			w.people.memberTeam.id,
		]);
	});
});

describe("Audience.canReceive: the ext event", () => {
	const ext = (ws: string, projectId?: string): LiveEvent => ({
		type: "ext",
		ext: "sample",
		name: "notes",
		workspaceId: ws,
		...(projectId ? { projectId } : {}),
		ids: ["n1"],
		at: 1,
	});

	it("of a project goes only to who reads that project; without one, to who reads the workspace", async () => {
		const w = await audienceWorld();
		const aud = createAudience(w.ctx);
		const got = (who: keyof typeof w.people, ev: LiveEvent) =>
			aud.canReceive(w.people[who].id, ev);
		expect(await got("guestNone", ext(w.ws.id, w.restricted.id))).toBe(false);
		expect(await got("memberNone", ext(w.ws.id, w.restricted.id))).toBe(false);
		expect(await got("guestDirect", ext(w.ws.id, w.restricted.id))).toBe(true);
		expect(await got("admin", ext(w.ws.id, w.restricted.id))).toBe(true);
		expect(await got("guestNone", ext(w.ws.id, w.open.id))).toBe(false);
		expect(await got("memberNone", ext(w.ws.id, w.open.id))).toBe(true);
		expect(await got("guestNone", ext(w.ws.id))).toBe(true);
		expect(await got("exMember", ext(w.ws.id))).toBe(false);
	});
});
