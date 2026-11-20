import {
	WEBHOOK_HISTORY,
	WEBHOOKS_PER_WORKSPACE,
} from "@cactusdeck/pulso-shared";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { memberships, webhookEventDeliveries, webhooks } from "../db/schema";
import { runTx } from "../db/tx";
import type { Tx } from "../db/types";
import {
	expectDefined,
	makeApiToken,
	seedMembership,
	seedProject,
	seedUser,
} from "../testing/fixtures";
import { countQueries } from "../testing/queryCount";
import { rejection, setupTasks } from "../testing/taskFixtures";
import { createComment } from "./comments";
import { recordEvents } from "./events";
import {
	createTask,
	deleteTask,
	restoreTask,
	updateTask,
	updateTasks,
} from "./tasks";
import { emitWebhookEvents, queueTaskWebhooks } from "./webhookEvents";
import {
	buildWebhookBody,
	createWebhook,
	deleteWebhook,
	listWebhookDeliveries,
	listWebhooks,
	pingWebhook,
	redeliver,
	updateWebhook,
} from "./webhooks";

const session = (userId: string): Actor => ({
	kind: "user",
	userId,
	via: "web",
	sessionId: "sess",
});

async function world() {
	const w = await setupTasks();
	const admin = session(w.ana.id);
	const hook = (input: Partial<Parameters<typeof createWebhook>[3]> = {}) =>
		createWebhook(w.ctx, admin, w.ws.id, {
			url: "https://hooks.example.com/pulso",
			events: [
				"task.created",
				"task.updated",
				"task.status_changed",
				"task.deleted",
				"task.restored",
				"comment.created",
			],
			...input,
		});
	const deliveries = () =>
		w.ctx.db
			.select()
			.from(webhookEventDeliveries)
			.orderBy(webhookEventDeliveries.createdAt, webhookEventDeliveries.id);
	const task = (title = "Tarea") =>
		createTask(w.ctx, admin, { projectId: w.project.id, title });
	return { ...w, admin, hook, deliveries, task };
}

