import { UNREADABLE } from "@cactusdeck/pulso-shared";
import { eq, like } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor, Ctx, Policy } from "./ctx";
import {
	instanceSettings,
	taskEvents,
	tasks,
	webhookEventDeliveries,
} from "./db/schema";
import { afterCommitIdle, runTx } from "./db/tx";
import type { AfterCommitEvent, TaskEventsHookArgs } from "./extensions";
import { assertCan, can } from "./policy";
import {
	getImport,
	loadImportBundle,
	readImportFile,
	startImport,
	uploadImport,
} from "./services/imports";
import { runImportChunk } from "./services/importWriter";
import { createTask, updateTask } from "./services/tasks";
import { undoEvent } from "./services/undo";
import { createWebhook } from "./services/webhooks";
import { expectDefined, seedUser } from "./testing/fixtures";
import type { TestCtx } from "./testing/harness";
import { byteStream } from "./testing/importFixtures";
import { as, rejection, setupTasks } from "./testing/taskFixtures";

const allowAll: Policy = async () => true;

const tokenActor = (
	userId: string,
	workspaceId: string,
	scope: "read" | "write",
	projectIds: string[] | null = null,
): Extract<Actor, { kind: "user" }> => ({
	kind: "user",
	userId,
	via: "api",
	token: {
		id: "tok",
		workspaceId,
		scope,
		projectIds,
		clientName: null,
	},
});

/** Rows a listener wrote, by key prefix. */
const auditRows = async (ctx: Ctx) =>
	(
		await ctx.db
			.select()
			.from(instanceSettings)
			.where(like(instanceSettings.key, "audit:%"))
	).map((r) => r.key);

const within = <T>(p: Promise<T>, ms: number): Promise<T> =>
	Promise.race([
		p,
		new Promise<T>((_, reject) =>
			setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms),
		),
	]);

