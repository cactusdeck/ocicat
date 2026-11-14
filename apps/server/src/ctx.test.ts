import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildCtx } from "./ctx";
import { openDatabase } from "./db";
import { testConfig } from "./testing";

describe("buildCtx secrets", () => {
	it("creates <dataDir>/secret.key (600) and offers a working secrets port", async () => {
		const config = testConfig();
		const { db, close } = await openDatabase(config);
		try {
			const ctx = buildCtx(config, db);
			const path = join(config.dataDir, "secret.key");
			expect(existsSync(path)).toBe(true);
			expect(statSync(path).mode & 0o777).toBe(0o600);
			const blob = await ctx.secrets.encrypt("whsec_1");
			expect(blob).not.toContain("whsec_1");
			expect(await ctx.secrets.decrypt(blob)).toBe("whsec_1");
			// A second build in the same data dir reads the same key.
			expect(await buildCtx(config, db).secrets.decrypt(blob)).toBe("whsec_1");
		} finally {
			await close();
		}
	});
});
