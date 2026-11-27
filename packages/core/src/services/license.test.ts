import { describe, expect, it } from "vitest";
import { seedSetup, seedUser } from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { as, rejection } from "../testing/taskFixtures";
import { getInstance } from "./instance";
import {
	clearLicenseKey,
	readLicenseKey,
	recordModuleChange,
	saveLicenseKey,
} from "./license";

/** Not a real key: what matters is that it never comes out. */
const KEY = "PULSO1.cHJ1ZWJhLXVuby1kb3MtdHJlcw.ZmlybWE";

async function boot() {
	const ctx = await createTestCtx();
	const { user } = await seedSetup(ctx);
	return { ctx, admin: as(user.id) };
}

describe("the license key in the installation's settings", () => {
	it("is saved, replaced, read back and cleared", async () => {
		const { ctx, admin } = await boot();
		expect(await readLicenseKey(ctx.db)).toBeNull();
		await saveLicenseKey(ctx, admin, { key: KEY, edition: "pro" });
		expect(await readLicenseKey(ctx.db)).toBe(KEY);
		await saveLicenseKey(ctx, admin, { key: `${KEY}x`, edition: "agency" });
		expect(await readLicenseKey(ctx.db)).toBe(`${KEY}x`);
		await clearLicenseKey(ctx, admin);
		expect(await readLicenseKey(ctx.db)).toBeNull();
		// Again, with nothing to clear: nothing happens.
		await clearLicenseKey(ctx, admin);
	});

	it("never shows in the public instance document", async () => {
		const { ctx, admin } = await boot();
		await saveLicenseKey(ctx, admin, { key: KEY, edition: "pro" });
		const text = JSON.stringify(await getInstance(ctx));
		expect(text).not.toContain("cHJ1ZWJh");
		expect(text).not.toContain(KEY.slice(-6));
		expect(text).not.toMatch(/license/i);
	});

	// Tokens: writers.sweep.test.ts.
	it("only an installation admin: a person who is not one is refused, nothing saved", async () => {
		const { ctx } = await boot();
		const bea = await seedUser(ctx, { email: "bea@x.com" });
		for (const actor of [as(bea.id)]) {
			for (const call of [
				saveLicenseKey(ctx, actor, { key: KEY, edition: "pro" }),
				clearLicenseKey(ctx, actor),
				recordModuleChange(ctx, actor, {
					change: "module_removed",
					moduleId: "sample",
					moduleVersion: "1.0.0",
				}),
			])
				expect((await rejection(call))?.code).toBe("forbidden");
		}
		expect(await readLicenseKey(ctx.db)).toBeNull();
	});

	it("refuses an empty or oversized key and an unknown edition", async () => {
		const { ctx, admin } = await boot();
		for (const input of [
			{ key: "", edition: "pro" },
			{ key: "x".repeat(4097), edition: "pro" },
			{ key: KEY, edition: "gold" },
		])
			expect(
				(await rejection(saveLicenseKey(ctx, admin, input as never)))?.code,
			).toBe("validation");
		expect(await readLicenseKey(ctx.db)).toBeNull();
	});
});