describe("ext.* actions and the order of the checks", () => {
	it("with a policy that says yes to everything, Community's hard limits still win", async () => {
		const s = await setupTasks();
		s.ctx.policies = [allowAll];
		const ws = { type: "workspace", workspaceId: s.ws.id } as const;
		const project = {
			type: "project",
			workspaceId: s.ws.id,
			projectId: s.project.id,
		} as const;
		const stranger = await seedUser(s.ctx, { name: "Sin rol" });
		const off = await seedUser(s.ctx, { name: "Apagada", disabledAt: 1 });

		// No role anywhere: never an instance admin, never a workspace creator.
		expect(
			await can(s.ctx, as(stranger.id), "instance.manage", {
				type: "instance",
			}),
		).toBe(false);
		expect(
			await can(s.ctx, as(stranger.id), "workspace.create", {
				type: "instance",
			}),
		).toBe(false);
		// A plain member is not an instance admin either, whatever the resource.
		expect(
			await can(s.ctx, as(s.bob.id), "instance.manage", { type: "instance" }),
		).toBe(false);
		expect(await can(s.ctx, as(s.bob.id), "workspace.create", ws)).toBe(false);
		// An instance admin still is.
		expect(
			await can(s.ctx, as(s.ana.id), "instance.manage", { type: "instance" }),
		).toBe(true);
		// A read token never writes.
		expect(
			await can(
				s.ctx,
				tokenActor(s.ana.id, s.ws.id, "read"),
				"project.write",
				project,
			),
		).toBe(false);
		// A disabled person gets nothing.
		for (const action of ["ext.demo.read", "workspace.read"] as const)
			expect(await can(s.ctx, as(off.id), action, ws)).toBe(false);
	});

	it("without a policy nobody gets ext.*, not even an instance admin or Pulso itself", async () => {
		const s = await setupTasks();
		const ws = { type: "workspace", workspaceId: s.ws.id } as const;
		expect(await can(s.ctx, as(s.bob.id), "ext.demo.read", ws)).toBe(false);
		expect(await can(s.ctx, as(s.ana.id), "ext.demo.read", ws)).toBe(false);
		expect(await can(s.ctx, { kind: "system" }, "ext.demo.read", ws)).toBe(
			false,
		);
		s.ctx.policies = [
			async ({ action }, next) =>
				action.startsWith("ext.demo.") ? true : next(),
		];
		expect(await can(s.ctx, as(s.bob.id), "ext.demo.read", ws)).toBe(true);
		// The policy decides its own actions only; Community keeps the rest.
		expect(await can(s.ctx, as(s.bob.id), "workspace.manage", ws)).toBe(false);
	});

	it("a token reaches an ext.* action only when the extension declared it for that scope", async () => {
		const s = await setupTasks();
		s.ctx.policies = [allowAll];
		const ws = { type: "workspace", workspaceId: s.ws.id } as const;
		const read = tokenActor(s.ana.id, s.ws.id, "read");
		const write = tokenActor(s.ana.id, s.ws.id, "write");
		expect(await can(s.ctx, read, "ext.demo.read", ws)).toBe(false);
		s.ctx.hooks.tokenActions = {
			read: new Set(["ext.demo.read"]),
			// Not ext.*: ignored, tokens never administer.
			write: new Set(["ext.demo.write", "workspace.manage"]),
		};
		expect(await can(s.ctx, read, "ext.demo.read", ws)).toBe(true);
		expect(await can(s.ctx, read, "ext.demo.write", ws)).toBe(false);
		expect(await can(s.ctx, write, "ext.demo.write", ws)).toBe(true);
		expect(await can(s.ctx, write, "workspace.manage", ws)).toBe(false);
		expect(await can(s.ctx, write, "ext.demo.other", ws)).toBe(false);
		// Another workspace does not exist for the token.
		expect(
			await can(s.ctx, read, "ext.demo.read", {
				type: "workspace",
				workspaceId: "other",
			}),
		).toBe(false);
	});

	it("on the instance a policy decides the extension's own actions", async () => {
		const s = await setupTasks();
		const instance = { type: "instance" } as const;
		const admin = as(s.ana.id);
		const member = as(s.bob.id);
		const system: Actor = { kind: "system" };
		// Without a policy, and when the policy passes, Community says no to all.
		for (const policies of [[], [(async (_q, next) => next()) as Policy]]) {
			s.ctx.policies = policies;
			for (const actor of [admin, member, system])
				expect(await can(s.ctx, actor, "ext.demo.manage", instance)).toBe(
					false,
				);
		}
		s.ctx.policies = [
			async ({ actor, action }, next) =>
				action === "ext.demo.manage"
					? actor.kind === "system" || actor.userId === s.bob.id
					: next(),
		];
		expect(await can(s.ctx, member, "ext.demo.manage", instance)).toBe(true);
		expect(await can(s.ctx, system, "ext.demo.manage", instance)).toBe(true);
		// The policy's no stands, also for an installation admin.
		expect(await can(s.ctx, admin, "ext.demo.manage", instance)).toBe(false);
		await assertCan(s.ctx, member, "ext.demo.manage", instance);
		await runTx(s.ctx, async (tx) => {
			expect(await can(s.ctx, member, "ext.demo.manage", instance, tx)).toBe(
				true,
			);
		});
	});

	it("a yes to everything never grants a Community instance action, nor anything to a disabled person", async () => {
		const s = await setupTasks();
		s.ctx.policies = [allowAll];
		const instance = { type: "instance" } as const;
		const ws = { type: "workspace", workspaceId: s.ws.id } as const;
		const project = {
			type: "project",
			workspaceId: s.ws.id,
			projectId: s.project.id,
		} as const;
		const stranger = await seedUser(s.ctx, { name: "Sin rol" });
		for (const who of [as(s.bob.id), as(stranger.id)]) {
			for (const action of ["instance.manage", "workspace.create"] as const)
				for (const resource of [instance, ws, project])
					expect(await can(s.ctx, who, action, resource)).toBe(false);
			// Any Community action aimed at the installation is one, too.
			for (const action of ["workspace.manage", "project.write"] as const)
				expect(await can(s.ctx, who, action, instance)).toBe(false);
		}
		const off = await seedUser(s.ctx, {
			name: "Apagada",
			isInstanceAdmin: true,
			disabledAt: 1,
		});
		for (const resource of [instance, ws, project])
			expect(await can(s.ctx, as(off.id), "ext.demo.manage", resource)).toBe(
				false,
			);
	});

	it("a project-limited token writes ext.* only on its projects, like project.write", async () => {
		const s = await setupTasks();
		s.ctx.policies = [allowAll];
		s.ctx.hooks.tokenActions = {
			read: new Set(["ext.demo.read", "ext.demo.both"]),
			write: new Set(["ext.demo.write", "ext.demo.both"]),
		};
		const ws = { type: "workspace", workspaceId: s.ws.id } as const;
		const on = (projectId: string) =>
			({ type: "project", workspaceId: s.ws.id, projectId }) as const;
		const listed = on(s.project.id);
		const unlisted = on("not-listed");
		const limited = (scope: "read" | "write", ids = [s.project.id]) =>
			tokenActor(s.ana.id, s.ws.id, scope, ids);

		const write = limited("write");
		expect(await can(s.ctx, write, "ext.demo.write", ws)).toBe(false);
		expect(await can(s.ctx, write, "ext.demo.write", listed)).toBe(true);
		expect(await can(s.ctx, write, "ext.demo.write", unlisted)).toBe(false);
		// The same answers as project.write on every project.
		for (const actor of [write, limited("write", []), limited("read")])
			for (const resource of [listed, unlisted])
				expect(await can(s.ctx, actor, "ext.demo.write", resource)).toBe(
					await can(s.ctx, actor, "project.write", resource),
				);
		expect(await can(s.ctx, limited("write", []), "ext.demo.write", ws)).toBe(
			false,
		);
		// Declared as a read too, it is still a write for the project list.
		for (const actor of [write, limited("read")])
			expect(await can(s.ctx, actor, "ext.demo.both", ws)).toBe(false);
		// A read is like workspace.read, and without a list nothing changes.
		expect(await can(s.ctx, write, "ext.demo.read", ws)).toBe(true);
		const open = tokenActor(s.ana.id, s.ws.id, "write");
		expect(await can(s.ctx, open, "ext.demo.write", ws)).toBe(true);
	});

	it("no token gets an undeclared ext.* action, nor any ext.* action on the instance", async () => {
		const s = await setupTasks();
		s.ctx.policies = [allowAll];
		s.ctx.hooks.tokenActions = {
			read: new Set(["ext.demo.read"]),
			write: new Set(["ext.demo.write"]),
		};
		const ws = { type: "workspace", workspaceId: s.ws.id } as const;
		const project = {
			type: "project",
			workspaceId: s.ws.id,
			projectId: s.project.id,
		} as const;
		// Ana administers the installation; her tokens never do.
		for (const scope of ["read", "write"] as const)
			for (const ids of [null, [s.project.id]]) {
				const token = tokenActor(s.ana.id, s.ws.id, scope, ids);
				for (const resource of [{ type: "instance" } as const, ws, project])
					expect(await can(s.ctx, token, "ext.demo.other", resource)).toBe(
						false,
					);
				for (const action of ["ext.demo.read", "ext.demo.write"] as const)
					expect(await can(s.ctx, token, action, { type: "instance" })).toBe(
						false,
					);
			}
	});
});

