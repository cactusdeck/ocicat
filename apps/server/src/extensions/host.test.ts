import {
	type Actor,
	afterCommitIdle,
	type Ctx,
	can,
	createTask,
	type Policy,
	purgeOrphanFiles,
	queueAfterCommit,
	runTx,
	updateTask,
} from "@cactusdeck/pulso-core";
import { PulsoError, UNREADABLE } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import * as sqliteCore from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { startJobs } from "../jobs";
import { shutdownInOrder } from "../shutdown";
import { makeTestApp } from "../testing/client";
import { bootWork } from "../testing/work";
import { createExtensionHost, type ExtensionHost } from "./host";
import { notesTable, sampleExtension } from "./testing/sampleExtension";
import type { Extension, ExtensionParts } from "./types";

const DAY = 24 * 60 * 60 * 1000;
const NOTES = notesTable(sqliteCore);
const EXT_MIGRATIONS = sqliteCore.sqliteTable("__ocicat_ext_migrations", {
	ext: sqliteCore.text("ext").notNull(),
	tag: sqliteCore.text("tag").notNull(),
});

/** A booted app with people and projects, and a host whose lines are kept. */
async function world(beforeMigrating?: (ext: { id: string }) => Promise<void>) {
	const w = await bootWork();
	const lines: string[] = [];
	const host = createExtensionHost({
		ctx: w.t.ctx,
		config: w.t.config,
		...(beforeMigrating ? { beforeMigrating } : {}),
		log: {
			info: (m) => lines.push(`info ${m}`),
			warn: (m) => lines.push(`warn ${m}`),
			error: (m) => lines.push(`error ${m}`),
		},
	});
	const user = (userId: string): Actor => ({
		kind: "user",
		userId,
		via: "web",
	});
	const ws = { type: "workspace", workspaceId: w.ws.id } as const;
	const notes = async () =>
		(await w.t.ctx.db.select({ id: NOTES.id }).from(NOTES)).length;
	return { ...w, host, lines, user, ws, notes, ctx: w.t.ctx };
}

/** What an extension may change in ctx, to compare before and after. */
const seams = (ctx: Ctx) => ({
	policies: ctx.policies.length,
	taskEvents: ctx.hooks.taskEvents.length,
	adminEvents: ctx.hooks.adminEvents.length,
	afterCommit: ctx.hooks.afterCommit.length,
	read: [...ctx.hooks.tokenActions.read],
	write: [...ctx.hooks.tokenActions.write],
	brand: ctx.hooks.brand !== null,
});
const EMPTY = {
	policies: 0,
	taskEvents: 0,
	adminEvents: 0,
	afterCommit: 0,
	read: [],
	write: [],
	brand: false,
};

/** Long enough for anything that does not wait to have happened. */
const settle = () => new Promise<void>((r) => setTimeout(r, 50));

