import { describe, expect, it } from "vitest";
import { createTestCtx, TEST_EPOCH } from "./harness";

describe("createTestCtx", () => {
	it("has a controllable clock", async () => {
		const ctx = await createTestCtx();
		expect(ctx.now()).toBe(TEST_EPOCH);
		ctx.advance(1500);
		expect(ctx.now()).toBe(TEST_EPOCH + 1500);
	});

	it("gives each call its own database", async () => {
		const a = await createTestCtx();
		const b = await createTestCtx();
		await a.db.run(
			(await import("drizzle-orm"))
				.sql`INSERT INTO instance_settings (key, value) VALUES ('name', 'A')`,
		);
		expect(await b.db.query.instanceSettings.findMany()).toEqual([]);
	});

	it("produces ids, url-safe tokens and hex hashes", async () => {
		const ctx = await createTestCtx();
		expect(ctx.newId()).not.toBe(ctx.newId());
		expect(ctx.randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(await ctx.sha256("abc")).toBe(
			"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
		);
	});

	it("has a secrets port whose blobs hide the plaintext and round-trip", async () => {
		const ctx = await createTestCtx();
		const blob = await ctx.secrets.encrypt("whsec_ñandú");
		expect(blob).not.toContain("whsec_");
		expect(await ctx.secrets.decrypt(blob)).toBe("whsec_ñandú");
		expect(await ctx.secrets.decrypt(await ctx.secrets.encrypt(""))).toBe("");
		await expect(ctx.secrets.decrypt("not-a-blob")).rejects.toThrow();
	});

	it("hashes and verifies passwords with the fast test hasher", async () => {
		const ctx = await createTestCtx();
		const stored = await ctx.hasher.hash("secret");
		expect(await ctx.hasher.verify("secret", stored)).toBe(true);
		expect(await ctx.hasher.verify("other", stored)).toBe(false);
	});

	it("collects sent mail, or has none when mailer is null", async () => {
		const ctx = await createTestCtx();
		const msg = { to: "a@b.c", subject: "s", text: "t", html: "<p>t</p>" };
		await ctx.mailer?.send(msg);
		expect(ctx.sent).toEqual([msg]);
		expect(await ctx.mailer?.ready()).toBe(true);
		expect((await createTestCtx({ mailer: null })).mailer).toBeNull();
	});
});