describe("webhook management", () => {
	it("an admin creates, lists, changes and deletes; the secret shows once", async () => {
		const w = await world();
		const made = await w.hook();
		expect(made.secret).toMatch(/^whsec_[A-Za-z0-9]{40}$/);
		expect(made.webhook).toMatchObject({
			url: "https://hooks.example.com/pulso",
			projectIds: null,
			active: true,
			pausedReason: null,
			allowPrivate: false,
			lastStatus: null,
			lastAt: null,
			createdBy: w.ana.id,
		});
		const listed = await listWebhooks(w.ctx, w.admin, w.ws.slug);
		expect(listed).toEqual([made.webhook]);
		expect(JSON.stringify(listed)).not.toContain(made.secret);
		const row = expectDefined((await w.ctx.db.select().from(webhooks))[0]);
		expect(row.secretEnc).not.toContain(made.secret);

		const changed = await updateWebhook(w.ctx, w.admin, made.webhook.id, {
			events: ["comment.created"],
			projectIds: [w.project.id],
		});
		expect(changed.secret).toBeUndefined();
		expect(changed.webhook).toMatchObject({
			events: ["comment.created"],
			projectIds: [w.project.id],
		});
		const rotated = await updateWebhook(w.ctx, w.admin, made.webhook.id, {
			rotateSecret: true,
		});
		expect(rotated.secret).toMatch(/^whsec_/);
		expect(rotated.secret).not.toBe(made.secret);

		await deleteWebhook(w.ctx, w.admin, made.webhook.id);
		expect(await listWebhooks(w.ctx, w.admin, w.ws.id)).toEqual([]);
		expect(
			(await rejection(deleteWebhook(w.ctx, w.admin, made.webhook.id)))?.code,
		).toBe("not_found");
	});

	it("a member is refused (forbidden), an outsider learns nothing (not_found), a token never", async () => {
		const w = await world();
		const made = await w.hook();
		const outsider = await seedUser(w.ctx, { name: "Zoe" });
		const id = made.webhook.id;
		const calls = (a: Actor) => [
			listWebhooks(w.ctx, a, w.ws.id),
			createWebhook(w.ctx, a, w.ws.id, {
				url: "https://hooks.example.com/x",
				events: ["task.created"],
			}),
			updateWebhook(w.ctx, a, id, { active: false }),
			deleteWebhook(w.ctx, a, id),
			pingWebhook(w.ctx, a, id),
			listWebhookDeliveries(w.ctx, a, id),
		];
		// The six calls start at once: each one's rejection is caught as it starts
		// (awaited one by one, a later one could reject before anyone listened).
		const codes = async (a: Actor) =>
			(await Promise.all(calls(a).map((p) => rejection(p)))).map(
				(e) => e?.code,
			);
		expect(await codes(session(w.bob.id))).toEqual(Array(6).fill("forbidden"));
		expect(await codes(session(outsider.id))).toEqual(
			Array(6).fill("not_found"),
		);
		// A webhook that does not exist answers like one of another workspace.
		const ghost = await rejection(
			updateWebhook(w.ctx, session(outsider.id), "no-existe", {
				active: false,
			}),
		);
		const hidden = await rejection(
			updateWebhook(w.ctx, session(outsider.id), id, { active: false }),
		);
		expect(hidden).toEqual(ghost);
		const tok = await makeApiToken(w.ctx, {
			userId: w.ana.id,
			workspaceId: w.ws.id,
			scope: "write",
		});
		const withToken: Actor = {
			kind: "user",
			userId: w.ana.id,
			via: "api",
			token: {
				id: tok.id,
				workspaceId: w.ws.id,
				scope: "write",
				projectIds: null,
				clientName: null,
			},
		};
		expect(await codes(withToken)).toEqual(Array(6).fill("forbidden"));
	});

	it(`allows ${WEBHOOKS_PER_WORKSPACE} webhooks per workspace; the next one is a validation error`, async () => {
		const w = await world();
		for (let i = 0; i < WEBHOOKS_PER_WORKSPACE; i++)
			await w.hook({ url: `https://hooks.example.com/${i}` });
		const e = await rejection(w.hook({ url: "https://hooks.example.com/x" }));
		expect(e?.code).toBe("validation");
	});

	it("needs at least one event and projects of the same workspace", async () => {
		const w = await world();
		expect((await rejection(w.hook({ events: [] })))?.code).toBe("validation");
		const other = await setupTasks();
		const e = await rejection(w.hook({ projectIds: [other.project.id] }));
		expect(e?.code).toBe("validation");
		expect(e?.details?.field).toBe("projectIds");
	});

	it("only an installation admin marks a local-network address; the address check runs before saving", async () => {
		const w = await world();
		const carl = await seedUser(w.ctx, { name: "Carl" });
		await seedMembership(w.ctx, {
			workspaceId: w.ws.id,
			userId: carl.id,
			role: "admin",
		});
		const e = await rejection(
			createWebhook(w.ctx, session(carl.id), w.ws.id, {
				url: "http://10.0.0.5/hook",
				events: ["task.created"],
				allowPrivate: true,
			}),
		);
		expect(e?.code).toBe("forbidden");
		expect(e?.details?.field).toBe("allowPrivate");
		const seen: unknown[] = [];
		const made = await createWebhook(
			w.ctx,
			w.admin,
			w.ws.id,
			{
				url: "http://10.0.0.5/hook",
				events: ["task.created"],
				allowPrivate: true,
			},
			async (url, allowPrivate, who) => {
				seen.push({ url, allowPrivate, detailed: who.detailed });
			},
		);
		expect(made.webhook.allowPrivate).toBe(true);
		expect(seen).toEqual([
			{ url: "http://10.0.0.5/hook", allowPrivate: true, detailed: true },
		]);
		// A refusal from the check leaves nothing behind.
		const refused = await rejection(
			createWebhook(
				w.ctx,
				session(carl.id),
				w.ws.id,
				{ url: "https://intranet.internal/x", events: ["task.created"] },
				async (_url, _allow, who) => {
					expect(who.detailed).toBe(false);
					expect(who.subject).toContain(w.ws.id);
					throw new Error("refused");
				},
			),
		);
		expect(refused).not.toBeNull();
		expect(await listWebhooks(w.ctx, w.admin, w.ws.id)).toHaveLength(1);
	});

	it("pausing (active: false) stops queueing; active: true clears a pause for failures", async () => {
		const w = await world();
		const made = await w.hook();
		await updateWebhook(w.ctx, w.admin, made.webhook.id, { active: false });
		await w.task();
		expect(await w.deliveries()).toHaveLength(0);
		await w.ctx.db
			.update(webhooks)
			.set({ active: true, pausedReason: "failures", failures: 10 });
		await w.task();
		expect(await w.deliveries()).toHaveLength(0);
		const back = await updateWebhook(w.ctx, w.admin, made.webhook.id, {
			active: true,
		});
		expect(back.webhook).toMatchObject({ active: true, pausedReason: null });
		await w.task();
		expect(await w.deliveries()).toHaveLength(1);
	});

	it("rotating the secret resumes a webhook paused for an unreadable secret", async () => {
		const w = await world();
		const made = await w.hook();
		await w.ctx.db.update(webhooks).set({ pausedReason: "secret" });
		const out = await updateWebhook(w.ctx, w.admin, made.webhook.id, {
			rotateSecret: true,
		});
		expect(out.webhook.pausedReason).toBeNull();
	});

	it("deleting a webhook drops its pending deliveries", async () => {
		const w = await world();
		const made = await w.hook();
		await w.task();
		expect(await w.deliveries()).toHaveLength(1);
		await deleteWebhook(w.ctx, w.admin, made.webhook.id);
		expect(await w.deliveries()).toHaveLength(0);
	});
});

