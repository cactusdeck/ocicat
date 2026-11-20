import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Runs before the real `lstat` of a path; a test sets it to make a folder vanish at that moment. */
const hooks = vi.hoisted(() => ({
	beforeLstat: null as ((path: string) => void) | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs/promises")>();
	return {
		...real,
		lstat: ((path: string, ...rest: unknown[]) => {
			hooks.beforeLstat?.(path);
			return (real.lstat as (...a: unknown[]) => unknown)(path, ...rest);
		}) as typeof real.lstat,
	};
});

const { createBackup } = await import("./backup");
const { openDatabase } = await import("./db");
const { testConfig } = await import("./testing");

afterEach(() => {
	hooks.beforeLstat = null;
});

describe("createBackup and a parallel run", () => {
	it("a half-made backup that another run removes during the sweep is skipped, not an error", async () => {
		const full = testConfig();
		await (await openDatabase(full)).close();
		const config = { dataDir: full.dataDir, s3: null, database: full.database };
		const T0 = Date.UTC(2026, 10, 15, 10, 0, 0);
		const old = new Date(T0 - 25 * 3600_000);
		const gone = join(full.dataDir, "backups", "20250101-000000.partial");
		mkdirSync(gone, { recursive: true });
		writeFileSync(join(gone, "x"), "x");
		utimesSync(gone, old, old);
		// The other run finishes its own cleanup between our readdir and our lstat.
		hooks.beforeLstat = (path) => {
			if (path === gone) rmSync(gone, { recursive: true, force: true });
		};
		const result = await createBackup(config, { now: T0 });
		expect(result.warnings.join("\n")).not.toContain("20250101-000000");
	});
});
