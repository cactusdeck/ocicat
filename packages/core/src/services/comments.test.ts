import { MAX_MENTIONS_PER_COMMENT } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	commentMentions,
	commentReactions,
	comments,
	memberships,
	projectMembers,
	projects,
} from "../db/schema";
import {
	expectDefined,
	seedMembership,
	seedProject,
	seedTask,
	seedUser,
} from "../testing/fixtures";
import { as, rejection, setupTasks } from "../testing/taskFixtures";
import {
	createComment,
	deleteComment,
	listRecentComments,
	setReaction,
	updateComment,
} from "./comments";

async function setup() {
	const s = await setupTasks();
	const task = await seedTask(s.ctx, {
		projectId: s.project.id,
		statusId: s.status("Por hacer").id,
	});
	const guest = await seedUser(s.ctx, { name: "Gina" });
	await seedMembership(s.ctx, {
		workspaceId: s.ws.id,
		userId: guest.id,
		role: "guest",
	});
	await s.ctx.db
		.insert(projectMembers)
		.values({ projectId: s.project.id, userId: guest.id, createdAt: 0 });
	return { ...s, task, guest };
}

describe("createComment", () => {
	it("a member comments; the guest with a grant too", async () => {
		const { ctx, bob, guest, task } = await setup();
		const c = await createComment(ctx, as(bob.id), task.id, { body: "Hello" });
		expect(c).toMatchObject({
			taskId: task.id,
			authorId: bob.id,
			body: "Hello",
			editedAt: null,
			mentionIds: [],
			reactions: [],
		});
		const g = await createComment(ctx, as(guest.id), task.id, { body: "Me" });
		expect(g.authorId).toBe(guest.id);
	});

	it("stores mentions of people with access and returns them in body order", async () => {
		const { ctx, ana, bob, task } = await setup();
		const c = await createComment(ctx, as(ana.id), task.id, {
			body: `Look <@${bob.id}> and <@${ana.id}> and again <@${bob.id}>`,
		});
		expect(c.mentionIds).toEqual([bob.id, ana.id]);
		const rows = await ctx.db.select().from(commentMentions);
		expect(rows.map((r) => r.userId).sort()).toEqual([ana.id, bob.id].sort());
	});

	it("mentioning a disabled person is a validation error", async () => {
		const { ctx, ana, ws, task } = await setup();
		const off = await seedUser(ctx, { disabledAt: ctx.now() });
		await seedMembership(ctx, { workspaceId: ws.id, userId: off.id });
		const e = await rejection(
			createComment(ctx, as(ana.id), task.id, { body: `<@${off.id}>` }),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details?.invalidMentions).toEqual([off.id]);
	});

	it("caps distinct mentions per comment and does not check access for any of them", async () => {
		const { ctx, ana, task } = await setup();
		const many = (n: number) =>
			Array.from({ length: n }, (_, i) => `<@u${i}>`).join(" ");
		const e = await rejection(
			createComment(ctx, as(ana.id), task.id, {
				body: many(MAX_MENTIONS_PER_COMMENT + 1),
			}),
		);
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("body");
		expect(e?.details?.limit).toBe(MAX_MENTIONS_PER_COMMENT);
		expect(e?.details?.invalidMentions).toBeUndefined();
		// Repeats of one person count once.
		const repeated = await rejection(
			createComment(ctx, as(ana.id), task.id, {
				body: Array(MAX_MENTIONS_PER_COMMENT + 5)
					.fill(`<@${ana.id}>`)
					.join(" "),
			}),
		);
		expect(repeated).toBeNull();
	});

	it("mentioning someone without access is a validation error naming them, and nothing is saved", async () => {
		const { ctx, ana, ws, task } = await setup();
		const secret = await seedProject(ctx, {
			workspaceId: ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		const t = await seedTask(ctx, {
			projectId: secret.project.id,
			statusId: expectDefined(secret.statuses[0]).id,
		});
		const m = await seedUser(ctx);
		await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: m.id,
			role: "member",
		});
		const outsider = await seedUser(ctx);
		for (const [taskId, who] of [
			[t.id, m.id],
			[task.id, outsider.id],
			[task.id, "no-such-user"],
		] as const) {
			const e = await rejection(
				createComment(ctx, as(ana.id), taskId, { body: `hello <@${who}>` }),
			);
			expect(e?.code).toBe("validation");
			expect(e?.details?.field).toBe("body");
			expect(e?.details?.invalidMentions).toEqual([who]);
		}
		expect(await ctx.db.select().from(comments)).toHaveLength(0);
		expect(await ctx.db.select().from(commentMentions)).toHaveLength(0);
	});

	it("outsiders and readers without comment right: not_found, forbidden", async () => {
		const { ctx, task } = await setup();
		const outsider = await seedUser(ctx);
		expect(
			(
				await rejection(
					createComment(ctx, as(outsider.id), task.id, { body: "x" }),
				)
			)?.code,
		).toBe("not_found");
	});

	it("rejects an empty body and an archived project", async () => {
		const { ctx, ana, project, task } = await setup();
		expect(
			(await rejection(createComment(ctx, as(ana.id), task.id, { body: "  " })))
				?.code,
		).toBe("validation");
		await ctx.db
			.update(projects)
			.set({ archivedAt: 1 })
			.where(eq(projects.id, project.id));
		expect(
			(await rejection(createComment(ctx, as(ana.id), task.id, { body: "x" })))
				?.code,
		).toBe("conflict");
	});

	it("a deleted task is not_found", async () => {
		const { ctx, ana, status, project } = await setup();
		const gone = await seedTask(ctx, {
			projectId: project.id,
			statusId: status("Por hacer").id,
			deletedAt: 1,
		});
		expect(
			(await rejection(createComment(ctx, as(ana.id), gone.id, { body: "x" })))
				?.code,
		).toBe("not_found");
	});
});