describe("what queues a delivery", () => {
	it("a title change: one task.updated with changes [title]", async () => {
		const w = await world();
		const t = await w.task();
		await w.hook();
		await updateTask(w.ctx, w.admin, t.id, { title: "Otro" });
		const rows = await w.deliveries();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			event: "task.updated",
			taskId: t.id,
			projectId: w.project.id,
			workspaceId: w.ws.id,
			actorId: w.ana.id,
			state: "pending",
			attempt: 0,
		});
		expect(JSON.parse(rows[0]?.changes ?? "null")).toEqual(["title"]);
	});

	it("several fields in one change are one delivery with every field named", async () => {
		const w = await world();
		const t = await w.task();
		await w.hook();
		await updateTask(w.ctx, w.admin, t.id, {
			title: "Otro",
			priority: "high",
			addAssigneeIds: [w.bob.id],
		});
		const rows = await w.deliveries();
		expect(rows).toHaveLength(1);
		expect(JSON.parse(rows[0]?.changes ?? "[]").sort()).toEqual([
			"assignees",
			"priority",
			"title",
		]);
	});

	it("a status change: task.status_changed and task.updated", async () => {
		const w = await world();
		const t = await w.task();
		await w.hook();
		await updateTask(w.ctx, w.admin, t.id, {
			statusId: w.status("En curso").id,
		});
		const rows = await w.deliveries();
		expect(rows.map((r) => r.event).sort()).toEqual([
			"task.status_changed",
			"task.updated",
		]);
		const updated = rows.find((r) => r.event === "task.updated");
		expect(JSON.parse(updated?.changes ?? "[]")).toEqual(["status"]);
	});

	it("a new task is task.created alone, even with assignees and labels", async () => {
		const w = await world();
		await w.hook();
		const t = await createTask(w.ctx, w.admin, {
			projectId: w.project.id,
			title: "Nueva",
			assigneeIds: [w.bob.id],
		});
		const rows = await w.deliveries();
		expect(rows.map((r) => r.event)).toEqual(["task.created"]);
		expect(rows[0]?.taskId).toBe(t.id);
	});

	it("delete and restore", async () => {
		const w = await world();
		const t = await w.task();
		await w.hook();
		await deleteTask(w.ctx, w.admin, t.id);
		await restoreTask(w.ctx, w.admin, t.id);
		expect((await w.deliveries()).map((r) => r.event)).toEqual([
			"task.deleted",
			"task.restored",
		]);
	});

	it("a comment: comment.created with the comment's id", async () => {
		const w = await world();
		const t = await w.task();
		await w.hook();
		const c = await createComment(w.ctx, w.admin, t.id, {
			body: "Texto privado del comentario",
		});
		const rows = await w.deliveries();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			event: "comment.created",
			taskId: t.id,
			commentId: c.id,
		});
	});

	it("bulk change of 200 tasks: 200 deliveries per subscribed event, no more", async () => {
		const w = await world();
		const ids: string[] = [];
		for (let i = 0; i < 200; i++) ids.push((await w.task(`T${i}`)).id);
		await w.hook({ events: ["task.updated", "task.status_changed"] });
		const target = w.status("En curso").id;
		await updateTasks(w.ctx, w.admin, ids.slice(0, 100), {
			statusId: target,
			priority: "low",
		});
		await updateTasks(w.ctx, w.admin, ids.slice(100), {
			statusId: target,
			priority: "low",
		});
		const rows = await w.deliveries();
		expect(rows.filter((r) => r.event === "task.updated")).toHaveLength(200);
		expect(rows.filter((r) => r.event === "task.status_changed")).toHaveLength(
			200,
		);
		expect(rows).toHaveLength(400);
	});

	it("one transaction with two history writes for a task is still one task.updated", async () => {
		const w = await world();
		const t = await w.task();
		await w.hook();
		await runTx(w.ctx, async (tx) => {
			await recordEvents(w.ctx, tx, w.admin, t.id, [
				{ kind: "title", data: { from: "a", to: "b" } },
			]);
			await recordEvents(w.ctx, tx, w.admin, t.id, [
				{ kind: "label_added", data: { labelId: "x" } },
			]);
		});
		const rows = await w.deliveries();
		expect(rows).toHaveLength(1);
		expect(JSON.parse(rows[0]?.changes ?? "[]").sort()).toEqual([
			"labels",
			"title",
		]);
		// The next transaction is a delivery of its own.
		await updateTask(w.ctx, w.admin, t.id, { title: "c" });
		expect(await w.deliveries()).toHaveLength(2);
	});

	it("a description edit merged into the previous history line still queues task.updated", async () => {
		const w = await world();
		const t = await w.task();
		await w.hook();
		await updateTask(w.ctx, w.admin, t.id, { description: "uno" });
		await updateTask(w.ctx, w.admin, t.id, { description: "uno dos" });
		const rows = await w.deliveries();
		expect(rows).toHaveLength(2);
		for (const r of rows)
			expect(JSON.parse(r.changes ?? "[]")).toEqual(["description"]);
	});

	it("history written with webhooks: false queues nothing", async () => {
		const w = await world();
		const t = await w.task();
		await w.hook();
		const { recordTaskEvents } = await import("./events");
		await runTx(w.ctx, (tx) =>
			recordTaskEvents(
				w.ctx,
				tx,
				w.admin,
				[
					{
						taskId: t.id,
						events: [{ kind: "title", data: { from: "a", to: "b" } }],
					},
				],
				{ webhooks: false },
			),
		);
		expect(await w.deliveries()).toHaveLength(0);
	});

	it("filters by event and by project", async () => {
		const w = await world();
		const { project: other } = await seedProject(w.ctx, {
			workspaceId: w.ws.id,
			key: "OTR",
		});
		await w.hook({ events: ["task.created"], projectIds: [other.id] });
		const t = await w.task();
		await updateTask(w.ctx, w.admin, t.id, { title: "x" });
		expect(await w.deliveries()).toHaveLength(0);
		const o = await createTask(w.ctx, w.admin, {
			projectId: other.id,
			title: "Fuera",
		});
		await updateTask(w.ctx, w.admin, o.id, { title: "y" });
		const rows = await w.deliveries();
		expect(rows.map((r) => [r.event, r.taskId])).toEqual([
			["task.created", o.id],
		]);
	});

	it("another workspace's webhooks hear nothing", async () => {
		const w = await world();
		const other = await setupTasks();
		await createWebhook(other.ctx, session(other.ana.id), other.ws.id, {
			url: "https://hooks.example.com/b",
			events: ["task.created"],
		});
		await w.hook();
		await w.task();
		expect(await w.deliveries()).toHaveLength(1);
		expect(
			await other.ctx.db.select().from(webhookEventDeliveries),
		).toHaveLength(0);
	});

	it("without a sending webhook, a history write costs one query, however many tasks", async () => {
		const w = await world();
		const ids: string[] = [];
		for (let i = 0; i < 200; i++) ids.push((await w.task(`T${i}`)).id);
		const entries = (n: number) =>
			ids.slice(0, n).map((taskId) => ({
				taskId,
				events: [{ kind: "title" as const, data: { from: "a", to: "b" } }],
			}));
		// Statements inside a transaction are not counted by `countQueries`:
		// with nothing to queue the path only reads, so it runs on `db` here.
		const cost = async (n: number) =>
			(
				await countQueries(w.ctx, (c) =>
					queueTaskWebhooks(c, c.db as unknown as Tx, w.admin, entries(n)),
				)
			).queries;
		expect(await cost(1)).toBe(1);
		expect(await cost(200)).toBe(1);
	});

	it("emitWebhookEvents queues for the workspace's matching webhooks", async () => {
		const w = await world();
		const t = await w.task();
		await w.hook({ events: ["task.updated"] });
		await runTx(w.ctx, (tx) =>
			emitWebhookEvents(
				w.ctx,
				tx,
				w.ws.id,
				[
					{
						event: "task.updated",
						projectId: w.project.id,
						taskId: t.id,
						changes: ["description"],
					},
					{ event: "task.created", projectId: w.project.id, taskId: t.id },
				],
				w.admin,
			),
		);
		const rows = await w.deliveries();
		expect(rows.map((r) => r.event)).toEqual(["task.updated"]);
	});
});

