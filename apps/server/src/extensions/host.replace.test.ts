import {
	type Actor,
	type Ctx,
	can,
	type Policy,
	runTx,
} from "@cactusdeck/pulso-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootWork } from "../testing/work";
import {
	ACTIVATION_WAIT_MS,
	createExtensionHost,
	type ExtensionHostDeps,
	HostClosingError,
} from "./host";
import { publishedExtension, webBase } from "./published";
import { sampleExtension } from "./testing/sampleExtension";
import type { ExtensionParts } from "./types";

// C1, C2, C6, C7, C8 and C9 of E3 plan 03: a replacement prepares the new
// module with the old one still plugged in and swaps in one transaction; a
// failure on the way leaves (or brings back) the old one; `setup` and `start`
// have 15 s; the host closes; the chunk's address follows the bytes.

async function world(
	deps: Partial<
		Pick<ExtensionHostDeps, "beforeMigrating" | "afterMigrating">
	> = {},
) {
	const w = await bootWork();
	const lines: string[] = [];
	const host = createExtensionHost({
		ctx: w.t.ctx,
		config: w.t.config,
		...deps,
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
	return { ...w, host, lines, user, ctx: w.t.ctx };
}

const policies = (ctx: Ctx) => ctx.policies.length;

/**
 * What reads the plugged-in pointer (routes and chunk through `enter`, MCP
 * tools, the MCP name): which extension it reaches, by tool names.
 */
function reached(host: ReturnType<typeof createExtensionHost>) {
	const call = host.enter();
	try {
		return {
			ext: call?.ext ?? null,
			tools: host.tools().map((t) => t.name),
			mcpName: host.mcpName(),
		};
	} finally {
		call?.leave();
	}
}

/** A new version whose MCP name tells it apart from the old one's ("sample"). */
const otherName = { brand: { mcpName: "new" } };

/** A sample whose policy says no to `project.write` for `userId`. */
const denying = (
	userId: string,
	options: Parameters<typeof sampleExtension>[0] = {},
) => {
	const policy: Policy = async (q, next) =>
		q.action === "project.write" &&
		q.actor?.kind === "user" &&
		q.actor.userId === userId
			? false
			: next();
	return sampleExtension({
		...options,
		parts: { migrations: undefined, ...options.parts, policy },
	});
};

afterEach(() => {
	vi.useRealTimers();
});

describe("a replacement prepares the new one before unplugging the old one (C1)", {
	timeout: 30_000,
}, () => {
	it("in order: new setup, old stop, one swap, new start, old dispose", async () => {
		const w = await world();
		const calls: string[] = [];
		await w.host.activate(sampleExtension({ calls, id: "one" }));
		const changes: string[] = [];
		w.host.onChange(() => {
			const s = w.host.status();
			changes.push(`${s.state}:${"id" in s ? s.id : "-"}`);
			calls.push("change");
		});
		const second = sampleExtension({ calls, id: "two" });
		expect(await w.host.activate(second)).toEqual({
			state: "active",
			id: "two",
			version: "1.0.0",
		});
		expect(calls).toEqual([
			"one:setup",
			"one:start",
			"two:setup",
			"one:stop",
			"change",
			"two:start",
			"one:dispose",
		]);
		// One swap: never "none" in between.
		expect(changes).toEqual(["active:two"]);
		expect(policies(w.ctx)).toBe(1);
		expect(w.host.active()?.ext).toBe(second);
	});

	it("a setup of the new one that throws: the old one stays, never stopped nor disposed", async () => {
		const w = await world();
		const calls: string[] = [];
		const old = sampleExtension({ calls });
		await w.host.activate(old);
		calls.length = 0;
		const attempt = await w.host.activate(
			sampleExtension({ calls, version: "2.0.0", throwIn: "setup" }),
		);
		expect(attempt).toEqual({
			state: "failed",
			id: "sample",
			version: "2.0.0",
			message: "setup failed on purpose",
			text: expect.any(Object),
		});
		expect(calls).toEqual(["sample:setup"]);
		expect(w.host.status()).toEqual({
			state: "active",
			id: "sample",
			version: "1.0.0",
		});
		expect(w.host.active()?.ext).toBe(old);
		expect(old.probe.started).toBe(true);
		expect(policies(w.ctx)).toBe(1);
	});

	it.each<[string, Partial<Record<keyof ExtensionParts, unknown>>]>([
		["parts that are not valid", { policy: {} }],
		[
			"a migration Community refuses",
			{
				migrations: {
					sqlite: [
						{ tag: "0000_bad", sql: "ALTER TABLE tasks ADD COLUMN x text" },
					],
					postgres: [
						{ tag: "0000_bad", sql: "ALTER TABLE tasks ADD COLUMN x text" },
					],
				},
			},
		],
	])(
		"%s: the new one is disposed, the old one never stopped",
		async (_why, parts) => {
			const w = await world();
			const calls: string[] = [];
			const old = sampleExtension({ calls, id: "one" });
			await w.host.activate(old);
			calls.length = 0;
			const attempt = await w.host.activate(
				sampleExtension({ calls, id: "two", parts }),
			);
			expect(attempt.state).toBe("failed");
			expect(calls).toEqual(["two:setup", "two:dispose"]);
			expect(w.host.status()).toMatchObject({ state: "active", id: "one" });
			expect(policies(w.ctx)).toBe(1);
		},
	);

	it("an apiVersion other than the host's: incompatible attempt, the old one stays", async () => {
		const w = await world();
		await w.host.activate(sampleExtension());
		const attempt = await w.host.activate(sampleExtension({ apiVersion: 2 }));
		expect(attempt.state).toBe("incompatible");
		expect(w.host.status().state).toBe("active");
	});

	it("a start of the new one that throws: the old one comes back (start twice, no dispose), the new one disposed", async () => {
		const w = await world();
		const calls: string[] = [];
		const old = sampleExtension({ calls, id: "one" });
		await w.host.activate(old);
		const changes: string[] = [];
		w.host.onChange(() => {
			const s = w.host.status();
			changes.push(`${s.state}:${"id" in s ? s.id : "-"}`);
		});
		const attempt = await w.host.activate(
			sampleExtension({
				calls,
				id: "two",
				throwIn: "start",
				parts: otherName,
			}),
		);
		expect(attempt).toMatchObject({
			state: "failed",
			id: "two",
			message: "start failed on purpose",
		});
		// Plugged back: routes, tools and the MCP name reach the old one.
		expect(reached(w.host)).toEqual({
			ext: old,
			tools: ["one_echo", "one_note"],
			mcpName: "sample",
		});
		expect(calls).toEqual([
			"one:setup",
			"one:start",
			"two:setup",
			"one:stop",
			"two:start",
			"one:start",
			"two:dispose",
		]);
		expect(changes).toEqual(["active:two", "active:one"]);
		expect(w.host.status()).toMatchObject({ state: "active", id: "one" });
		expect(w.host.active()?.ext).toBe(old);
		expect(policies(w.ctx)).toBe(1);
		expect(w.ctx.hooks.tokenActions.read.has("ext.one.read")).toBe(true);
	});

	it("when the old one's start fails on its way back: none is active, failed", async () => {
		const w = await world();
		const calls: string[] = [];
		let starts = 0;
		await w.host.activate(
			sampleExtension({
				calls,
				id: "one",
				parts: {
					start: async () => {
						starts++;
						if (starts > 1) throw new Error("no longer starts");
					},
				},
			}),
		);
		const attempt = await w.host.activate(
			sampleExtension({ calls, id: "two", throwIn: "start" }),
		);
		expect(attempt).toMatchObject({ state: "failed", id: "two" });
		expect(w.host.status()).toMatchObject({
			state: "failed",
			id: "one",
			message: "no longer starts",
		});
		expect(w.host.active()).toBeNull();
		// Nothing plugged in: no route, no tool, Pulso's own MCP name.
		expect(reached(w.host)).toEqual({
			ext: null,
			tools: [],
			mcpName: "ocicat",
		});
		expect(policies(w.ctx)).toBe(0);
		expect(calls).toContain("one:dispose");
		expect(calls).toContain("two:dispose");
	});

	it("a migration of the new one that fails half-way: the old one stays; after a restart it is refused (conflict)", async () => {
		const w = await world();
		const old = sampleExtension({ version: "1.0.0" });
		await w.host.activate(old);
		const broken = sampleExtension({
			version: "2.0.0",
			parts: {
				migrations: {
					sqlite: [
						{
							tag: "0000_notes",
							sql: "CREATE TABLE ext_sample_notes (id text PRIMARY KEY NOT NULL, task_id text, kind text NOT NULL, created_at integer NOT NULL)",
						},
						{ tag: "0001_more", sql: "CREATE TABLE ext_sample_more (id text)" },
						{
							tag: "0002_again",
							sql: "CREATE TABLE ext_sample_more (id text)",
						},
					],
					postgres: [
						{
							tag: "0000_notes",
							sql: "CREATE TABLE ext_sample_notes (id text PRIMARY KEY NOT NULL, task_id text, kind text NOT NULL, created_at bigint NOT NULL)",
						},
						{ tag: "0001_more", sql: "CREATE TABLE ext_sample_more (id text)" },
						{
							tag: "0002_again",
							sql: "CREATE TABLE ext_sample_more (id text)",
						},
					],
				},
			},
		});
		const attempt = await w.host.activate(broken);
		expect(attempt).toMatchObject({ state: "failed", version: "2.0.0" });
		expect(broken.probe.calls).toEqual(["sample:setup", "sample:dispose"]);
		expect(w.host.status()).toMatchObject({
			state: "active",
			version: "1.0.0",
		});
		expect(old.probe.calls).toEqual(["sample:setup", "sample:start"]);
		// A restart: a new host over the same database, the old file again.
		await w.host.deactivate();
		const again = createExtensionHost({
			ctx: w.ctx,
			config: w.t.config,
			log: { info: () => {}, warn: () => {}, error: () => {} },
		});
		const status = await again.activate(sampleExtension({ version: "1.0.0" }));
		expect(status).toMatchObject({ state: "failed", version: "1.0.0" });
		expect(status.state === "failed" && status.text.es).toContain(
			"datos de una versión más nueva del módulo",
		);
	});
});

describe("a swap whose transaction fails before its callback (ronda 1)", {
	timeout: 30_000,
}, () => {
	it("the old one stays whole, its token actions included", async () => {
		const w = await world();
		let failNext = false;
		const old = sampleExtension({
			id: "one",
			parts: {
				// The old one's stop runs right before the swap: the next transaction is it.
				stop: async () => {
					failNext = true;
				},
			},
		});
		await w.host.activate(old);
		const db = w.ctx.db;
		const original = db.transaction;
		db.transaction = (async (...args: Parameters<typeof original>) => {
			if (failNext) {
				failNext = false;
				throw new Error("no connection");
			}
			return original.apply(db, args);
		}) as typeof original;
		try {
			const attempt = await w.host.activate(
				sampleExtension({ id: "two", parts: otherName }),
			);
			expect(attempt).toMatchObject({
				state: "failed",
				message: "no connection",
			});
		} finally {
			db.transaction = original;
		}
		expect(w.host.status()).toMatchObject({ state: "active", id: "one" });
		expect(reached(w.host)).toEqual({
			ext: old,
			tools: ["one_echo", "one_note"],
			mcpName: "sample",
		});
		expect([...w.ctx.hooks.tokenActions.read]).toEqual(["ext.one.read"]);
		expect(w.ctx.hooks.brand).not.toBeNull();
		expect(policies(w.ctx)).toBe(1);
	});

	it("a swap whose transaction fails after its callback (the COMMIT): the old one is plugged back", async () => {
		const w = await world();
		let failNext = false;
		const old = sampleExtension({
			id: "one",
			parts: {
				stop: async () => {
					failNext = true;
				},
			},
		});
		await w.host.activate(old);
		const db = w.ctx.db;
		const original = db.transaction;
		// The callback runs whole (unplug the old one, plug the new one), then the transaction fails.
		db.transaction = (async (
			fn: Parameters<typeof original>[0],
			...rest: unknown[]
		) => {
			if (!failNext)
				return (original as (...a: unknown[]) => unknown).call(db, fn, ...rest);
			failNext = false;
			return (original as (...a: unknown[]) => Promise<unknown>).call(
				db,
				async (tx: Parameters<typeof fn>[0]) => {
					await fn(tx);
					throw new Error("the COMMIT failed");
				},
				...rest,
			);
		}) as typeof original;
		try {
			const attempt = await w.host.activate(
				sampleExtension({ id: "two", parts: otherName }),
			);
			expect(attempt).toMatchObject({
				state: "failed",
				message: "the COMMIT failed",
			});
		} finally {
			db.transaction = original;
		}
		expect(w.host.status()).toMatchObject({ state: "active", id: "one" });
		expect(reached(w.host)).toEqual({
			ext: old,
			tools: ["one_echo", "one_note"],
			mcpName: "sample",
		});
		expect([...w.ctx.hooks.tokenActions.read]).toEqual(["ext.one.read"]);
		expect(policies(w.ctx)).toBe(1);
	});
});

describe("no window without the module's policy while replacing (C2)", {
	timeout: 30_000,
}, () => {
	it("a loop asking project.write never gets a yes while one denying module replaces another", async () => {
		const w = await world();
		const beaId = w.bea.user.id;
		const bea = w.user(beaId);
		const project = {
			type: "project",
			workspaceId: w.ws.id,
			projectId: w.open.id,
		} as const;
		// Community lets Bea write in the open project.
		expect(await can(w.ctx, bea, "project.write", project)).toBe(true);
		await w.host.activate(denying(beaId, { id: "one" }));
		expect(await can(w.ctx, bea, "project.write", project)).toBe(false);
		let stop = false;
		const answers: boolean[] = [];
		const loop = (async () => {
			while (!stop) {
				answers.push(await can(w.ctx, bea, "project.write", project));
				// Each answer also through the write queue: it sees each swap whole.
				answers.push(
					await runTx(w.ctx, (tx) =>
						can(w.ctx, bea, "project.write", project, tx),
					),
				);
				// Lets the activation's own I/O and timers run in between.
				await new Promise((r) => setImmediate(r));
			}
		})();
		const states: string[] = [];
		try {
			for (const id of ["two", "one", "two"])
				states.push(
					(
						await w.host.activate(
							denying(beaId, {
								id,
								parts: {
									start: async () => {
										await new Promise((r) => setTimeout(r, 20));
									},
								},
							}),
						)
					).state,
				);
		} finally {
			stop = true;
		}
		expect(states).toEqual(["active", "active", "active"]);
		await loop;
		expect(answers.length).toBeGreaterThan(0);
		expect(answers.filter(Boolean)).toEqual([]);
	});
});

describe("setup and start have 15 s (C6)", { timeout: 30_000 }, () => {
	it("a setup that never ends: failed at 15 s, and the queue serves the next call", async () => {
		const w = await world();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const hung = sampleExtension({
			parts: {},
		});
		hung.setup = () => new Promise(() => {});
		const attempt = w.host.activate(hung);
		await vi.advanceTimersByTimeAsync(ACTIVATION_WAIT_MS - 1);
		expect(w.host.status().state).toBe("none");
		await vi.advanceTimersByTimeAsync(1);
		expect(await attempt).toMatchObject({
			state: "failed",
			text: { es: "La extensión no terminó setup en 15 s." },
		});
		vi.useRealTimers();
		expect((await w.host.activate(sampleExtension())).state).toBe("active");
	});

	it("a setup that ends late: its pieces are disposed and never plugged in", async () => {
		const w = await world();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const late = sampleExtension();
		const realSetup = late.setup.bind(late);
		let release = () => {};
		late.setup = async (host) => {
			await new Promise<void>((r) => {
				release = r;
			});
			return realSetup(host);
		};
		const attempt = w.host.activate(late);
		await vi.advanceTimersByTimeAsync(ACTIVATION_WAIT_MS);
		expect((await attempt).state).toBe("failed");
		vi.useRealTimers();
		release();
		await expect
			.poll(() => late.probe.calls)
			.toEqual(["sample:setup", "sample:dispose"]);
		expect(w.host.active()).toBeNull();
		expect(policies(w.ctx)).toBe(0);
	});

	it("a start that never ends is a start that failed: the old one comes back", async () => {
		const w = await world();
		const calls: string[] = [];
		await w.host.activate(sampleExtension({ calls, id: "one" }));
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const attempt = w.host.activate(
			sampleExtension({
				calls,
				id: "two",
				parts: { start: () => new Promise(() => {}) },
			}),
		);
		await vi.advanceTimersByTimeAsync(ACTIVATION_WAIT_MS);
		// The new one's calls, then its dispose (5 s at most each).
		await vi.advanceTimersByTimeAsync(10_000);
		vi.useRealTimers();
		expect(await attempt).toMatchObject({
			state: "failed",
			id: "two",
			text: { es: "La extensión no terminó start en 15 s." },
		});
		expect(w.host.status()).toMatchObject({ state: "active", id: "one" });
		expect(calls.filter((c) => c === "one:start")).toHaveLength(2);
	});
});

describe("closing, transactions and clearing a failure (C7)", {
	timeout: 30_000,
}, () => {
	it("after close(), activate refuses with HostClosingError and leaves things as they are; deactivate still works", async () => {
		const w = await world();
		await w.host.activate(sampleExtension({ id: "one" }));
		w.host.close();
		const other = sampleExtension({ id: "two" });
		await expect(w.host.activate(other)).rejects.toBeInstanceOf(
			HostClosingError,
		);
		expect(other.probe.calls).toEqual([]);
		expect(w.host.status()).toMatchObject({ state: "active", id: "one" });
		await w.host.deactivate();
		expect(w.host.status()).toEqual({ state: "none" });
	});

	it("activate and deactivate inside a transaction throw at once", async () => {
		const w = await world();
		const ext = sampleExtension();
		await expect(
			runTx(w.ctx, async () => w.host.activate(ext)),
		).rejects.toThrow(/transaction/);
		await expect(runTx(w.ctx, async () => w.host.deactivate())).rejects.toThrow(
			/transaction/,
		);
		expect(ext.probe.calls).toEqual([]);
		// The queue is not stuck behind them.
		expect((await w.host.activate(ext)).state).toBe("active");
	});

	it("deactivate clears a failed or incompatible status", async () => {
		const w = await world();
		await w.host.activate(sampleExtension({ throwIn: "setup" }));
		expect(w.host.status().state).toBe("failed");
		await w.host.deactivate();
		expect(w.host.status()).toEqual({ state: "none" });
		await w.host.activate(sampleExtension({ apiVersion: 9 }));
		expect(w.host.status().state).toBe("incompatible");
		await w.host.deactivate();
		expect(w.host.status()).toEqual({ state: "none" });
	});
});

describe("the module's migrations, hot (C9)", { timeout: 30_000 }, () => {
	it("afterMigrating follows beforeMigrating, also when a migration fails; not without one pending", async () => {
		const order: string[] = [];
		const w = await world({
			beforeMigrating: async ({ id }) => void order.push(`before:${id}`),
			afterMigrating: () => void order.push("after"),
		});
		await w.host.activate(sampleExtension());
		expect(order).toEqual(["before:sample", "after"]);
		await w.host.deactivate();
		await w.host.activate(sampleExtension());
		expect(order).toEqual(["before:sample", "after"]);
		const failing = await w.host.activate(
			sampleExtension({
				extraMigration: {
					tag: "0001_bad",
					sql: "CREATE TABLE ext_sample_notes (id text)",
				},
			}),
		);
		expect(failing.state).toBe("failed");
		expect(order).toEqual(["before:sample", "after", "before:sample", "after"]);
	});
});

describe("the chunk's address follows the module's bytes (C8)", () => {
	const ext = { id: "sample", version: "1.0.0" };
	it("without build, as before; with build, another build is another address", () => {
		expect(webBase(ext)).toBe(webBase({ ...ext }));
		expect(webBase({ ...ext, build: "a".repeat(64) })).not.toBe(webBase(ext));
		expect(webBase({ ...ext, build: "a".repeat(64) })).toBe(
			webBase({ ...ext, build: "a".repeat(64) }),
		);
		expect(webBase({ ...ext, build: "a".repeat(64) })).not.toBe(
			webBase({ ...ext, build: "b".repeat(64) }),
		);
	});

	it("publishedExtension uses it", () => {
		const sample = sampleExtension();
		const a = publishedExtension({
			ext: { ...sample, build: "1".repeat(64) },
			parts: { web: { entry: "main.js", asset: async () => null } },
			methods: [],
			branding: { showPoweredBy: true, appName: "Pulso", mcpName: "ocicat" },
		});
		const b = publishedExtension({
			ext: { ...sample, build: "2".repeat(64) },
			parts: { web: { entry: "main.js", asset: async () => null } },
			methods: [],
			branding: { showPoweredBy: true, appName: "Pulso", mcpName: "ocicat" },
		});
		expect(a.extension?.web).not.toBe(b.extension?.web);
		expect(a.extension?.web).toMatch(/^\/ext\/sample\/[0-9a-f]{12}\/main\.js$/);
	});
});