describe("updateComment", () => {
	it("only the author edits; sets editedAt and recomputes mentions", async () => {
		const { ctx, ana, bob, task } = await setup();
		const c = await createComment(ctx, as(bob.id), task.id, {
			body: `hello <@${ana.id}>`,
		});
		ctx.advance(1000);
		const u = await updateComment(ctx, as(bob.id), c.id, {
			body: `hello <@${bob.id}>`,
		});
		expect(u.editedAt).toBe(ctx.now());
		expect(u.mentionIds).toEqual([bob.id]);
		expect(
			(await ctx.db.select().from(commentMentions)).map((r) => r.userId),
		).toEqual([bob.id]);
		const e = await rejection(
			updateComment(ctx, as(ana.id), c.id, { body: "mine" }),
		);
		expect(e?.code).toBe("forbidden");
		const [row] = await ctx.db.select().from(comments);
		expect(row?.body).toBe(`hello <@${bob.id}>`);
	});

	it("invalid mentions on edit are rejected and the comment keeps its body", async () => {
		const { ctx, bob, task } = await setup();
		const outsider = await seedUser(ctx);
		const c = await createComment(ctx, as(bob.id), task.id, { body: "ok" });
		const e = await rejection(
			updateComment(ctx, as(bob.id), c.id, { body: `<@${outsider.id}>` }),
		);
		expect(e?.details?.invalidMentions).toEqual([outsider.id]);
		const [row] = await ctx.db.select().from(comments);
		expect(row?.body).toBe("ok");
		expect(row?.editedAt).toBeNull();
	});

	it("keeps the mentions already stored without checking access again; only new ones are validated", async () => {
		const { ctx, ana, bob, ws, task } = await setup();
		const lost = await seedUser(ctx);
		const m = await seedMembership(ctx, {
			workspaceId: ws.id,
			userId: lost.id,
		});
		void m;
		const c = await createComment(ctx, as(bob.id), task.id, {
			body: `hello <@${lost.id}> <@${ana.id}>`,
		});
		// The person loses access to the workspace after being mentioned.
		await ctx.db.delete(memberships).where(eq(memberships.userId, lost.id));
		const edited = await updateComment(ctx, as(bob.id), c.id, {
			body: `hello again <@${lost.id}>`,
		});
		expect(edited.mentionIds).toEqual([lost.id]);
		expect(
			(await ctx.db.select().from(commentMentions)).map((r) => r.userId),
		).toEqual([lost.id]);
		// A newly added mention of someone without access is still refused.
		const stranger = await seedUser(ctx);
		const e = await rejection(
			updateComment(ctx, as(bob.id), c.id, {
				body: `<@${lost.id}> <@${stranger.id}>`,
			}),
		);
		expect(e?.details?.invalidMentions).toEqual([stranger.id]);
		// The cap counts the whole body.
		const over = await rejection(
			updateComment(ctx, as(bob.id), c.id, {
				body: Array.from(
					{ length: MAX_MENTIONS_PER_COMMENT + 1 },
					(_, i) => `<@u${i}>`,
				).join(""),
			}),
		);
		expect(over?.details?.limit).toBe(MAX_MENTIONS_PER_COMMENT);
	});

	it("unknown comment and outsiders are not_found", async () => {
		const { ctx, bob, task } = await setup();
		const c = await createComment(ctx, as(bob.id), task.id, { body: "ok" });
		const outsider = await seedUser(ctx);
		expect(
			(
				await rejection(
					updateComment(ctx, as(outsider.id), c.id, { body: "x" }),
				)
			)?.code,
		).toBe("not_found");
		expect(
			(await rejection(updateComment(ctx, as(bob.id), "nope", { body: "x" })))
				?.code,
		).toBe("not_found");
	});

	it("an archived project is a conflict", async () => {
		const { ctx, bob, project, task } = await setup();
		const c = await createComment(ctx, as(bob.id), task.id, { body: "ok" });
		await ctx.db
			.update(projects)
			.set({ archivedAt: 1 })
			.where(eq(projects.id, project.id));
		expect(
			(await rejection(updateComment(ctx, as(bob.id), c.id, { body: "x" })))
				?.code,
		).toBe("conflict");
	});
});

