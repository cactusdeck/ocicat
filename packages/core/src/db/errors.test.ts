import { describe, expect, it } from "vitest";
import { seedUser } from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { isUniqueViolation } from "./errors";

describe("isUniqueViolation", () => {
	it("recognizes a real unique violation from the database (and via cause)", async () => {
		const ctx = await createTestCtx();
		await seedUser(ctx, { email: "a@example.com" });
		const err = await seedUser(ctx, { email: "a@example.com" }).then(
			() => null,
			(e: unknown) => e,
		);
		expect(err).not.toBeNull();
		expect(isUniqueViolation(err)).toBe(true);
		expect(isUniqueViolation(new Error("wrapped", { cause: err }))).toBe(true);
	});

	it("recognizes a primary-key violation", async () => {
		const ctx = await createTestCtx();
		await seedUser(ctx, { id: "same" });
		const err = await seedUser(ctx, { id: "same" }).then(
			() => null,
			(e: unknown) => e,
		);
		expect(isUniqueViolation(err)).toBe(true);
	});

	it("rejects other errors, other constraints and non-errors", async () => {
		const ctx = await createTestCtx();
		const fk = await ctx.db
			.insert((await import("./schema")).memberships)
			.values({
				workspaceId: "nope",
				userId: "nope",
				role: "member",
				createdAt: 1,
			})
			.then(
				() => null,
				(e: unknown) => e,
			);
		expect(isUniqueViolation(fk)).toBe(false);
		expect(isUniqueViolation(new Error("boom"))).toBe(false);
		expect(isUniqueViolation(null)).toBe(false);
		expect(isUniqueViolation("SQLITE_CONSTRAINT_UNIQUE")).toBe(false);
	});
});
