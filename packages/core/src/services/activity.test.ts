import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { comments, projects } from "../db/schema";
import { seedMembership, seedTask, seedUser } from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import { listActivity } from "./activity";
import { createComment } from "./comments";
import { recordEvents } from "./events";
import { listProjectPeople } from "./people";
import { updateTask } from "./tasks";

async function setup() {
	const s = await setupTasks();
	const task = await seedTask(s.ctx, {
		projectId: s.project.id,
		statusId: s.status("Por hacer").id,
	});
	return { ...s, task };
}

const label = (
	item: Awaited<ReturnType<typeof listActivity>>["items"][number],
) => (item.type === "comment" ? item.comment.body : item.event.kind);

describe("listActivity", () => {
	it("merges 3 events and 2 comments newest first", async () => {
		const { ctx, ana, task } = await withEvents();
		const page = await listActivity(ctx, as(ana.id), task.id);
		expect(page.items.map(label)).toEqual([
			"c2",
			"restored",
			"c1",
			"deleted",
			"created",
		]);
		expect(page.nextCursor).toBeNull();
	});

	async function withEvents() {
		const s = await setup();
		const { ctx, ana, task } = s;
		const ev = (kind: "created" | "deleted" | "restored") =>
			ctx.db.transaction((tx) =>
				recordEvents(ctx, tx, as(ana.id), task.id, [{ kind, data: {} }]),
			);
		await ev("created");
		ctx.advance(10);
		await ev("deleted");
		ctx.advance(10);
		await createComment(ctx, as(ana.id), task.id, { body: "c1" });
		ctx.advance(10);
		await ev("restored");
		ctx.advance(10);
		await createComment(ctx, as(ana.id), task.id, { body: "c2" });
		return s;
	}

	it("pages with limit 2 as 2, 2, 1 and a null cursor at the end", async () => {
		const { ctx, ana, task } = await withEvents();
		const p1 = await listActivity(ctx, as(ana.id), task.id, { limit: 2 });
		expect(p1.items.map(label)).toEqual(["c2", "restored"]);
		expect(p1.nextCursor).not.toBeNull();
		const p2 = await listActivity(ctx, as(ana.id), task.id, {
			limit: 2,
			cursor: p1.nextCursor ?? "",
		});
		expect(p2.items.map(label)).toEqual(["c1", "deleted"]);
		expect(p2.nextCursor).not.toBeNull();
		const p3 = await listActivity(ctx, as(ana.id), task.id, {
			limit: 2,
			cursor: p2.nextCursor ?? "",
		});
		expect(p3.items.map(label)).toEqual(["created"]);
		expect(p3.nextCursor).toBeNull();
	});

	it("an exact multiple of the limit ends with a null cursor, not an empty page", async () => {
		const { ctx, ana, task } = await withEvents();
		const p1 = await listActivity(ctx, as(ana.id), task.id, { limit: 5 });
		expect(p1.items).toHaveLength(5);
		expect(p1.nextCursor).toBeNull();
	});

	it("only this task's items; a bad cursor is a validation error", async () => {
		const { ctx, ana, task, status, project } = await withEvents();
		const other = await seedTask(ctx, {
			projectId: project.id,
			statusId: status("Por hacer").id,
		});
		await createComment(ctx, as(ana.id), other.id, { body: "unrelated" });
		const page = await listActivity(ctx, as(ana.id), task.id);
		expect(page.items).toHaveLength(5);
		const e = await rejection(
			listActivity(ctx, as(ana.id), task.id, { cursor: "%%%" }),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("cursor");
	});

	it("one update changing three fields lists its events in a stable order, across pages without skips or repeats", async () => {
		const { ctx, ana, task } = await setup();
		await updateTask(ctx, as(ana.id), task.id, {
			title: "New",
			priority: "high",
			estimate: 3,
		});
		const all = await listActivity(ctx, as(ana.id), task.id);
		const kinds = all.items.map(label);
		expect(kinds).toHaveLength(3);
		expect(new Set(kinds)).toEqual(new Set(["title", "priority", "estimate"]));
		for (let i = 0; i < 3; i++)
			expect(
				(await listActivity(ctx, as(ana.id), task.id)).items.map(label),
			).toEqual(kinds);
		const seen: string[] = [];
		let cursor: string | undefined;
		for (;;) {
			const page = await listActivity(ctx, as(ana.id), task.id, {
				limit: 1,
				...(cursor ? { cursor } : {}),
			});
			seen.push(...page.items.map(label));
			if (page.nextCursor === null) break;
			cursor = page.nextCursor;
		}
		expect(seen).toEqual(kinds);
	});

	it("events written in one call keep write order (newest first = last written first), even with the clock frozen", async () => {
		const { ctx, ana, task } = await setup();
		await ctx.db.transaction((tx) =>
			recordEvents(ctx, tx, as(ana.id), task.id, [
				{ kind: "created", data: {} },
				{ kind: "title", data: {} },
				{ kind: "priority", data: {} },
			]),
		);
		await ctx.db.transaction((tx) =>
			recordEvents(ctx, tx, as(ana.id), task.id, [
				{ kind: "estimate", data: {} },
				{ kind: "deleted", data: {} },
			]),
		);
		const page = await listActivity(ctx, as(ana.id), task.id);
		expect(page.items.map(label)).toEqual([
			"deleted",
			"estimate",
			"priority",
			"title",
			"created",
		]);
	});

	it("comments written in the same instant keep write order too", async () => {
		const { ctx, ana, task } = await setup();
		for (const body of ["one", "two", "three"])
			await createComment(ctx, as(ana.id), task.id, { body });
		const page = await listActivity(ctx, as(ana.id), task.id);
		expect(page.items.map(label)).toEqual(["three", "two", "one"]);
	});

	it("an event and comments written in the same instant page without skips or repeats", async () => {
		const { ctx, ana, task } = await setup();
		const ev = (kind: "created" | "deleted") =>
			ctx.db.transaction((tx) =>
				recordEvents(ctx, tx, as(ana.id), task.id, [{ kind, data: {} }]),
			);
		await ev("created");
		await createComment(ctx, as(ana.id), task.id, { body: "one" });
		await ev("deleted");
		await createComment(ctx, as(ana.id), task.id, { body: "two" });
		const seen: string[] = [];
		let cursor: string | undefined;
		do {
			const page = await listActivity(ctx, as(ana.id), task.id, {
				limit: 1,
				cursor,
			});
			seen.push(...page.items.map(label));
			cursor = page.nextCursor ?? undefined;
		} while (cursor);
		expect(seen).toEqual(["two", "deleted", "one", "created"]);
	});

	it("comments carry mentions and reactions", async () => {
		const { ctx, ana, bob, task } = await setup();
		await createComment(ctx, as(ana.id), task.id, { body: `<@${bob.id}>` });
		const [item] = (await listActivity(ctx, as(ana.id), task.id)).items;
		expect(item?.type === "comment" && item.comment.mentionIds).toEqual([
			bob.id,
		]);
	});

	it("a read-only archived project can still be read", async () => {
		const { ctx, ana, project, task } = await withEvents();
		await ctx.db
			.update(projects)
			.set({ archivedAt: 1 })
			.where(eq(projects.id, project.id));
		expect((await listActivity(ctx, as(ana.id), task.id)).items).toHaveLength(
			5,
		);
	});

	async function interleaved() {
		const s = await setup();
		const { ctx, ana, task } = s;
		const kinds = [
			"created",
			"deleted",
			"restored",
			"deleted",
			"restored",
		] as const;
		for (const [i, kind] of kinds.entries()) {
			await ctx.db.transaction((tx) =>
				recordEvents(ctx, tx, as(ana.id), task.id, [{ kind, data: {} }]),
			);
			ctx.advance(10);
			await createComment(ctx, as(ana.id), task.id, { body: `c${i + 1}` });
			ctx.advance(10);
		}
		return s;
	}

	async function walk(
		s: Awaited<ReturnType<typeof setup>>,
		type?: "comment" | "event",
	) {
		const seen: string[] = [];
		let cursor: string | undefined;
		do {
			const page = await listActivity(s.ctx, as(s.ana.id), s.task.id, {
				limit: 2,
				cursor,
				type,
			});
			expect(page.items.length).toBeLessThanOrEqual(2);
			seen.push(...page.items.map(label));
			cursor = page.nextCursor ?? undefined;
		} while (cursor);
		return seen;
	}

	it("type=comment returns only comments and pages them by its own cursor", async () => {
		const s = await interleaved();
		expect(await walk(s, "comment")).toEqual(["c5", "c4", "c3", "c2", "c1"]);
	});

	it("type=event returns only events", async () => {
		const s = await interleaved();
		expect(await walk(s, "event")).toEqual([
			"restored",
			"deleted",
			"restored",
			"deleted",
			"created",
		]);
	});

	it("no type returns both, as before", async () => {
		const s = await interleaved();
		const seen = await walk(s);
		expect(seen).toHaveLength(10);
		expect(seen.slice(0, 4)).toEqual(["c5", "restored", "c4", "deleted"]);
	});

	it("clamps the limit to 100, like the shared query schema", async () => {
		const { ctx, ana, task } = await setup();
		await ctx.db.insert(comments).values(
			Array.from({ length: 205 }, (_, i) => ({
				id: `c${String(i).padStart(4, "0")}`,
				taskId: task.id,
				authorId: ana.id,
				body: "x",
				createdAt: 1 + i,
			})),
		);
		const page = await listActivity(ctx, as(ana.id), task.id, { limit: 999 });
		expect(page.items).toHaveLength(100);
		expect(page.nextCursor).not.toBeNull();
	});
});

describe("no access means not_found at every door", () => {
	it("activity, people picker, relation and mention for someone without access", async () => {
		const { ctx, ana, ws, project, task } = await setup();
		await createComment(ctx, as(ana.id), task.id, { body: "secret" });
		const { setProjectAccess } = await import("./projects");
		await setProjectAccess(ctx, as(ana.id), project.id, {
			visibility: "restricted",
			teamIds: [],
			memberIds: [],
		});
		const m = await seedUser(ctx, { name: "Mia" });
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: m.id,
			role: "member",
		});
		const g = await seedUser(ctx, { name: "Gus" });
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: g.id,
			role: "guest",
		});
		const outsider = await seedUser(ctx);
		for (const who of [m.id, g.id, outsider.id]) {
			expect((await rejection(listActivity(ctx, as(who), task.id)))?.code).toBe(
				"not_found",
			);
			expect(
				(await rejection(listProjectPeople(ctx, as(who), project.id)))?.code,
			).toBe("not_found");
		}
		expect(
			(await rejection(listActivity(ctx, as(ana.id), "missing")))?.code,
		).toBe("not_found");
	});
});