function deferred() {
	let resolve: () => void = () => {};
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

/** Takes the write queue and keeps it until `release()`. */
function hold(ctx: Ctx) {
	const entered = deferred();
	const gate = deferred();
	const done = runTx(ctx, async () => {
		entered.resolve();
		await gate.promise;
	});
	return {
		entered: entered.promise,
		release: async () => {
			gate.resolve();
			await done;
		},
	};
}

/** The sample with nothing to migrate and a listener of every kind. */
const tableless = (options: Parameters<typeof sampleExtension>[0] = {}) =>
	sampleExtension({
		...options,
		parts: {
			migrations: undefined,
			hooks: {
				taskEvents: [async () => {}],
				adminEvents: [async () => {}],
				afterCommit: [async () => {}],
			},
			tokenActions: { read: ["ext.sample.read"] },
			maintenance: [],
			...options.parts,
		},
	});
const PLUGGED = {
	policies: 1,
	taskEvents: 1,
	adminEvents: 1,
	afterCommit: 1,
	read: ["ext.sample.read"],
	write: [],
	brand: true,
};

describe("ExtensionHost.activate", { timeout: 30_000 }, () => {
	it("plugs in the policy, the listeners, the token actions and the maintenance steps", async () => {
		const w = await world();
		const bea = w.user(w.bea.user.id);
		expect(seams(w.ctx)).toEqual(EMPTY);
		expect(await can(w.ctx, bea, "ext.sample.read", w.ws)).toBe(false);

		const ext = sampleExtension();
		expect(await w.host.activate(ext)).toEqual({
			state: "active",
			id: "sample",
			version: "1.0.0",
		});
		expect(w.host.status()).toEqual({
			state: "active",
			id: "sample",
			version: "1.0.0",
		});
		expect(w.host.active()?.ext).toBe(ext);
		expect(seams(w.ctx)).toEqual({
			...EMPTY,
			policies: 1,
			taskEvents: 1,
			read: ["ext.sample.read"],
			brand: true,
		});
		expect(ext.probe.calls).toEqual(["sample:setup", "sample:start"]);
		expect(ext.probe.started).toBe(true);

		// The policy: who reads the workspace reads the notes; nobody else, and nothing else.
		expect(await can(w.ctx, bea, "ext.sample.read", w.ws)).toBe(true);
		expect(
			await can(w.ctx, w.user(w.gus.user.id), "ext.sample.read", w.ws),
		).toBe(true);
		expect(await can(w.ctx, w.admin, "ext.other.read", w.ws)).toBe(false);
		expect(
			await can(w.ctx, w.admin, "ext.sample.read", { type: "instance" }),
		).toBe(false);

		// The listener counts task events in the module's own table.
		expect(await w.notes()).toBe(0);
		await createTask(w.ctx, w.admin, { projectId: w.open.id, title: "New" });
		expect(await w.notes()).toBeGreaterThan(0);

		// One maintenance step, named after the module.
		const steps = w.host.maintenanceSteps();
		expect(steps.map((s) => s.name)).toEqual(["[ext:sample] notes"]);
		expect(await steps[0]?.run()).toMatch(/^\d+ notes$/);
	});

	it("hands over the very same ctx (the same write queue) and the host's own libraries", async () => {
		const w = await world();
		const ext = sampleExtension();
		await w.host.activate(ext);
		const host = ext.probe.host;
		expect(host?.ctx).toBe(w.ctx);
		expect(host?.ctx.db).toBe(w.ctx.db);
		expect(host?.apiVersion).toBe(1);
		expect(host?.ocicatVersion).toBe(w.ctx.version);
		expect(host?.dialect).toBe(w.ctx.dialect);
		expect(host?.core.runTx).toBe(runTx);
		expect(host?.shared.z).toBe(host?.lib.z);
		expect(typeof host?.lib.Hono).toBe("function");
		expect(typeof host?.lib.drizzle.orm.eq).toBe("function");
		expect(typeof host?.lib.drizzle.sqlite.sqliteTable).toBe("function");
		expect(typeof host?.lib.drizzle.pg.pgTable).toBe("function");
		host?.log.info("hello");
		host?.log.warn("cuidado");
		host?.log.error("bad");
		expect(w.lines.slice(-3)).toEqual([
			"info [ext:sample] hello",
			"warn [ext:sample] cuidado",
			"error [ext:sample] bad",
		]);
	});

	it("gives the module its own files under ext/<id>/, which the orphan sweep never takes", async () => {
		const w = await world();
		const ext = sampleExtension();
		await w.host.activate(ext);
		const files = ext.probe.host?.files;
		const key = crypto.randomUUID();
		await files?.put(key, new Uint8Array([1, 2]));
		expect(
			Array.from((await w.ctx.files.get(`ext/sample/${key}`)) ?? []),
		).toEqual([1, 2]);
		expect(Array.from((await files?.get(key)) ?? [])).toEqual([1, 2]);
		const listed: string[] = [];
		if (files) for await (const f of files.list("")) listed.push(f.key);
		expect(listed).toEqual([key]);
		await expect(files?.put("../x", new Uint8Array([1]))).rejects.toThrow();
		await expect(
			files?.put(`ext/other/${key}`, new Uint8Array([1])),
		).rejects.toThrow();
		w.t.ctx.advance(10 * DAY);
		await purgeOrphanFiles(w.ctx);
		expect(await files?.get(key)).not.toBeNull();
		await files?.delete(key);
		expect(await files?.get(key)).toBeNull();
	});

	it("drops token actions outside ext.<id>.*", async () => {
		const w = await world();
		await w.host.activate(
			sampleExtension({
				parts: {
					tokenActions: {
						read: ["ext.sample.read", "ext.other.read", "workspace.manage"],
						write: ["ext.sample.write", "project.manage", "ext.samplex.write"],
					},
				},
			}),
		);
		expect(seams(w.ctx).read).toEqual(["ext.sample.read"]);
		expect(seams(w.ctx).write).toEqual(["ext.sample.write"]);
		expect(w.lines.join("\n")).toContain("workspace.manage");
	});

	it("an apiVersion other than the host's: incompatible, and setup is never called", async () => {
		const w = await world();
		const ext = sampleExtension({ apiVersion: 2 });
		const status = await w.host.activate(ext);
		expect(status).toMatchObject({
			state: "incompatible",
			id: "sample",
			version: "1.0.0",
		});
		expect(
			status.state !== "none" && "message" in status && status.message,
		).toMatch(/2/);
		expect(ext.probe.calls).toEqual([]);
		expect(seams(w.ctx)).toEqual(EMPTY);
		expect(w.host.active()).toBeNull();
	});

	it.each(["Sample", "s", "1abc", "sample_x", "demo-x", "a".repeat(32), ""])(
		"an invalid id (%j) fails without calling setup",
		async (id) => {
			const w = await world();
			const ext = sampleExtension({ id });
			expect(await w.host.activate(ext)).toMatchObject({
				state: "failed",
				id,
			});
			expect(ext.probe.calls).toEqual([]);
			expect(seams(w.ctx)).toEqual(EMPTY);
		},
	);

	it("garbage instead of an extension fails cleanly", async () => {
		const w = await world();
		for (const junk of [
			null,
			{},
			{ id: "sample", version: "1", apiVersion: 1 },
			{ id: "sample", version: 3, apiVersion: 1, setup: async () => ({}) },
		])
			expect((await w.host.activate(junk as unknown as Extension)).state).toBe(
				"failed",
			);
		expect(seams(w.ctx)).toEqual(EMPTY);
	});

	it("a setup that throws: failed with its message, nothing left in policies or hooks", async () => {
		const w = await world();
		const ext = sampleExtension({ throwIn: "setup" });
		expect(await w.host.activate(ext)).toEqual({
			state: "failed",
			id: "sample",
			version: "1.0.0",
			message: "setup failed on purpose",
			text: expect.any(Object),
		});
		expect(seams(w.ctx)).toEqual(EMPTY);
		expect(w.host.maintenanceSteps()).toEqual([]);
		expect(w.lines.join("\n")).toContain("setup failed on purpose");
	});

	it.each<[string, Partial<Record<keyof ExtensionParts, unknown>>]>([
		["listeners that are not a list", { hooks: { taskEvents: "x" } }],
		["a listener that is not a function", { hooks: { afterCommit: [1] } }],
		["a policy that is not a function", { policy: {} }],
		["a step without run", { maintenance: [{ name: "x" }] }],
		["migrations without this dialect", { migrations: {} }],
		["a start that is not a function", { start: 3 }],
	])(
		"parts with %s: failed, disposed, nothing plugged in",
		async (_why, parts) => {
			const w = await world();
			const ext = sampleExtension({ parts });
			expect((await w.host.activate(ext)).state).toBe("failed");
			expect(ext.probe.calls).toEqual(["sample:setup", "sample:dispose"]);
			expect(seams(w.ctx)).toEqual(EMPTY);
		},
	);

	it("a start that throws: what was plugged in comes out again and dispose is called", async () => {
		const w = await world();
		const ext = sampleExtension({ throwIn: "start" });
		expect(await w.host.activate(ext)).toMatchObject({
			state: "failed",
			message: "start failed on purpose",
		});
		expect(ext.probe.calls).toEqual([
			"sample:setup",
			"sample:start",
			"sample:dispose",
		]);
		expect(seams(w.ctx)).toEqual(EMPTY);
		expect(w.host.maintenanceSteps()).toEqual([]);
		expect(w.host.active()).toBeNull();
		// Nothing of it runs any more.
		const before = await w.notes();
		await createTask(w.ctx, w.admin, {
			projectId: w.open.id,
			title: "Another",
		});
		expect(await w.notes()).toBe(before);
	});

	it("activating another one prepares it first, then stops the active one (C1)", async () => {
		const w = await world();
		const calls: string[] = [];
		const first = sampleExtension({ calls });
		const second = sampleExtension({ calls, version: "1.1.0" });
		await w.host.activate(first);
		expect(await w.host.activate(second)).toEqual({
			state: "active",
			id: "sample",
			version: "1.1.0",
		});
		expect(calls).toEqual([
			"sample:setup",
			"sample:start",
			"sample:setup",
			"sample:stop",
			"sample:start",
			"sample:dispose",
		]);
		expect(seams(w.ctx)).toMatchObject({ policies: 1, taskEvents: 1 });
		expect(w.host.active()?.ext).toBe(second);
	});

	it("two activations at once end with the second one active, the first one cleaned up", async () => {
		const w = await world();
		const calls: string[] = [];
		const a = sampleExtension({ calls, id: "one" });
		const b = sampleExtension({ calls, id: "two" });
		const [sa, sb] = await Promise.all([
			w.host.activate(a),
			w.host.activate(b),
		]);
		expect(sa.state).toBe("active");
		expect(sb).toMatchObject({ state: "active", id: "two" });
		expect(w.host.status()).toMatchObject({ state: "active", id: "two" });
		expect(calls).toEqual([
			"one:setup",
			"one:start",
			"two:setup",
			"one:stop",
			"two:start",
			"one:dispose",
		]);
		expect(seams(w.ctx).policies).toBe(1);
	});

	it("tells its onChange listeners when the active extension changes, until they unsubscribe", async () => {
		const w = await world();
		const seen: string[] = [];
		const off = w.host.onChange(() => seen.push(w.host.status().state));
		await w.host.activate(sampleExtension());
		await w.host.deactivate();
		await w.host.activate(sampleExtension({ apiVersion: 2 }));
		off();
		await w.host.activate(sampleExtension());
		expect(seen).toEqual(["active", "none"]);
	});
});

describe("ExtensionHost: the module's migrations", { timeout: 30_000 }, () => {
	it("are applied once, in their own control table, and calls beforeMigrating only when something is pending", async () => {
		const ids: string[] = [];
		const w = await world(async (ext) => void ids.push(ext.id));
		await w.host.activate(sampleExtension());
		expect(ids).toEqual(["sample"]);
		await w.host.deactivate();
		await w.host.activate(sampleExtension());
		expect(ids).toEqual(["sample"]);
		await w.host.activate(
			sampleExtension({
				extraMigration: {
					tag: "0001_more",
					sql: "ALTER TABLE ext_sample_notes ADD COLUMN extra text",
				},
			}),
		);
		expect(ids).toEqual(["sample", "sample"]);
		const tags = await w.ctx.db
			.select({ tag: EXT_MIGRATIONS.tag })
			.from(EXT_MIGRATIONS)
			.where(eq(EXT_MIGRATIONS.ext, "sample"))
			.orderBy(EXT_MIGRATIONS.tag);
		expect(tags.map((r) => r.tag)).toEqual(["0000_notes", "0001_more"]);
	});

	it("data of a newer version of the module: failed with that message, and disposed", async () => {
		const w = await world();
		await w.host.activate(
			sampleExtension({
				extraMigration: {
					tag: "0001_more",
					sql: "ALTER TABLE ext_sample_notes ADD COLUMN extra text",
				},
			}),
		);
		await w.host.deactivate();
		const older = sampleExtension({ version: "0.9.0" });
		const status = await w.host.activate(older);
		expect(status).toMatchObject({ state: "failed", version: "0.9.0" });
		expect(status.state === "failed" && status.text.es).toContain(
			"datos de una versión más nueva del módulo",
		);
		expect(older.probe.calls).toEqual(["sample:setup", "sample:dispose"]);
		expect(seams(w.ctx)).toEqual(EMPTY);
	});

	it("a migration that names a table of Community: failed, nothing applied", async () => {
		const w = await world();
		const ext = sampleExtension({
			extraMigration: {
				tag: "0001_bad",
				sql: "ALTER TABLE tasks ADD COLUMN x text",
			},
		});
		expect((await w.host.activate(ext)).state).toBe("failed");
		expect(ext.probe.calls).toEqual(["sample:setup", "sample:dispose"]);
		await expect(w.notes()).rejects.toThrow();
	});

	it("a beforeMigrating that fails (no copy): failed, nothing applied", async () => {
		const w = await world(async () => {
			throw new Error("No se pudo crear la copia de seguridad");
		});
		const status = await w.host.activate(sampleExtension());
		expect(status).toMatchObject({
			state: "failed",
			message: "No se pudo crear la copia de seguridad",
		});
		await expect(w.notes()).rejects.toThrow();
	});
});

describe("ExtensionHost.deactivate", { timeout: 30_000 }, () => {
	it("takes everything out and leaves the module's tables and rows", async () => {
		const w = await world();
		const ext = sampleExtension();
		await w.host.activate(ext);
		await createTask(w.ctx, w.admin, { projectId: w.open.id, title: "New" });
		const kept = await w.notes();
		expect(kept).toBeGreaterThan(0);

		await w.host.deactivate();
		expect(w.host.status()).toEqual({ state: "none" });
		expect(w.host.active()).toBeNull();
		expect(seams(w.ctx)).toEqual(EMPTY);
		expect(w.host.maintenanceSteps()).toEqual([]);
		expect(ext.probe.calls.slice(-2)).toEqual([
			"sample:stop",
			"sample:dispose",
		]);
		expect(ext.probe.started).toBe(false);
		expect(
			await can(w.ctx, w.user(w.bea.user.id), "ext.sample.read", w.ws),
		).toBe(false);

		await createTask(w.ctx, w.admin, {
			projectId: w.open.id,
			title: "Another",
		});
		expect(await w.notes()).toBe(kept);
		// Again: nothing to migrate, the rows are still there.
		await w.host.activate(sampleExtension());
		expect(await w.notes()).toBe(kept);
	});

	it("keeps going when stop or dispose throw, and says so", async () => {
		const w = await world();
		for (const where of ["stop", "dispose"] as const) {
			await w.host.activate(sampleExtension({ throwIn: where }));
			await w.host.deactivate();
			expect(w.host.status()).toEqual({ state: "none" });
			expect(seams(w.ctx)).toEqual(EMPTY);
			expect(w.lines.join("\n")).toContain(`${where} failed on purpose`);
		}
	});

	it.each(["stop", "dispose"] as const)(
		"a %s that never ends holds deactivation 5 s at most, with a warning",
		{
			timeout: 20_000,
		},
		async (where) => {
			const w = await world();
			await w.host.activate(
				sampleExtension({ parts: { [where]: () => new Promise(() => {}) } }),
			);
			const started = Date.now();
			await w.host.deactivate();
			const took = Date.now() - started;
			expect(took).toBeGreaterThanOrEqual(4_900);
			expect(took).toBeLessThan(8_000);
			expect(w.host.status()).toEqual({ state: "none" });
			expect(seams(w.ctx)).toEqual(EMPTY);
			expect(w.lines.join("\n")).toMatch(
				new RegExp(`warn \\[ext:sample\\] ${where} did not finish within 5 s`),
			);
			// The queue of activations is free again.
			expect((await w.host.activate(sampleExtension())).state).toBe("active");
		},
	);

	it("with nothing active does nothing", async () => {
		const w = await world();
		await w.host.deactivate();
		expect(w.host.status()).toEqual({ state: "none" });
	});

	it("leaves the policies and listeners others put there", async () => {
		const w = await world();
		const policy = async (_q: unknown, next: () => Promise<boolean>) => next();
		const listener = async () => {};
		w.ctx.policies = [policy];
		w.ctx.hooks.taskEvents = [listener];
		await w.host.activate(sampleExtension());
		expect(w.ctx.policies).toHaveLength(2);
		await w.host.deactivate();
		expect(w.ctx.policies).toEqual([policy]);
		expect(w.ctx.hooks.taskEvents).toEqual([listener]);
	});
});

describe("ExtensionHost.maintenanceSteps", { timeout: 30_000 }, () => {
	it("wraps each step: an error is logged and answered as error: <message>", async () => {
		const w = await world();
		await w.host.activate(
			sampleExtension({
				parts: {
					maintenance: [
						{
							name: "rota",
							run: async () => {
								throw new Error("no table");
							},
						},
					],
				},
			}),
		);
		const [step] = w.host.maintenanceSteps();
		expect(step?.name).toBe("[ext:sample] rota");
		expect(await step?.run()).toBe("error: no table");
		expect(w.lines.join("\n")).toContain("no table");
	});
});

describe("makeTestApp({ extension })", { timeout: 30_000 }, () => {
	it("activates the extension before returning and exposes the host", async () => {
		const t = await makeTestApp({}, { extension: sampleExtension() });
		expect(t.extensions.status()).toMatchObject({
			state: "active",
			id: "sample",
		});
		expect(t.ctx.policies).toHaveLength(1);
		await t.extensions.deactivate();
		expect(t.ctx.policies).toHaveLength(0);
	});

	it("without one, the host is there and idle", async () => {
		const t = await makeTestApp();
		expect(t.extensions.status()).toEqual({ state: "none" });
	});
});

describe("ExtensionHost: swaps wait for the write queue (C24)", {
	timeout: 30_000,
}, () => {
	it("plugging waits for the transaction in flight", async () => {
		const w = await world();
		// The first holds the check of the migrations; the second is queued after
		// that check and before the swap, so only the swap waits behind it.
		const first = hold(w.ctx);
		await first.entered;
		const ext = tableless();
		const activating = w.host.activate(ext);
		await settle();
		expect(ext.probe.calls).toEqual(["sample:setup"]);
		const second = hold(w.ctx);
		await first.release();
		await second.entered;
		await settle();
		expect(seams(w.ctx)).toEqual(EMPTY);
		expect(w.host.active()).toBeNull();
		expect(w.host.status().state).toBe("none");
		// Whoever writes right after the swap sees all of it, active() included.
		const next = runTx(w.ctx, async () => ({
			seams: seams(w.ctx),
			active: w.host.active() !== null,
		}));
		await second.release();
		expect(await next).toEqual({ seams: PLUGGED, active: true });
		expect((await activating).state).toBe("active");
		expect(seams(w.ctx)).toEqual(PLUGGED);
	});

	it("unplugging waits for the transaction in flight", async () => {
		const w = await world();
		await w.host.activate(tableless());
		const held = hold(w.ctx);
		await held.entered;
		const deactivating = w.host.deactivate();
		await settle();
		expect(seams(w.ctx)).toEqual(PLUGGED);
		expect(w.host.active()).not.toBeNull();
		expect(w.host.status().state).toBe("active");
		await held.release();
		await deactivating;
		expect(seams(w.ctx)).toEqual(EMPTY);
	});

	it("so does unplugging after a start that throws", async () => {
		const w = await world();
		let held: ReturnType<typeof hold> | undefined;
		const activating = w.host.activate(
			tableless({
				parts: {
					start: async () => {
						held = hold(w.ctx);
						await held.entered;
						throw new Error("start failed");
					},
				},
			}),
		);
		await expect.poll(() => held !== undefined).toBe(true);
		await held?.entered;
		await settle();
		expect(seams(w.ctx)).toEqual(PLUGGED);
		await held?.release();
		expect((await activating).state).toBe("failed");
		expect(seams(w.ctx)).toEqual(EMPTY);
	});

	it("replaces the lists: one read before a swap never changes", async () => {
		const w = await world();
		const other: Policy = (_q, next) => next();
		const listener = async () => {};
		w.ctx.policies = [other];
		w.ctx.hooks.taskEvents = [listener];
		w.ctx.hooks.adminEvents = [listener];
		w.ctx.hooks.afterCommit = [listener];
		const lists = () => ({
			policies: w.ctx.policies,
			taskEvents: w.ctx.hooks.taskEvents,
			adminEvents: w.ctx.hooks.adminEvents,
			afterCommit: w.ctx.hooks.afterCommit,
			read: w.ctx.hooks.tokenActions.read,
		});
		const sizes = (l: ReturnType<typeof lists>) => ({
			policies: l.policies.length,
			taskEvents: l.taskEvents.length,
			adminEvents: l.adminEvents.length,
			afterCommit: l.afterCommit.length,
			read: l.read.size,
		});
		const readBefore = lists();
		const before = sizes(readBefore);
		await w.host.activate(tableless());
		expect(sizes(readBefore)).toEqual(before);
		const readWhile = lists();
		const during = sizes(readWhile);
		await w.host.deactivate();
		expect(sizes(readWhile)).toEqual(during);
		expect(sizes(readBefore)).toEqual(before);
	});
});

describe("ExtensionHost: a transaction of the swap that fails", {
	timeout: 30_000,
}, () => {
	/**
	 * Makes transactions fail after their callback has swapped the policies, as
	 * a COMMIT that fails does. With `thenDown`, every later one fails before
	 * its callback too (the connection is gone).
	 */
	function failSwaps(ctx: Ctx, thenDown = false) {
		const db = ctx.db;
		const original = db.transaction;
		let failed = false;
		db.transaction = (async (...args: Parameters<typeof original>) => {
			if (failed && thenDown) throw new Error("no connection");
			const policies = ctx.policies;
			const result = await original.apply(db, args);
			if (!failed && ctx.policies !== policies) {
				failed = true;
				throw new Error("COMMIT failed");
			}
			return result;
		}) as typeof original;
		return () => {
			db.transaction = original;
		};
	}

	it.each([
		["only that commit", false],
		["and every transaction after it", true],
	])(
		"plugging (%s): unplugged before dispose, failed",
		async (_why, thenDown) => {
			const w = await world();
			const atDispose: unknown[] = [];
			const changes: string[] = [];
			w.host.onChange(() => changes.push(w.host.status().state));
			const restore = failSwaps(w.ctx, thenDown);
			try {
				const status = await w.host.activate(
					sampleExtension({
						parts: {
							dispose: async () => {
								atDispose.push(seams(w.ctx));
							},
						},
					}),
				);
				expect(status).toMatchObject({
					state: "failed",
					message: "COMMIT failed",
				});
			} finally {
				restore();
			}
			expect(atDispose).toEqual([EMPTY]);
			expect(seams(w.ctx)).toEqual(EMPTY);
			expect(w.host.active()).toBeNull();
			expect(w.host.maintenanceSteps()).toEqual([]);
			// It was never active for whoever caches it.
			expect(changes).toEqual([]);
			await createTask(w.ctx, w.admin, {
				projectId: w.open.id,
				title: "Carries on",
			});
			expect(await w.notes()).toBe(0);
		},
	);

	it("a writer already queued behind a swap that failed never sees it", async () => {
		const w = await world();
		const db = w.ctx.db;
		const original = db.transaction;
		let next: Promise<ReturnType<typeof seams>> | undefined;
		db.transaction = (async (...args: Parameters<typeof original>) => {
			const policies = w.ctx.policies;
			const result = await original.apply(db, args);
			if (!next && w.ctx.policies !== policies) {
				// Queued behind the swap, before its commit fails.
				next = runTx(w.ctx, async () => seams(w.ctx));
				throw new Error("COMMIT failed");
			}
			return result;
		}) as typeof original;
		try {
			await w.host.activate(sampleExtension());
		} finally {
			db.transaction = original;
		}
		expect(await next).toEqual(EMPTY);
	});

	it("unplugging: deactivation still takes everything out", async () => {
		const w = await world();
		await w.host.activate(sampleExtension());
		const restore = failSwaps(w.ctx);
		try {
			await w.host.deactivate();
		} finally {
			restore();
		}
		expect(seams(w.ctx)).toEqual(EMPTY);
		expect(w.host.status()).toEqual({ state: "none" });
		expect(w.host.active()).toBeNull();
	});
});

describe("ExtensionHost: maintenance and deactivation", {
	timeout: 30_000,
}, () => {
	it("a sweep that took the steps skips them once the extension is gone", async () => {
		const w = await world();
		let ran = 0;
		await w.host.activate(
			sampleExtension({
				parts: {
					maintenance: [{ name: "barrer", run: async () => `${++ran}` }],
				},
			}),
		);
		const gate = deferred();
		const reached = deferred();
		const log: string[] = [];
		const jobs = startJobs({
			ctx: w.ctx,
			steps: () => [
				{
					name: "own",
					run: async () => {
						reached.resolve();
						await gate.promise;
						return "own";
					},
				},
				...w.host.maintenanceSteps(),
			],
			log: (line) => log.push(line),
		});
		const sweep = jobs.runNow();
		await reached.promise;
		await w.host.deactivate();
		gate.resolve();
		await sweep;
		await jobs.stop();
		expect(ran).toBe(0);
		expect(log.join()).toContain("[ext:sample] barrer: skipped");
	});

	it("an old version's step does not run over the new one", async () => {
		const w = await world();
		let ran = 0;
		await w.host.activate(
			sampleExtension({
				parts: {
					maintenance: [{ name: "old", run: async () => `${++ran}` }],
				},
			}),
		);
		const [old] = w.host.maintenanceSteps();
		await w.host.activate(sampleExtension({ version: "2.0.0" }));
		expect(await old?.run()).toContain("skipped");
		expect(ran).toBe(0);
	});

	it("deactivation waits for a step in flight, and its after-commit work, before dispose", async () => {
		const w = await world();
		const order: string[] = [];
		const entered = deferred();
		const gate = deferred();
		await w.host.activate(
			sampleExtension({
				parts: {
					maintenance: [
						{
							name: "lenta",
							run: async () => {
								entered.resolve();
								await gate.promise;
								await runTx(w.ctx, async (tx) => {
									queueAfterCommit(tx, async () => {
										await settle();
										order.push("after-commit");
									});
								});
								order.push("step");
								return "done";
							},
						},
					],
					dispose: async () => {
						order.push("dispose");
					},
				},
			}),
		);
		const running = w.host.maintenanceSteps()[0]?.run();
		await entered.promise;
		const deactivating = w.host.deactivate();
		await settle();
		expect(order).toEqual([]);
		gate.resolve();
		expect(await running).toBe("done");
		await deactivating;
		expect(order).toEqual(["step", "after-commit", "dispose"]);
	});

	it("a failed start also waits for a step in flight before dispose", async () => {
		const w = await world();
		const order: string[] = [];
		await w.host.activate(
			sampleExtension({
				parts: {
					maintenance: [
						{
							name: "lenta",
							run: async () => {
								await settle();
								order.push("step");
								return "done";
							},
						},
					],
					start: async () => {
						void w.host.maintenanceSteps()[0]?.run();
						throw new Error("start failed");
					},
					dispose: async () => {
						order.push("dispose");
					},
				},
			}),
		);
		expect(order).toEqual(["step", "dispose"]);
	});
});

describe("ExtensionHost: a maintenance step that never ends", {
	timeout: 30_000,
}, () => {
	/** An active extension whose step was entered and never resolves. */
	async function hung() {
		const w = await world();
		const entered = deferred();
		const ext = tableless({
			parts: {
				maintenance: [
					{
						name: "hanging",
						run: () => {
							entered.resolve();
							return new Promise<never>(() => {});
						},
					},
				],
			},
		});
		expect((await w.host.activate(ext)).state).toBe("active");
		return { ...w, ext, entered: entered.promise };
	}
	/** `work`, or a failure once it is clear that it hangs. */
	const within = <T>(work: Promise<T>, ms = 9_000) =>
		Promise.race([
			work,
			new Promise<never>((_resolve, reject) => {
				setTimeout(
					() => reject(new Error(`still waiting after ${ms} ms`)),
					ms,
				).unref();
			}),
		]);

	it("holds deactivation for 5 s at most, with a warning, and then disposes", async () => {
		const w = await hung();
		const step = w.host.maintenanceSteps()[0]?.run();
		await w.entered;
		const started = Date.now();
		await within(w.host.deactivate());
		const took = Date.now() - started;
		expect(took).toBeGreaterThanOrEqual(4_900);
		expect(took).toBeLessThan(9_000);
		expect(w.ext.probe.calls).toContain("sample:dispose");
		expect(w.lines.join("\n")).toMatch(
			/warn \[ext:sample\].*“hanging”.*did not finish within 5 s/,
		);
		expect(await within(Promise.resolve(step), 1_000)).toContain("unfinished");
		// The queue of activations is free again.
		expect((await within(w.host.activate(tableless()))).state).toBe("active");
	});

	it("with a call that never leaves too, it is still 5 s in all", async () => {
		const w = await hung();
		void w.host.maintenanceSteps()[0]?.run();
		await w.entered;
		expect(w.host.enter()).not.toBeNull();
		const started = Date.now();
		await within(w.host.deactivate());
		expect(Date.now() - started).toBeLessThan(8_000);
	});

	it("does not keep shutdown from stopping the sweep and closing the database", async () => {
		const w = await hung();
		const jobs = startJobs({
			ctx: w.ctx,
			steps: () => w.host.maintenanceSteps(),
			log: () => {},
		});
		const sweep = jobs.runNow();
		await w.entered;
		let closed = false;
		await within(
			shutdownInOrder({
				ctx: w.ctx,
				intake: w.t.intake,
				extensions: w.host,
				stopWork: () => jobs.stop(),
				closeServer: async () => {},
				closeDatabase: async () => {
					closed = true;
				},
			}),
		);
		expect(closed).toBe(true);
		await sweep;
	});
});

describe("ExtensionHost: data of a newer version, without migrations", {
	timeout: 30_000,
}, () => {
	it("a version that brings none cannot take the place of one that migrated", async () => {
		const w = await world();
		await w.host.activate(sampleExtension({ version: "2.0.0" }));
		await w.host.deactivate();
		const older = sampleExtension({
			version: "1.0.0",
			parts: { migrations: undefined },
		});
		const status = await w.host.activate(older);
		expect(status.state).toBe("failed");
		expect(status.state === "failed" && status.text.es).toContain(
			"datos de una versión más nueva del módulo",
		);
		expect(older.probe.calls).toEqual(["sample:setup", "sample:dispose"]);
		expect(seams(w.ctx)).toEqual(EMPTY);
	});

	it("one that never had any activates, without a copy", async () => {
		let copies = 0;
		const w = await world(async () => {
			copies++;
		});
		expect((await w.host.activate(tableless())).state).toBe("active");
		expect(copies).toBe(0);
	});
});

describe("ExtensionHost: the delegated policy", { timeout: 30_000 }, () => {
	it("a list read while it was active answers next() once it is not", async () => {
		const w = await world();
		let asked = 0;
		const raw: Policy = async () => {
			asked++;
			return true;
		};
		await w.host.activate(sampleExtension({ parts: { policy: raw } }));
		const [plugged] = w.ctx.policies;
		const q = {
			ctx: w.ctx,
			actor: w.admin,
			action: "ext.sample.read" as const,
			resource: w.ws,
		};
		expect(await plugged?.(q, async () => false)).toBe(true);
		await w.host.deactivate();
		expect(await plugged?.(q, async () => false)).toBe(false);
		expect(await plugged?.(q, async () => true)).toBe(true);
		expect(asked).toBe(1);
	});

	it("a can() in flight no longer asks a module that was deactivated", async () => {
		const w = await world();
		const reached = deferred();
		const gate = deferred();
		w.ctx.policies = [
			async (_q, next) => {
				reached.resolve();
				await gate.promise;
				return next();
			},
		];
		await w.host.activate(
			sampleExtension({ parts: { policy: async () => true } }),
		);
		const answer = can(w.ctx, w.admin, "ext.sample.read", w.ws);
		await reached.promise;
		await w.host.deactivate();
		gate.resolve();
		expect(await answer).toBe(false);
	});
});

describe("ExtensionHost: what the module throws reads safely", {
	timeout: 30_000,
}, () => {
	const revoked = () => {
		const p = Proxy.revocable({}, {});
		p.revoke();
		return p.proxy;
	};
	const poisoned = () => {
		const e = new Error("x");
		Object.defineProperty(e, "message", {
			get() {
				throw Object.create(null);
			},
		});
		return e;
	};

	it.each([
		["a null-prototype object", () => Object.create(null)],
		["a revoked proxy", revoked],
		["an Error whose message throws", poisoned],
	])(
		"a policy that throws %s fails can() with a plain Error",
		async (_, value) => {
			const w = await world();
			await w.host.activate(
				sampleExtension({
					parts: {
						policy: async () => {
							throw value();
						},
					},
				}),
			);
			const out = await can(w.ctx, w.admin, "ext.sample.read", w.ws).then(
				() => null,
				(e: unknown) => e,
			);
			expect(out).toBeInstanceOf(Error);
			expect((out as Error).message).toBe(UNREADABLE);
		},
	);

	it("a policy's PulsoError keeps its code, message and details", async () => {
		const w = await world();
		await w.host.activate(
			sampleExtension({
				parts: {
					policy: async () => {
						throw new PulsoError("validation", "License expired", {
							field: "license",
						});
					},
				},
			}),
		);
		const out = await can(w.ctx, w.admin, "ext.sample.read", w.ws).then(
			() => null,
			(e: unknown) => e,
		);
		expect(out).toBeInstanceOf(PulsoError);
		expect(out).toMatchObject({
			code: "validation",
			message: "License expired",
			details: { field: "license" },
		});
	});

	it("what the rest of the chain throws through next() comes out untouched", async () => {
		const w = await world();
		await w.host.activate(
			sampleExtension({
				parts: { policy: (async (_q, next) => next()) satisfies Policy },
			}),
		);
		const boom = new Error("db down");
		w.ctx.policies = [
			...w.ctx.policies,
			async () => {
				throw boom;
			},
		];
		await expect(can(w.ctx, w.admin, "ext.sample.read", w.ws)).rejects.toBe(
			boom,
		);
	});

	it("a listener in the transaction that refuses with validation answers 422 with its message", async () => {
		const w = await world();
		const made = await createTask(w.ctx, w.admin, {
			projectId: w.open.id,
			title: "One",
		});
		await w.t.extensions.activate(
			sampleExtension({
				parts: {
					hooks: {
						taskEvents: [
							async () => {
								throw new PulsoError(
									"validation",
									"The module does not allow it",
									{
										field: "title",
									},
								);
							},
						],
					},
				},
			}),
		);
		const res = await w.ana.patch<{
			error: { code: string; message: string; details?: unknown };
		}>(`/tasks/${made.id}`, { title: "Two" });
		expect(res.status).toBe(422);
		expect(res.body.error).toEqual({
			code: "validation",
			message: "The module does not allow it",
			details: { field: "title" },
		});
		await w.t.extensions.deactivate();
	});

	it.each([
		["a null-prototype object", () => Object.create(null)],
		["an Error whose message throws", poisoned],
	])(
		"an in-transaction listener that throws %s fails the write with a plain Error",
		async (_, value) => {
			const w = await world();
			const made = await createTask(w.ctx, w.admin, {
				projectId: w.open.id,
				title: "One",
			});
			await w.host.activate(
				sampleExtension({
					parts: {
						hooks: {
							taskEvents: [
								async () => {
									throw value();
								},
							],
						},
					},
				}),
			);
			const out = await updateTask(w.ctx, w.admin, made.id, {
				title: "Two",
			}).then(
				() => null,
				(e: unknown) => e,
			);
			expect(out).toBeInstanceOf(Error);
			expect((out as Error).message).toBe(UNREADABLE);
		},
	);

	it("an afterCommit listener whose error throws when read: logged, the next work runs and idle resolves", async () => {
		const w = await world();
		const made = await createTask(w.ctx, w.admin, {
			projectId: w.open.id,
			title: "One",
		});
		let after = 0;
		await w.host.activate(
			sampleExtension({
				parts: {
					hooks: {
						afterCommit: [
							async () => {
								after++;
								throw poisoned();
							},
						],
					},
				},
			}),
		);
		await updateTask(w.ctx, w.admin, made.id, { title: "Two" });
		await afterCommitIdle(w.ctx);
		await updateTask(w.ctx, w.admin, made.id, { title: "Three" });
		await afterCommitIdle(w.ctx);
		expect(after).toBe(2);
		expect(w.ctx.warnings.some((l) => l.includes(UNREADABLE))).toBe(true);
	});

	it("unplugging takes out the very listeners it plugged in", async () => {
		const w = await world();
		await w.host.activate(sampleExtension());
		expect(seams(w.ctx)).not.toEqual(EMPTY);
		await w.host.deactivate();
		expect(seams(w.ctx)).toEqual(EMPTY);
	});
});

describe("ExtensionHost.onChange follows each swap", {
	timeout: 30_000,
}, () => {
	/** What a cache sees, when told, among the module's own calls. */
	function watch(host: ExtensionHost, calls: string[]) {
		host.onChange(() => {
			const status = host.status();
			const id = "id" in status ? status.version : "-";
			calls.push(
				`change:${status.state}:${id}:${host.active()?.ext.version ?? "-"}`,
			);
		});
	}

	it("after plugging, before start; after unplugging, before dispose", async () => {
		const w = await world();
		const calls: string[] = [];
		watch(w.host, calls);
		await w.host.activate(sampleExtension({ calls }));
		await w.host.deactivate();
		expect(calls).toEqual([
			"sample:setup",
			"change:active:1.0.0:1.0.0",
			"sample:start",
			"sample:stop",
			"change:none:-:-",
			"sample:dispose",
		]);
	});

	it("a replacement is one swap: from the old one straight to the new one (C2)", async () => {
		const w = await world();
		const calls: string[] = [];
		await w.host.activate(sampleExtension({ calls }));
		calls.length = 0;
		watch(w.host, calls);
		await w.host.activate(sampleExtension({ calls, version: "2.0.0" }));
		expect(calls).toEqual([
			"sample:setup",
			"sample:stop",
			"change:active:2.0.0:2.0.0",
			"sample:start",
			"sample:dispose",
		]);
	});

	it("a start that throws tells that it is out again, failed", async () => {
		const w = await world();
		const calls: string[] = [];
		watch(w.host, calls);
		await w.host.activate(sampleExtension({ calls, throwIn: "start" }));
		expect(calls).toEqual([
			"sample:setup",
			"change:active:1.0.0:1.0.0",
			"sample:start",
			"change:failed:1.0.0:-",
			"sample:dispose",
		]);
	});

	it("runs outside the swap's transaction: a listener may write", async () => {
		const w = await world();
		const writes: Promise<string>[] = [];
		w.host.onChange(() => {
			writes.push(runTx(w.ctx, async () => w.host.status().state));
		});
		await w.host.activate(sampleExtension());
		expect(await Promise.all(writes)).toEqual(["active"]);
	});
});

describe("ExtensionHost: tokenActions in both lists", {
	timeout: 30_000,
}, () => {
	it("count only as write, with a warning", async () => {
		const w = await world();
		await w.host.activate(
			sampleExtension({
				parts: {
					tokenActions: {
						read: ["ext.sample.read", "ext.sample.notes"],
						write: ["ext.sample.notes"],
					},
				},
			}),
		);
		expect(seams(w.ctx).read).toEqual(["ext.sample.read"]);
		expect(seams(w.ctx).write).toEqual(["ext.sample.notes"]);
		expect(
			w.lines.filter(
				(line) => line.startsWith("warn") && line.includes("ext.sample.notes"),
			),
		).toHaveLength(1);
	});
});

describe("ExtensionHost.enter (calls in flight)", { timeout: 30_000 }, () => {
	it("lets nobody in without an extension", async () => {
		const w = await world();
		expect(w.host.enter()).toBeNull();
		await w.host.activate(tableless());
		await w.host.deactivate();
		expect(w.host.enter()).toBeNull();
	});

	it("hands out what is plugged in, and deactivation waits for every call to leave", async () => {
		const w = await world();
		const ext = tableless();
		await w.host.activate(ext);
		const first = w.host.enter();
		const second = w.host.enter();
		expect(first?.ext).toBe(ext);
		expect(first?.parts).toBe(w.host.active()?.parts);
		const off = w.host.deactivate();
		await settle();
		expect(w.host.active()).toBeNull();
		expect(ext.probe.calls).not.toContain("sample:dispose");
		expect(w.host.enter()).toBeNull();
		first?.leave();
		// Leaving twice is leaving once.
		first?.leave();
		await settle();
		expect(ext.probe.calls).not.toContain("sample:dispose");
		second?.leave();
		await off;
		expect(ext.probe.calls).toContain("sample:dispose");
	});

	it("lets nobody in once the unplugging ran, before its commit", async () => {
		const w = await world();
		await w.host.activate(tableless({ parts: { publicPosts: ["/acs"] } }));
		expect(w.host.bearerRules()).toEqual([["GET", "/ext/sample/hello"]]);
		expect(w.host.publicPosts()).toEqual(["/ext/sample/acs"]);
		const { db } = w.ctx;
		const transaction = db.transaction.bind(db);
		const unplugged = deferred();
		const gate = deferred();
		const spy = ((run: (tx: unknown) => Promise<unknown>) =>
			transaction(async (tx) => {
				const result = await run(tx);
				unplugged.resolve();
				await gate.promise;
				return result;
			})) as unknown as typeof db.transaction;
		db.transaction = spy;
		const off = w.host.deactivate();
		await unplugged.promise;
		expect(w.host.active()).not.toBeNull();
		expect(w.host.enter()).toBeNull();
		expect(w.host.bearerRules()).toEqual([]);
		expect(w.host.publicPosts()).toEqual([]);
		gate.resolve();
		await off;
		db.transaction = transaction as typeof db.transaction;
	});

	it("is open during start, and a failed start waits for who entered", async () => {
		const w = await world();
		let call: ReturnType<ExtensionHost["enter"]> = null;
		let disposed = false;
		const ext = tableless({
			parts: {
				start: async () => {
					call = w.host.enter();
					throw new Error("start broken");
				},
				dispose: async () => {
					disposed = true;
				},
			},
		});
		const done = w.host.activate(ext);
		await settle();
		expect(call).not.toBeNull();
		expect(disposed).toBe(false);
		(call as unknown as { leave(): void }).leave();
		expect((await done).state).toBe("failed");
		expect(disposed).toBe(true);
	});

	it("a call's after-commit work runs before dispose", async () => {
		const w = await world();
		const order: string[] = [];
		await w.host.activate(
			tableless({ parts: { dispose: async () => void order.push("dispose") } }),
		);
		const call = w.host.enter();
		const off = w.host.deactivate();
		await settle();
		await runTx(w.ctx, async (tx) => {
			queueAfterCommit(tx, async () => {
				await settle();
				order.push("after");
			});
		});
		call?.leave();
		await off;
		expect(order).toEqual(["after", "dispose"]);
	});
});

describe("the HTTP pieces an extension brings", { timeout: 30_000 }, () => {
	const asset = async () => null;
	const label = { es: "Entrar", en: "Sign in" };
	const method = (path: unknown) => [{ id: "sso", label, path }];
	const cases: [string, Partial<Record<keyof ExtensionParts, unknown>>][] = [
		["routes that are no app", { routes: {} }],
		["bearerRules that are no list", { bearerRules: "GET /hello" }],
		["web without asset", { web: { entry: "main.js" } }],
		["web null", { web: null }],
		["an entry that climbs", { web: { entry: "../main.js", asset } }],
		["an absolute entry", { web: { entry: "/main.js", asset } }],
		[
			"an entry elsewhere",
			{ web: { entry: "https://evil.example/x.js", asset } },
		],
		["methods that are no list", { loginMethods: {} }],
		["a method without id", { loginMethods: [{ label, path: "/x" }] }],
		["a method without a label", { loginMethods: [{ id: "a", path: "/x" }] }],
		[
			"two methods with one id",
			{ loginMethods: [...method("/a"), ...method("/b")] },
		],
		["a script as path", { loginMethods: method("javascript:alert(1)") }],
		["a path elsewhere", { loginMethods: method("https://evil.example/x") }],
		["a path with a host", { loginMethods: method("//evil.example/x") }],
		["a path that climbs", { loginMethods: method("/../../me") }],
		["a path with a query", { loginMethods: method("/start?next=/x") }],
		["an empty path", { loginMethods: method("/") }],
	];
	it.each(cases)("%s: failed, nothing plugged in", async (_name, parts) => {
		const w = await world();
		const status = await w.host.activate(tableless({ parts }));
		expect(status.state).toBe("failed");
		expect(w.host.enter()).toBeNull();
		expect(seams(w.ctx)).toEqual(EMPTY);
	});
});