describe("the body, built when it is sent", () => {
	it("carries references and a summary, never a description or a comment's text", async () => {
		const w = await world();
		const t = await createTask(w.ctx, w.admin, {
			projectId: w.project.id,
			title: "Visible",
			description: "Texto privado de la descripción",
			assigneeIds: [w.bob.id],
		});
		await w.hook();
		const c = await createComment(w.ctx, w.admin, t.id, {
			body: "Texto privado del comentario",
		});
		const [row] = await w.deliveries();
		const body = (await buildWebhookBody(w.ctx, expectDefined(row))) as Record<
			string,
			unknown
		>;
		expect(body).toEqual({
			id: row?.eventId,
			event: "comment.created",
			at: row?.at,
			workspaceId: w.ws.id,
			projectId: w.project.id,
			actor: { id: w.ana.id, name: "Ana", kind: "person" },
			task: {
				id: t.id,
				ref: "PUL-1",
				title: "Visible",
				url: `https://pulso.test/w/${w.ws.slug}/t/PUL-1`,
				status: {
					id: t.statusId,
					name: "Por hacer",
					category: "unstarted",
				},
				priority: t.priority,
				assigneeIds: [w.bob.id],
			},
			comment: {
				id: c.id,
				url: `https://pulso.test/w/${w.ws.slug}/t/PUL-1#comment-${c.id}`,
			},
		});
		expect(JSON.stringify(body)).not.toContain("Texto privado");
	});

	it("task.updated carries the changed fields; task.deleted is built from the trash", async () => {
		const w = await world();
		const t = await w.task();
		await w.hook();
		await updateTask(w.ctx, w.admin, t.id, { title: "Nuevo" });
		const [updated] = await w.deliveries();
		expect(await buildWebhookBody(w.ctx, expectDefined(updated))).toMatchObject(
			{ event: "task.updated", changes: ["title"] },
		);
		await deleteTask(w.ctx, w.admin, t.id);
		const [, deleted] = await w.deliveries();
		expect(await buildWebhookBody(w.ctx, expectDefined(deleted))).toMatchObject(
			{ event: "task.deleted", task: { id: t.id, title: "Nuevo" } },
		);
		// The task is in the trash now: its earlier update is no longer sent.
		expect(await buildWebhookBody(w.ctx, expectDefined(updated))).toBeNull();
	});

	it("is skipped (null) when the creator can no longer read the task", async () => {
		const w = await world();
		const carl = await seedUser(w.ctx, { name: "Carl" });
		await seedMembership(w.ctx, {
			workspaceId: w.ws.id,
			userId: carl.id,
			role: "admin",
		});
		const { project: secret } = await seedProject(w.ctx, {
			workspaceId: w.ws.id,
			key: "SEC",
			visibility: "restricted",
		});
		await createWebhook(w.ctx, session(carl.id), w.ws.id, {
			url: "https://hooks.example.com/c",
			events: ["task.created"],
		});
		await createTask(w.ctx, w.admin, { projectId: secret.id, title: "S" });
		const [row] = await w.deliveries();
		expect(await buildWebhookBody(w.ctx, expectDefined(row))).not.toBeNull();
		// Carl stops administering: a restricted project is out of his sight.
		await w.ctx.db
			.update(memberships)
			.set({ role: "member" })
			.where(
				and(
					eq(memberships.userId, carl.id),
					eq(memberships.workspaceId, w.ws.id),
				),
			);
		expect(await buildWebhookBody(w.ctx, expectDefined(row))).toBeNull();
	});

	it("is skipped when the creator is gone or disabled, or the task left the webhook's projects", async () => {
		const w = await world();
		const { project: other } = await seedProject(w.ctx, {
			workspaceId: w.ws.id,
			key: "OTR",
		});
		const made = await w.hook({ projectIds: [w.project.id] });
		const t = await w.task();
		const [row] = await w.deliveries();
		const d = expectDefined(row);
		expect(await buildWebhookBody(w.ctx, d)).not.toBeNull();
		await updateWebhook(w.ctx, w.admin, made.webhook.id, {
			projectIds: [other.id],
		});
		expect(await buildWebhookBody(w.ctx, d)).toBeNull();
		await updateWebhook(w.ctx, w.admin, made.webhook.id, { projectIds: null });
		expect(await buildWebhookBody(w.ctx, d)).not.toBeNull();
		await w.ctx.db.update(webhooks).set({ createdBy: null });
		expect(await buildWebhookBody(w.ctx, d)).toBeNull();
		expect(t.id).toBe(d.taskId);
	});

	it("ping: no project, no task", async () => {
		const w = await world();
		const made = await w.hook();
		const id = await pingWebhook(w.ctx, w.admin, made.webhook.id);
		const row = expectDefined(
			(
				await w.ctx.db
					.select()
					.from(webhookEventDeliveries)
					.where(eq(webhookEventDeliveries.id, id))
			)[0],
		);
		const body = (await buildWebhookBody(w.ctx, row)) as Record<
			string,
			unknown
		>;
		expect(body).toMatchObject({
			event: "ping",
			workspaceId: w.ws.id,
			projectId: null,
		});
		expect(body.task).toBeUndefined();
	});
});