/** A webhook that wants every task change, so a write queues a delivery. */
async function withWebhook(s: Awaited<ReturnType<typeof setupTasks>>) {
	await createWebhook(s.ctx, as(s.ana.id), s.ws.id, {
		url: "https://hooks.example.com/pulso",
		events: ["task.created", "task.updated"],
	});
}

describe("task event listeners", () => {
	it("a listener writes with the tx, in the same transaction as the change", async () => {
		const s = await setupTasks();
		const task = await createTask(s.ctx, as(s.ana.id), {
			projectId: s.project.id,
			title: "Uno",
		});
		const seen: TaskEventsHookArgs[] = [];
		s.ctx.hooks.taskEvents = [
			async (a) => {
				seen.push(a);
				for (const e of a.entries)
					await a.tx.insert(instanceSettings).values({
						key: `audit:${e.taskId}`,
						value: e.events[0]?.kind ?? "",
					});
			},
		];
		await updateTask(s.ctx, as(s.ana.id), task.id, { title: "Dos" });
		expect(await auditRows(s.ctx)).toEqual([`audit:${task.id}`]);
		expect(seen).toHaveLength(1);
		const args = expectDefined(seen[0]);
		// Its ctx reads and writes through the transaction.
		expect(args.ctx.db).toBe(args.tx);
		expect(args.actor).toEqual(as(s.ana.id));
		expect(args.imported).toBeUndefined();
	});

	it("a listener that throws rolls everything back: no change, no webhook, no live event, no afterCommit", async () => {
		const s = await setupTasks();
		await withWebhook(s);
		const task = await createTask(s.ctx, as(s.ana.id), {
			projectId: s.project.id,
			title: "Uno",
		});
		const deliveries = (await s.ctx.db.select().from(webhookEventDeliveries))
			.length;
		const published = s.ctx.published.length;
		const after: AfterCommitEvent[] = [];
		s.ctx.hooks.afterCommit = [async (e) => void after.push(e)];
		s.ctx.hooks.taskEvents = [
			async () => {
				throw new Error("audit full");
			},
		];
		const err = await rejection(
			updateTask(s.ctx, as(s.ana.id), task.id, { title: "Dos" }),
		);
		expect(err?.message).toBe("audit full");
		await afterCommitIdle(s.ctx);
		const [row] = await s.ctx.db
			.select({ title: tasks.title })
			.from(tasks)
			.where(eq(tasks.id, task.id));
		expect(row?.title).toBe("Uno");
		expect((await s.ctx.db.select().from(webhookEventDeliveries)).length).toBe(
			deliveries,
		);
		expect(s.ctx.published.length).toBe(published);
		expect(after).toEqual([]);
	});

	it("afterCommit runs once, after the commit, with the entries", async () => {
		const s = await setupTasks();
		const task = await createTask(s.ctx, as(s.ana.id), {
			projectId: s.project.id,
			title: "Uno",
		});
		const after: { e: AfterCommitEvent; title: string | undefined }[] = [];
		s.ctx.hooks.afterCommit = [
			async (e) => {
				// Committed: a plain read (outside any transaction) sees it.
				const [row] = await s.ctx.db
					.select({ title: tasks.title })
					.from(tasks)
					.where(eq(tasks.id, task.id));
				after.push({ e, title: row?.title });
			},
		];
		await updateTask(s.ctx, as(s.ana.id), task.id, { title: "Dos" });
		await afterCommitIdle(s.ctx);
		expect(after).toHaveLength(1);
		const first = expectDefined(after[0]);
		expect(first.title).toBe("Dos");
		expect(first.e.kind).toBe("task");
		if (first.e.kind !== "task") return;
		expect(first.e.actor).toEqual(as(s.ana.id));
		expect(first.e.entries.map((x) => x.taskId)).toEqual([task.id]);
		expect(first.e.entries[0]?.events.map((x) => x.kind)).toEqual(["title"]);
	});

	it("an afterCommit that fails is only logged, and the change stays", async () => {
		const s = await setupTasks();
		const task = await createTask(s.ctx, as(s.ana.id), {
			projectId: s.project.id,
			title: "Uno",
		});
		let second = 0;
		s.ctx.hooks.afterCommit = [
			async () => {
				throw new Error("mailbox down");
			},
			async () => {
				second++;
			},
		];
		await updateTask(s.ctx, as(s.ana.id), task.id, { title: "Dos" });
		await afterCommitIdle(s.ctx);
		expect(second).toBe(1);
		expect(s.ctx.warnings.some((w) => w.includes("mailbox down"))).toBe(true);
	});

	it("an afterCommit whose error throws when read is logged as unreadable, and the next work still runs", async () => {
		const s = await setupTasks();
		const task = await createTask(s.ctx, as(s.ana.id), {
			projectId: s.project.id,
			title: "Uno",
		});
		// Its message throws, and what that throws throws again when read.
		const poisoned = new Error("x");
		Object.defineProperty(poisoned, "message", {
			get() {
				throw Object.create(null);
			},
		});
		let second = 0;
		s.ctx.hooks.afterCommit = [
			async () => {
				throw poisoned;
			},
			async () => {
				second++;
			},
		];
		await updateTask(s.ctx, as(s.ana.id), task.id, { title: "Dos" });
		await within(afterCommitIdle(s.ctx), 1000);
		expect(second).toBe(1);
		expect(s.ctx.warnings.some((w) => w.includes(UNREADABLE))).toBe(true);
		// The chain is not poisoned: the next commit's work runs too.
		await updateTask(s.ctx, as(s.ana.id), task.id, { title: "Tres" });
		await within(afterCommitIdle(s.ctx), 1000);
		expect(second).toBe(2);
	});

	it("an afterCommit may write again: it runs outside the write queue", async () => {
		const s = await setupTasks();
		const task = await createTask(s.ctx, as(s.ana.id), {
			projectId: s.project.id,
			title: "Uno",
		});
		s.ctx.hooks.afterCommit = [
			async () => {
				await runTx(s.ctx, (tx) =>
					tx
						.insert(instanceSettings)
						.values({ key: "audit:after", value: "1" }),
				);
			},
		];
		await within(
			updateTask(s.ctx, as(s.ana.id), task.id, { title: "Dos" }),
			1000,
		);
		await within(afterCommitIdle(s.ctx), 1000);
		expect(await auditRows(s.ctx)).toEqual(["audit:after"]);
	});

	for (const how of ["the listener's ctx", "a captured ctx"] as const)
		it(`a listener calling runTx through ${how} is refused at once, and the queue keeps serving`, async () => {
			const s = await setupTasks();
			const task = await createTask(s.ctx, as(s.ana.id), {
				projectId: s.project.id,
				title: "Uno",
			});
			const outer: TestCtx = s.ctx;
			s.ctx.hooks.taskEvents = [
				async (a) => {
					await runTx(how === "a captured ctx" ? outer : a.ctx, async () => 1);
				},
			];
			const t0 = Date.now();
			const err = await within(
				rejection(updateTask(s.ctx, as(s.ana.id), task.id, { title: "Dos" })),
				1000,
			);
			expect(Date.now() - t0).toBeLessThan(1000);
			expect(err?.message).toMatch(/cannot be nested/);
			s.ctx.hooks.taskEvents = [];
			const next = await within(
				updateTask(s.ctx, as(s.ana.id), task.id, { title: "Tres" }),
				1000,
			);
			expect(next.title).toBe("Tres");
		});

	it("a group undo that fails in its savepoint fires neither listeners' rows nor afterCommit", async () => {
		const s = await setupTasks();
		const agent: Actor = {
			...tokenActor(s.ana.id, s.ws.id, "write"),
			via: "mcp",
			agentSessionId: "S1",
		};
		const task = await createTask(s.ctx, as(s.ana.id), {
			projectId: s.project.id,
			title: "Uno",
		});
		// One change of two dates by the agent: one undo group.
		await updateTask(s.ctx, agent, task.id, {
			startDate: "2026-02-01",
			dueDate: "2026-02-10",
		});
		// Someone else moves the due date: undoing the group cannot finish.
		s.ctx.advance(1000);
		await updateTask(s.ctx, as(s.ana.id), task.id, { dueDate: "2026-03-01" });
		const [start] = await s.ctx.db
			.select({ id: taskEvents.id })
			.from(taskEvents)
			.where(eq(taskEvents.kind, "start_date"));
		const after: AfterCommitEvent[] = [];
		const listened: string[] = [];
		s.ctx.hooks.taskEvents = [
			async (a) => {
				for (const e of a.entries)
					for (const ev of e.events) {
						listened.push(ev.kind);
						await a.tx.insert(instanceSettings).values({
							key: `audit:${ev.kind}:${listened.length}`,
							value: "1",
						});
					}
			},
		];
		s.ctx.hooks.afterCommit = [async (e) => void after.push(e)];
		const result = await undoEvent(
			s.ctx,
			agent,
			expectDefined(start, "start_date event").id,
		);
		await afterCommitIdle(s.ctx);
		expect(result).toEqual({ undone: false, reason: "changed_since" });
		// The listener ran for the start date inside the savepoint, and its row went with it.
		expect(listened).toContain("start_date");
		expect(await auditRows(s.ctx)).toEqual([]);
		expect(after).toEqual([]);
		const [row] = await s.ctx.db
			.select({ startDate: tasks.startDate })
			.from(tasks)
			.where(eq(tasks.id, task.id));
		expect(row?.startDate).toBe("2026-02-01");
	});

	it("listeners also run for an import, told it is one", async () => {
		const s = await setupTasks();
		const seen: { imported: boolean | undefined; n: number }[] = [];
		const after: AfterCommitEvent[] = [];
		s.ctx.hooks.taskEvents = [
			async (a) =>
				void seen.push({ imported: a.imported, n: a.entries.length }),
		];
		s.ctx.hooks.afterCommit = [async (e) => void after.push(e)];
		const admin = as(s.ana.id);
		const job = await uploadImport(
			s.ctx,
			admin,
			s.ws.id,
			{ source: "jira", fileName: "x.csv" },
			byteStream(
				"Summary,Issue key,Status\nUna,IMP-1,To Do\nDos,IMP-2,To Do\n",
			),
		);
		await readImportFile(s.ctx, job.id);
		const preview = expectDefined(
			(await getImport(s.ctx, admin, job.id)).preview,
		);
		await startImport(s.ctx, admin, job.id, {
			projects: preview.projects.map(({ externalId, key, name }) => ({
				externalId,
				key,
				name,
			})),
		});
		const bundle = await loadImportBundle(s.ctx, job.id);
		while ((await runImportChunk(s.ctx, job.id, bundle)) !== "done");
		await afterCommitIdle(s.ctx);
		const imported = seen.filter((x) => x.imported === true);
		expect(imported.reduce((n, x) => n + x.n, 0)).toBe(2);
		const afterTasks = after.filter(
			(e) => e.kind === "task" && e.imported === true,
		);
		expect(afterTasks.length).toBeGreaterThan(0);
	});
});
