import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	notifications,
	projectMembers,
	projects,
	tasks,
	users,
} from "../db/schema";
import {
	makeNotification,
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { countQueries } from "../testing/queryCount";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import {
	listNotifications,
	markNotifications,
	purgeNotifications,
	unreadCount,
} from "./notifications";
import { readableProjectIds } from "./projects";

type TxClient = {
	transaction: (...a: unknown[]) => Promise<{
		execute: (...a: unknown[]) => Promise<unknown>;
	}>;
};

/** SQL text of every statement run inside transactions while `run` works. */
async function txStatements(
	ctx: Parameters<typeof countQueries>[0],
	run: () => Promise<unknown>,
): Promise<string[]> {
	const client = (ctx.db as unknown as { $client: TxClient }).$client;
	const original = client.transaction;
	const seen: string[] = [];
	client.transaction = async (...args) => {
		const t = await original.apply(client, args);
		const exec = t.execute;
		t.execute = (...a: unknown[]) => {
			const q = a[0];
			seen.push(typeof q === "string" ? q : String((q as { sql: string }).sql));
			return exec.apply(t, a);
		};
		return t;
	};
	try {
		await run();
	} finally {
		client.transaction = original;
	}
	return seen;
}

const oid = (n: number) => `${String(n).padStart(10, "0")}-x`;

async function setup() {
	const s = await setupTasks();
	const task = await seedTask(s.ctx, {
		projectId: s.project.id,
		statusId: s.status("Por hacer").id,
		title: "Quokka secreto",
	});
	return { ...s, task };
}
type S = Awaited<ReturnType<typeof setup>>;

const give = (
	s: S,
	n: number,
	extra: Partial<typeof notifications.$inferInsert> = {},
) =>
	makeNotification(s.ctx, {
		id: oid(n),
		userId: s.bob.id,
		workspaceId: s.ws.id,
		taskId: s.task.id,
		actorId: s.ana.id,
		createdAt: n,
		...extra,
	});

describe("listNotifications", () => {
	it("lists newest first with task, project and actor", async () => {
		const s = await setup();
		await give(s, 1, { kind: "assigned" });
		await give(s, 2, { kind: "comment" });
		const page = await listNotifications(s.ctx, as(s.bob.id), s.ws.slug, {
			limit: 30,
		});
		expect(page.items.map((i) => i.id)).toEqual([oid(2), oid(1)]);
		expect(page.unread).toBe(2);
		expect(page.nextCursor).toBeNull();
		expect(page.items[0]).toMatchObject({
			kind: "comment",
			workspaceId: s.ws.id,
			readAt: null,
			actor: { id: s.ana.id, name: "Ana" },
			task: {
				id: s.task.id,
				ref: "PUL-1",
				title: "Quokka secreto",
				project: { id: s.project.id, key: "PUL" },
			},
		});
	});
	it("accepts the workspace id as well as the slug", async () => {
		const s = await setup();
		await give(s, 1);
		const page = await listNotifications(s.ctx, as(s.bob.id), s.ws.id, {
			limit: 30,
		});
		expect(page.items).toHaveLength(1);
	});
	it("pages two at a time without repeats, and the unread filter filters", async () => {
		const s = await setup();
		for (const n of [1, 2, 3, 4, 5])
			await give(s, n, n === 4 ? { readAt: 9 } : {});
		const seen: string[] = [];
		let cursor: string | undefined;
		for (let i = 0; i < 5; i++) {
			const p = await listNotifications(s.ctx, as(s.bob.id), s.ws.id, {
				limit: 2,
				cursor,
			});
			seen.push(...p.items.map((x) => x.id));
			expect(p.unread).toBe(4);
			if (!p.nextCursor) break;
			cursor = p.nextCursor;
		}
		expect(seen).toEqual([oid(5), oid(4), oid(3), oid(2), oid(1)]);
		const unread = await listNotifications(s.ctx, as(s.bob.id), s.ws.id, {
			limit: 30,
			unread: true,
		});
		expect(unread.items.map((x) => x.id)).toEqual([
			oid(5),
			oid(3),
			oid(2),
			oid(1),
		]);
	});
	it("rejects a malformed cursor as validation", async () => {
		const s = await setup();
		const e = await rejection(
			listNotifications(s.ctx, as(s.bob.id), s.ws.id, {
				limit: 5,
				cursor: "***",
			}),
		);
		expect(e?.code).toBe("validation");
	});
	it("shows only your own notifications", async () => {
		const s = await setup();
		await give(s, 1);
		const page = await listNotifications(s.ctx, as(s.ana.id), s.ws.id, {
			limit: 30,
		});
		expect(page.items).toEqual([]);
		expect(page.unread).toBe(0);
	});
	it("a stranger to the workspace cannot list", async () => {
		const s = await setup();
		const out = await seedUser(s.ctx, { name: "Out" });
		const e = await rejection(
			listNotifications(s.ctx, as(out.id), s.ws.id, { limit: 30 }),
		);
		expect(e?.code).toBeDefined();
	});
	it("a deleted or disabled author comes out as actor null", async () => {
		const s = await setup();
		await give(s, 1);
		await give(s, 2, { actorId: null });
		await s.ctx.db
			.update(users)
			.set({ disabledAt: 5 })
			.where(eq(users.id, s.ana.id));
		const page = await listNotifications(s.ctx, as(s.bob.id), s.ws.id, {
			limit: 30,
		});
		expect(page.items.map((i) => i.actor)).toEqual([null, null]);
	});
	it("ignores rows with an unknown kind", async () => {
		const s = await setup();
		await give(s, 1, { kind: "teleport" });
		await give(s, 2);
		const page = await listNotifications(s.ctx, as(s.bob.id), s.ws.id, {
			limit: 30,
		});
		expect(page.items.map((i) => i.id)).toEqual([oid(2)]);
		expect(page.unread).toBe(1);
	});
});

describe("notifications and access", () => {
	async function restricted(s: S) {
		const { project, statuses } = await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		await s.ctx.db
			.insert(projectMembers)
			.values({ projectId: project.id, userId: s.bob.id, createdAt: 0 });
		const task = await seedTask(s.ctx, {
			projectId: project.id,
			statusId: statuses[0]?.id ?? "",
			title: "Quokka oculto",
		});
		return { project, task };
	}
	it("losing access gives task null and lowers the count", async () => {
		const s = await setup();
		const r = await restricted(s);
		await give(s, 1, { taskId: r.task.id });
		await give(s, 2);
		expect(await unreadCount(s.ctx, as(s.bob.id), s.ws.id)).toBe(2);
		await s.ctx.db
			.delete(projectMembers)
			.where(eq(projectMembers.projectId, r.project.id));
		expect(await unreadCount(s.ctx, as(s.bob.id), s.ws.id)).toBe(1);
		const page = await listNotifications(s.ctx, as(s.bob.id), s.ws.id, {
			limit: 30,
		});
		expect(page.unread).toBe(1);
		const hidden = page.items.find((i) => i.id === oid(1));
		expect(hidden?.task).toBeNull();
		expect(JSON.stringify(hidden)).not.toMatch(/Quokka oculto|SEC-1/);
		const unread = await listNotifications(s.ctx, as(s.bob.id), s.ws.id, {
			limit: 30,
			unread: true,
		});
		expect(unread.items.map((i) => i.id)).toEqual([oid(2)]);
	});
	it("a soft-deleted task gives task null, is not counted and leaks nothing", async () => {
		const s = await setup();
		await give(s, 1);
		await s.ctx.db
			.update(tasks)
			.set({ deletedAt: 7 })
			.where(eq(tasks.id, s.task.id));
		expect(await unreadCount(s.ctx, as(s.bob.id), s.ws.id)).toBe(0);
		const page = await listNotifications(s.ctx, as(s.bob.id), s.ws.id, {
			limit: 30,
		});
		expect(page.unread).toBe(0);
		expect(page.items[0]?.task).toBeNull();
		const json = JSON.stringify(page);
		expect(json).not.toContain("Quokka secreto");
		expect(json).not.toContain("PUL-1");
	});
	it("tasks of an archived project still show and count", async () => {
		const s = await setup();
		await give(s, 1);
		await s.ctx.db.update(projects).set({ archivedAt: 3 });
		expect(await unreadCount(s.ctx, as(s.bob.id), s.ws.id)).toBe(1);
		const page = await listNotifications(s.ctx, as(s.bob.id), s.ws.id, {
			limit: 30,
		});
		expect(page.items[0]?.task?.ref).toBe("PUL-1");
	});
	it("a person disabled since cannot list", async () => {
		const s = await setup();
		await s.ctx.db
			.update(users)
			.set({ disabledAt: 5 })
			.where(eq(users.id, s.bob.id));
		const e = await rejection(
			listNotifications(s.ctx, as(s.bob.id), s.ws.id, { limit: 30 }),
		);
		expect(e?.code).toBe("unauthenticated");
	});
	it("readableProjectIds includes archived projects and hides the restricted ones", async () => {
		const s = await setup();
		const r = await restricted(s);
		await seedProject(s.ctx, {
			workspaceId: s.ws.id,
			key: "OLD",
			archivedAt: 1,
		});
		const carl = await seedUser(s.ctx, { name: "Carl" });
		await seedMembership(s.ctx, { workspaceId: s.ws.id, userId: carl.id });
		const ids = await readableProjectIds(s.ctx, as(carl.id), s.ws.id);
		expect(ids).toHaveLength(2);
		expect(ids).toContain(s.project.id);
		expect(ids).not.toContain(r.project.id);
	});
	it("the unread count takes a fixed number of queries however many projects", async () => {
		const s = await setup();
		await give(s, 1);
		const few = await countQueries(s.ctx, (c) =>
			unreadCount(c, as(s.bob.id), s.ws.id),
		);
		for (let i = 0; i < 25; i++)
			await seedProject(s.ctx, { workspaceId: s.ws.id, key: `Z${i}` });
		const many = await countQueries(s.ctx, (c) =>
			unreadCount(c, as(s.bob.id), s.ws.id),
		);
		expect(many.result).toBe(1);
		expect(many.queries).toBe(few.queries);
		expect(many.queries).toBeLessThanOrEqual(15);
	});
});

describe("markNotifications", () => {
	it("marks the given ids and returns the new unread number", async () => {
		const s = await setup();
		for (const n of [1, 2, 3]) await give(s, n);
		const r = await markNotifications(s.ctx, as(s.bob.id), s.ws.id, {
			ids: [oid(1), oid(2)],
		});
		expect(r).toEqual({ unread: 1 });
		const rows = await s.ctx.db.select().from(notifications);
		expect(rows.filter((x) => x.readAt === s.ctx.now())).toHaveLength(2);
	});
	it("marks all", async () => {
		const s = await setup();
		for (const n of [1, 2, 3]) await give(s, n);
		expect(
			await markNotifications(s.ctx, as(s.bob.id), s.ws.id, { all: true }),
		).toEqual({ unread: 0 });
	});
	it("someone else's ids are ignored without error and stay unread", async () => {
		const s = await setup();
		await give(s, 1);
		const r = await markNotifications(s.ctx, as(s.ana.id), s.ws.id, {
			ids: [oid(1), "nope"],
		});
		expect(r).toEqual({ unread: 0 });
		expect(await unreadCount(s.ctx, as(s.bob.id), s.ws.id)).toBe(1);
		await markNotifications(s.ctx, as(s.ana.id), s.ws.id, { all: true });
		expect(await unreadCount(s.ctx, as(s.bob.id), s.ws.id)).toBe(1);
	});
	it("keeps the first read time when marked twice", async () => {
		const s = await setup();
		await give(s, 1);
		await markNotifications(s.ctx, as(s.bob.id), s.ws.id, { ids: [oid(1)] });
		const first = s.ctx.now();
		s.ctx.advance(1000);
		await markNotifications(s.ctx, as(s.bob.id), s.ws.id, { ids: [oid(1)] });
		const [row] = await s.ctx.db.select().from(notifications);
		expect(row?.readAt).toBe(first);
	});
	it("rejects an invalid input", async () => {
		const s = await setup();
		const e = await rejection(
			markNotifications(s.ctx, as(s.bob.id), s.ws.id, {
				ids: [],
			}),
		);
		expect(e?.code).toBe("validation");
	});
	it("a stranger to the workspace cannot mark", async () => {
		const s = await setup();
		const out = await seedUser(s.ctx, { name: "Out" });
		const e = await rejection(
			markNotifications(s.ctx, as(out.id), s.ws.id, { all: true }),
		);
		expect(e?.code).toBeDefined();
	});
});

describe("final wave", () => {
	it("marking with neither ids nor all names the field `ids`", async () => {
		const s = await setup();
		const e = await rejection(
			markNotifications(s.ctx, as(s.bob.id), s.ws.id, {} as never),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details).toMatchObject({ field: "ids" });
	});
	it("a guest with no readable project gets an empty unread page", async () => {
		const s = await setup();
		const guest = await seedUser(s.ctx, { name: "Guest" });
		await seedMembership(s.ctx, {
			workspaceId: s.ws.id,
			userId: guest.id,
			role: "guest",
		});
		await makeNotification(s.ctx, {
			userId: guest.id,
			workspaceId: s.ws.id,
			taskId: s.task.id,
		});
		const page = await listNotifications(s.ctx, as(guest.id), s.ws.id, {
			limit: 30,
			unread: true,
		});
		expect(page).toEqual({ items: [], unread: 0, nextCursor: null });
	});
	it("a status notice carries the category the task is in now: done or canceled, else null", async () => {
		const s = await setup();
		await give(s, 1, { kind: "status" });
		await give(s, 2, { kind: "mention" });
		const cat = async () =>
			(
				await listNotifications(s.ctx, as(s.bob.id), s.ws.id, { limit: 30 })
			).items.map((i) => i.task?.statusCategory ?? null);
		expect(await cat()).toEqual([null, null]);
		for (const [name, expected] of [
			["Hecho", "done"],
			["Cancelado", "canceled"],
			["Por hacer", null],
		] as const) {
			await s.ctx.db
				.update(tasks)
				.set({ statusId: s.status(name).id })
				.where(eq(tasks.id, s.task.id));
			expect(await cat()).toEqual([expected, expected]);
		}
	});
	it("purges unread notices older than the unread age too, and only those", async () => {
		const s = await setup();
		const now = s.ctx.now();
		const day = 86_400_000;
		await give(s, 1, { createdAt: now - 400 * day, readAt: null });
		await give(s, 2, { createdAt: now - 300 * day, readAt: null });
		await give(s, 3, { createdAt: now - 10 * day, readAt: null });
		expect(await purgeNotifications(s.ctx, 90 * day)).toBe(0);
		expect(await purgeNotifications(s.ctx, 90 * day, 365 * day)).toBe(1);
		const left = (await s.ctx.db.select().from(notifications)).map((r) => r.id);
		expect(left.sort()).toEqual([oid(2), oid(3)]);
	});
});

describe("purgeNotifications", () => {
	it("deletes only read notifications older than the age", async () => {
		const s = await setup();
		const now = s.ctx.now();
		const day = 86_400_000;
		await give(s, 1, { createdAt: now - 100 * day, readAt: now - 50 * day });
		await give(s, 2, { createdAt: now - 100 * day, readAt: null });
		await give(s, 3, { createdAt: now - 10 * day, readAt: now - day });
		const deleted = await purgeNotifications(s.ctx, 90 * day);
		expect(deleted).toBe(1);
		const left = (await s.ctx.db.select().from(notifications)).map((r) => r.id);
		expect(left.sort()).toEqual([oid(2), oid(3)]);
	});
});

describe("round 1", () => {
	it("marking publishes one targeted event with the new count, after commit", async () => {
		const s = await setup();
		for (const n of [1, 2, 3]) await give(s, n);
		const ev = () =>
			s.ctx.published.filter((i) => i.event.type === "notification");
		await markNotifications(s.ctx, as(s.bob.id), s.ws.id, { ids: [oid(1)] });
		expect(ev()).toEqual([
			{
				to: s.bob.id,
				event: { type: "notification", workspaceId: s.ws.id, unread: 2 },
			},
		]);
		await markNotifications(s.ctx, as(s.bob.id), s.ws.id, { all: true });
		expect(ev()).toHaveLength(2);
		expect(ev()[1]).toEqual({
			to: s.bob.id,
			event: { type: "notification", workspaceId: s.ws.id, unread: 0 },
		});
	});
	it("a notice whose task is gone reveals neither actor nor comment", async () => {
		const s = await setup();
		await give(s, 1, { commentId: null });
		await s.ctx.db
			.update(tasks)
			.set({ deletedAt: 7 })
			.where(eq(tasks.id, s.task.id));
		const page = await listNotifications(s.ctx, as(s.bob.id), s.ws.id, {
			limit: 30,
		});
		expect(page.items[0]).toMatchObject({
			task: null,
			actor: null,
			commentId: null,
		});
	});
	it("creation events agree with unreadCount and use one grouped count", async () => {
		const { createComment } = await import("./comments");
		const s = await setup();
		const people = [];
		for (let i = 0; i < 20; i++) {
			const u = await seedUser(s.ctx, { name: `P${i}` });
			await seedMembership(s.ctx, { workspaceId: s.ws.id, userId: u.id });
			people.push(u);
		}
		const body = people.map((p) => `<@${p.id}>`).join(" ");
		const sqls = await txStatements(s.ctx, () =>
			createComment(s.ctx, as(s.ana.id), s.task.id, { body }),
		);
		for (const p of people) {
			const item = s.ctx.published.find(
				(i) => i.event.type === "notification" && i.to === p.id,
			);
			expect(item?.event).toMatchObject({
				unread: await unreadCount(s.ctx, as(p.id), s.ws.id),
			});
		}
		// One grouped count for the whole change, not one per recipient.
		expect(sqls.filter((q) => /count\(\*\)/i.test(q))).toHaveLength(1);
	});
});