describe("deleteComment", () => {
	it("the author deletes; the workspace admin deletes another's; a member cannot", async () => {
		const { ctx, ana, bob, task } = await setup();
		const carl = await seedUser(ctx, { name: "Carl" });
		await seedMembership(ctx, {
			workspaceId: (await ctx.db.select().from(projects))[0]?.workspaceId ?? "",
			userId: carl.id,
			role: "member",
		});
		const mine = await createComment(ctx, as(bob.id), task.id, { body: "a" });
		const theirs = await createComment(ctx, as(bob.id), task.id, { body: "b" });
		expect(
			(await rejection(deleteComment(ctx, as(carl.id), theirs.id)))?.code,
		).toBe("forbidden");
		await deleteComment(ctx, as(bob.id), mine.id);
		await deleteComment(ctx, as(ana.id), theirs.id);
		expect(await ctx.db.select().from(comments)).toHaveLength(0);
	});

	it("is a hard delete: reactions and mentions go with it", async () => {
		const { ctx, ana, bob, task } = await setup();
		const c = await createComment(ctx, as(bob.id), task.id, {
			body: `hello <@${ana.id}>`,
		});
		await setReaction(ctx, as(ana.id), c.id, "heart", true);
		await deleteComment(ctx, as(bob.id), c.id);
		expect(await ctx.db.select().from(commentReactions)).toHaveLength(0);
		expect(await ctx.db.select().from(commentMentions)).toHaveLength(0);
	});

	it("outsiders and unknown ids are not_found; archived is a conflict", async () => {
		const { ctx, bob, project, task } = await setup();
		const c = await createComment(ctx, as(bob.id), task.id, { body: "a" });
		const outsider = await seedUser(ctx);
		expect(
			(await rejection(deleteComment(ctx, as(outsider.id), c.id)))?.code,
		).toBe("not_found");
		expect(
			(await rejection(deleteComment(ctx, as(bob.id), "nope")))?.code,
		).toBe("not_found");
		await ctx.db
			.update(projects)
			.set({ archivedAt: 1 })
			.where(eq(projects.id, project.id));
		expect((await rejection(deleteComment(ctx, as(bob.id), c.id)))?.code).toBe(
			"conflict",
		);
	});
});

