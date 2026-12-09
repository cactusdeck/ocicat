import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HEARTBEAT_FILE, startHeartbeat } from "./backup";
import { moduleMigrationHooks } from "./boot";
import { createExtensionHost } from "./extensions/host";
import { sampleExtension } from "./extensions/testing/sampleExtension";
import { makeTestApp } from "./testing/client";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const beat = (dir: string) =>
	JSON.parse(readFileSync(join(dir, HEARTBEAT_FILE), "utf8")) as {
		migrating: boolean;
	};

describe("a module's migrations while Ocicat runs (C9)", {
	timeout: 30_000,
}, () => {
	it("the heartbeat says migrating from before the copy until they end, also when they fail", async () => {
		const t = await makeTestApp();
		const dir = mkdtempSync(join(tmpdir(), "ocicat-beat-"));
		dirs.push(dir);
		const heartbeat = startHeartbeat(dir, { everyMs: 60_000 });
		const seen: Array<{ label: string; migrating: boolean }> = [];
		const host = createExtensionHost({
			ctx: t.ctx,
			config: t.config,
			log: { info: () => {}, warn: () => {}, error: () => {} },
			...moduleMigrationHooks({
				heartbeat,
				database: {
					backup: async (label) =>
						void seen.push({ label, migrating: beat(dir).migrating }),
				},
			}),
		});
		try {
			expect(beat(dir).migrating).toBe(false);
			expect((await host.activate(sampleExtension())).state).toBe("active");
			expect(seen).toEqual([{ label: "ext-sample", migrating: true }]);
			expect(beat(dir).migrating).toBe(false);
			const failing = await host.activate(
				sampleExtension({
					version: "2.0.0",
					extraMigration: {
						tag: "0001_again",
						sql: "CREATE TABLE ext_sample_notes (id text)",
					},
				}),
			);
			expect(failing.state).toBe("failed");
			expect(seen).toHaveLength(2);
			expect(seen[1]?.migrating).toBe(true);
			expect(beat(dir).migrating).toBe(false);
		} finally {
			await host.deactivate();
			heartbeat.stop();
		}
	});

	it("with PostgreSQL there is no copy to make: a warning, and the heartbeat still says migrating", async () => {
		const lines: string[] = [];
		const states: boolean[] = [];
		const hooks = moduleMigrationHooks({
			heartbeat: { setMigrating: (on) => void states.push(on) },
			database: {},
			warn: (line) => lines.push(line),
		});
		await hooks.beforeMigrating?.({ id: "sample", version: "1.0.0" });
		hooks.afterMigrating?.();
		expect(states).toEqual([true, false]);
		expect(lines.join("\n")).toContain("pg_dump");
	});
});
