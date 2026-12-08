import { EventEmitter } from "node:events";
import { createTask, queueAfterCommit, runTx } from "@cactusdeck/pulso-core";
import { createTestCtx } from "@cactusdeck/pulso-core/testing";
import { describe, expect, it } from "vitest";
import { sampleExtension } from "./extensions/testing/sampleExtension";
import { createIntake } from "./intake";
import { shutdownInOrder, stopBackground, trackConnections } from "./shutdown";
import { deferred } from "./testing/shutdown";
import { bootWork } from "./testing/work";

describe("stopBackground", () => {
	it("stops starting webhook passes in the first tick, and the rest in order", async () => {
		const order: string[] = [];
		const gate = deferred();
		const stopping = stopBackground(
			{
				jobs: [
					{
						stop: async () => {
							order.push("jobs");
							await gate.promise;
						},
					},
				],
				webhooks: { stop: async () => void order.push("webhooks") },
				realtime: { stop: async () => void order.push("realtime") },
				mcp: { stop: async () => void order.push("mcp") },
			},
			() => {},
		);
		// Before anything is awaited: the jobs still run, and no webhook pass starts.
		expect(order).toEqual(["jobs", "webhooks"]);
		gate.resolve();
		await stopping;
		expect(order).toEqual(["jobs", "webhooks", "realtime", "mcp"]);
	});
});

describe("stopBackground reports what fails", () => {
	it("hands each failure to error, and still stops the rest in order", async () => {
		const order: string[] = [];
		const seen: unknown[] = [];
		const jobFailed = new Error("job failed");
		const webhooksFailed = new Error("webhooks failed");
		const realtimeFailed = new Error("realtime failed");
		await stopBackground(
			{
				jobs: [
					{
						stop: async () => {
							throw jobFailed;
						},
					},
				],
				webhooks: {
					stop: async () => {
						throw webhooksFailed;
					},
				},
				realtime: {
					stop: async () => {
						order.push("realtime");
						throw realtimeFailed;
					},
				},
				mcp: { stop: async () => void order.push("mcp") },
			},
			(err) => seen.push(err),
		);
		expect(order).toEqual(["realtime", "mcp"]);
		expect(seen).toEqual([jobFailed, webhooksFailed, realtimeFailed]);
	});

	it("shutdownInOrder gives stopWork its own error", async () => {
		const seen: unknown[] = [];
		const failed = new Error("job failed");
		await shutdownInOrder({
			ctx: { db: {} as never },
			intake: { refuseNew: () => {}, idle: async () => {} },
			extensions: {
				close: () => {},
				drain: () => {},
				deactivate: async () => {},
			},
			stopWork: (error) =>
				stopBackground(
					{
						jobs: [
							{
								stop: async () => {
									throw failed;
								},
							},
						],
						webhooks: { stop: async () => {} },
						realtime: { stop: async () => {} },
						mcp: { stop: async () => {} },
					},
					error,
				),
			closeServer: async () => {},
			closeDatabase: async () => {},
			error: (err) => seen.push(err),
		});
		expect(seen).toEqual([failed]);
	});
});

describe("trackConnections", () => {
	it("cuts what is open, and from then on each new connection at once", () => {
		const server = new EventEmitter();
		const connections = trackConnections(
			server as unknown as Parameters<typeof trackConnections>[0],
		);
		const socket = () => {
			const s = Object.assign(new EventEmitter(), { destroyed: false });
			return Object.assign(s, {
				destroy: () => {
					s.destroyed = true;
					s.emit("close");
				},
			});
		};
		const before = socket();
		const gone = socket();
		server.emit("connection", before);
		server.emit("connection", gone);
		gone.destroy();
		connections.cut();
		expect(before.destroyed).toBe(true);
		const after = socket();
		server.emit("connection", after);
		expect(after.destroyed).toBe(true);
	});
});

describe("shutdownInOrder", () => {
	it("takes nothing new at once, stops the work, waits for what is in flight, stops the server, then deactivates, waits for after-commit work and closes the database", async () => {
		const ctx = await createTestCtx();
		const order: string[] = [];
		// A transaction committed just before the signal left slow after-commit work behind.
		await runTx(ctx, async (tx) => {
			queueAfterCommit(tx, async () => {
				await new Promise((r) => setTimeout(r, 30));
				order.push("after-commit");
			});
		});
		const done = shutdownInOrder({
			ctx,
			intake: {
				refuseNew: () => void order.push("refuse"),
				idle: async () => void order.push("idle"),
			},
			extensions: {
				close: () => void order.push("close"),
				drain: () => void order.push("drain"),
				deactivate: async () => void order.push("deactivate"),
			},
			stopWork: async () => void order.push("work"),
			closeServer: async () => void order.push("server"),
			closeDatabase: async () => void order.push("database"),
		});
		// Before anything is awaited.
		expect(order.slice(0, 3)).toEqual(["refuse", "close", "drain"]);
		await done;
		expect(order).toEqual([
			"refuse",
			"close",
			"drain",
			"work",
			"idle",
			"server",
			"deactivate",
			"after-commit",
			"database",
		]);
	});

	it("after-commit work queued while stopping (a module's stop) still runs before the database closes", async () => {
		const ctx = await createTestCtx();
		const order: string[] = [];
		await shutdownInOrder({
			ctx,
			intake: createIntake(),
			extensions: {
				close: () => {},
				drain: () => {},
				deactivate: async () => {
					await runTx(ctx, async (tx) => {
						queueAfterCommit(tx, async () => {
							await new Promise((r) => setTimeout(r, 20));
							order.push("after-commit");
						});
					});
					order.push("deactivate");
				},
			},
			stopWork: async () => {},
			closeServer: async () => {},
			closeDatabase: async () => void order.push("database"),
		});
		expect(order).toEqual(["deactivate", "after-commit", "database"]);
	});

	it("a failing deactivation or stop is reported and the rest still runs", async () => {
		const ctx = await createTestCtx();
		const order: string[] = [];
		const errors: string[] = [];
		await shutdownInOrder({
			ctx,
			intake: createIntake(),
			extensions: {
				close: () => {},
				drain: () => {},
				deactivate: async () => {
					throw new Error("module broken");
				},
			},
			stopWork: async () => {
				throw new Error("job broken");
			},
			closeServer: async () => void order.push("server"),
			closeDatabase: async () => void order.push("database"),
			error: (e) => errors.push(e instanceof Error ? e.message : String(e)),
		});
		expect(errors).toEqual(["job broken", "module broken"]);
		expect(order).toEqual(["server", "database"]);
	});

	it("an extension's pending afterCommit finishes before its dispose and before the database closes", async () => {
		const order: string[] = [];
		const extension = sampleExtension({
			parts: {
				hooks: {
					afterCommit: [
						async () => {
							await new Promise((r) => setTimeout(r, 30));
							order.push("listener");
						},
					],
				},
				dispose: async () => void order.push("dispose"),
			},
		});
		const w = await bootWork({}, { extension });
		await createTask(w.t.ctx, w.admin, { projectId: w.open.id, title: "X" });
		await shutdownInOrder({
			ctx: w.t.ctx,
			intake: w.t.intake,
			extensions: w.t.extensions,
			stopWork: async () => {},
			closeServer: async () => {},
			closeDatabase: async () => void order.push("database"),
		});
		expect(order.filter((step, i) => order.indexOf(step) === i)).toEqual([
			"listener",
			"dispose",
			"database",
		]);
		expect(order.lastIndexOf("listener")).toBeLessThan(
			order.indexOf("dispose"),
		);
	});
});