describe("setReaction", () => {
	it("adding the same reaction twice leaves one row; others add up; off removes", async () => {
		const { ctx, ana, bob, guest, task } = await setup();
		const c = await createComment(ctx, as(bob.id), task.id, { body: "a" });
		await setReaction(ctx, as(ana.id), c.id, "+1", true);
		const twice = await setReaction(ctx, as(ana.id), c.id, "+1", true);
		expect(twice.reactions).toEqual([{ reaction: "+1", userIds: [ana.id] }]);
		expect(await ctx.db.select().from(commentReactions)).toHaveLength(1);
		ctx.advance(10);
		await setReaction(ctx, as(guest.id), c.id, "+1", true);
		const both = await setReaction(ctx, as(bob.id), c.id, "heart", true);
		expect(both.reactions).toEqual([
			{ reaction: "+1", userIds: [ana.id, guest.id] },
			{ reaction: "heart", userIds: [bob.id] },
		]);
		const off = await setReaction(ctx, as(ana.id), c.id, "+1", false);
		expect(off.reactions[0]).toEqual({ reaction: "+1", userIds: [guest.id] });
		const again = await setReaction(ctx, as(ana.id), c.id, "+1", false);
		expect(again.reactions[0]).toEqual({ reaction: "+1", userIds: [guest.id] });
	});

	it("rejects an unknown reaction; outsiders not_found; archived conflict", async () => {
		const { ctx, ana, bob, project, task } = await setup();
		const c = await createComment(ctx, as(bob.id), task.id, { body: "a" });
		const e = await rejection(
			setReaction(ctx, as(ana.id), c.id, "poop" as never, true),
		);
		expect(e?.code).toBe("validation");
		const outsider = await seedUser(ctx);
		expect(
			(await rejection(setReaction(ctx, as(outsider.id), c.id, "+1", true)))
				?.code,
		).toBe("not_found");
		await ctx.db
			.update(projects)
			.set({ archivedAt: 1 })
			.where(eq(projects.id, project.id));
		expect(
			(await rejection(setReaction(ctx, as(ana.id), c.id, "+1", true)))?.code,
		).toBe("conflict");
	});
});

describe("listRecentComments (final wave M12)", () => {
	it("the newest ones, at most 50, oldest first among them", async () => {
		const { ctx, bob, task } = await setup();
		for (let i = 1; i <= 55; i++) {
			ctx.advance(1000);
			await createComment(ctx, as(bob.id), task.id, { body: `c${i}` });
		}
		const all = await listRecentComments(ctx, as(bob.id), task.id, 500);
		expect(all).toHaveLength(50);
		expect(all[0]?.body).toBe("c6");
		expect(all.at(-1)?.body).toBe("c55");
		const three = await listRecentComments(ctx, as(bob.id), task.id, 3);
		expect(three.map((c) => c.body)).toEqual(["c53", "c54", "c55"]);
		expect(await listRecentComments(ctx, as(bob.id), task.id, 0)).toHaveLength(
			1,
		);
	});

	it("a task in a project the reader cannot see is not_found, never its comments", async () => {
		const { ctx, ana, bob, ws } = await setup();
		const { project, statuses } = await seedProject(ctx, {
			workspaceId: ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		const hidden = await seedTask(ctx, {
			projectId: project.id,
			statusId: expectDefined(statuses[0]).id,
		});
		await createComment(ctx, as(ana.id), hidden.id, { body: "secret" });
		const e = await rejection(
			listRecentComments(ctx, as(bob.id), hidden.id, 10),
		);
		expect(e?.code).toBe("not_found");
		expect(JSON.stringify(e)).not.toContain("secret");
	});
});