describe("history and redelivery", () => {
	it(`lists the last ${WEBHOOK_HISTORY} deliveries, newest first, without bodies`, async () => {
		const w = await world();
		const made = await w.hook({ events: ["task.created"] });
		for (let i = 0; i < WEBHOOK_HISTORY + 5; i++) {
			await w.task(`T${i}`);
			w.ctx.advance(1);
		}
		const list = await listWebhookDeliveries(w.ctx, w.admin, made.webhook.id);
		expect(list).toHaveLength(WEBHOOK_HISTORY);
		expect(list[0]?.createdAt).toBeGreaterThan(list[1]?.createdAt ?? 0);
		expect(list[0]).toEqual({
			id: expect.any(String),
			event: "task.created",
			state: "pending",
			attempt: 0,
			status: null,
			durationMs: null,
			createdAt: expect.any(Number),
			lastAt: null,
		});
	});

	it("redeliver queues a new row with the same event id and references", async () => {
		const w = await world();
		const made = await w.hook({ events: ["task.created"] });
		await w.task();
		const [first] = await w.deliveries();
		await w.ctx.db
			.update(webhookEventDeliveries)
			.set({ state: "failed", attempt: 5 });
		const again = await redeliver(w.ctx, w.admin, expectDefined(first).id);
		const rows = await w.deliveries();
		expect(rows).toHaveLength(2);
		const copy = expectDefined(rows.find((r) => r.id === again));
		expect(copy).toMatchObject({
			eventId: first?.eventId,
			event: "task.created",
			taskId: first?.taskId,
			webhookId: made.webhook.id,
			attempt: 0,
			state: "pending",
		});
		// One still waiting is not sent twice.
		expect((await rejection(redeliver(w.ctx, w.admin, copy.id)))?.code).toBe(
			"conflict",
		);
		expect(
			(await rejection(redeliver(w.ctx, session(w.bob.id), copy.id)))?.code,
		).toBe("forbidden");
	});
});
