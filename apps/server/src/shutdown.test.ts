import { createTask, queueAfterCommit, runTx } from "@cactusdeck/pulso-core";
import { createTestCtx } from "@cactusdeck/pulso-core/testing";
import { describe, expect, it } from "vitest";
import { sampleExtension } from "./extensions/testing/sampleExtension";
import { createIntake } from "./intake";
import { shutdownInOrder } from "./shutdown";
import { bootWork } from "./testing/work";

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
				drain: () => void order.push("drain"),
				deactivate: async () => void order.push("deactivate"),
			},
			stopWork: async () => void order.push("work"),
			closeServer: async () => void order.push("server"),
			closeDatabase: async () => void order.push("database"),
		});
		// Before anything is awaited.
		expect(order.slice(0, 2)).toEqual(["refuse", "drain"]);
		await done;
		expect(order).toEqual([
			"refuse",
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
				drain: () => {},
				deactivate: async () => {
					throw new Error("módulo roto");
				},
			},
			stopWork: async () => {
				throw new Error("trabajo roto");
			},
			closeServer: async () => void order.push("server"),
			closeDatabase: async () => void order.push("database"),
			error: (e) => errors.push(e instanceof Error ? e.message : String(e)),
		});
		expect(errors).toEqual(["trabajo roto", "módulo roto"]);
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
