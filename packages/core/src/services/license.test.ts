import { thrownMessage, thrownStack } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { instanceSettings } from "../db/schema";
import { seedSetup, seedUser } from "../testing/fixtures";
import {
	createTestCtx,
	forceReadOnly,
	refuseWritesTo,
	type TestCtx,
} from "../testing/harness";
import { as, rejection } from "../testing/taskFixtures";
import { getInstance } from "./instance";
import {
	clearLicenseKey,
	encryptLegacyLicenseKey,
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

/** What the settings row holds, as stored. */
async function storedRow(ctx: TestCtx): Promise<string | null> {
	const [row] = await ctx.db
		.select({ value: instanceSettings.value })
		.from(instanceSettings)
		.where(eq(instanceSettings.key, "license_key"));
	return row?.value ?? null;
}

/** Everything an error could put in a log: message, stack and its causes. */
function loggable(err: unknown): string {
	const parts: string[] = [];
	let at: unknown = err;
	for (let i = 0; i < 5 && at; i++) {
		parts.push(thrownMessage(at), thrownStack(at));
		at = (at as { cause?: unknown }).cause;
	}
	return parts.join("\n");
}

describe("the license key in the installation's settings", () => {
	it("is saved, replaced, read back and cleared", async () => {
		const { ctx, admin } = await boot();
		expect(await readLicenseKey(ctx)).toBeNull();
		await saveLicenseKey(ctx, admin, { key: KEY, edition: "pro" });
		expect(await readLicenseKey(ctx)).toBe(KEY);
		await saveLicenseKey(ctx, admin, { key: `${KEY}x`, edition: "agency" });
		expect(await readLicenseKey(ctx)).toBe(`${KEY}x`);
		await clearLicenseKey(ctx, admin);
		expect(await readLicenseKey(ctx)).toBeNull();
		// Again, with nothing to clear: nothing happens.
		await clearLicenseKey(ctx, admin);
	});

	it("is kept encrypted with the installation's key, never as pasted", async () => {
		const { ctx, admin } = await boot();
		await saveLicenseKey(ctx, admin, { key: KEY, edition: "pro" });
		const row = await storedRow(ctx);
		expect(row).not.toBeNull();
		expect(row).not.toContain(KEY);
		expect(row).not.toContain("cHJ1ZWJh");
		expect(await ctx.secrets.decrypt(row as string)).toBe(KEY);
	});

	it("a key saved in plain before is still read, and encrypted once", async () => {
		const { ctx } = await boot();
		await ctx.db
			.insert(instanceSettings)
			.values({ key: "license_key", value: KEY });
		expect(await readLicenseKey(ctx)).toBe(KEY);
		expect(await encryptLegacyLicenseKey(ctx)).toBe(true);
		const row = await storedRow(ctx);
		expect(row).not.toContain(KEY);
		expect(await readLicenseKey(ctx)).toBe(KEY);
		// Already encrypted, or no key: nothing to do.
		expect(await encryptLegacyLicenseKey(ctx)).toBe(false);
		expect(await storedRow(ctx)).toBe(row);
		const empty = await boot();
		expect(await encryptLegacyLicenseKey(empty.ctx)).toBe(false);
	});

	it("a key this installation's key cannot read counts as none, and the log says so without it", async () => {
		const { ctx } = await boot();
		const unreadable = "v1:c2luLWNsYXZl:b3RyYS1jbGF2ZS1kaXN0aW50YQ";
		await ctx.db
			.insert(instanceSettings)
			.values({ key: "license_key", value: unreadable });
		expect(await readLicenseKey(ctx)).toBeNull();
		expect(ctx.warnings.join("\n")).toContain("secret.key");
		expect(ctx.warnings.join("\n")).not.toContain("c2luLWNsYXZl");
		expect(await encryptLegacyLicenseKey(ctx)).toBe(false);
	});

	/** The two ways a write fails: the whole database read-only, or the statement itself refused. */
	const refusals: [string, (ctx: TestCtx) => Promise<() => Promise<void>>][] = [
		[
			"read-only",
			async (ctx) => {
				await forceReadOnly(ctx, true);
				return () => forceReadOnly(ctx, false);
			},
		],
		["at the statement", (ctx) => refuseWritesTo(ctx, "instance_settings")],
	];

	it.each(refusals)(
		"a write the database refuses (%s) never carries the key nor its encryption",
		async (_how, refuse) => {
			const { ctx, admin } = await boot();
			const sealed = await ctx.secrets.encrypt(KEY);
			const undo = await refuse(ctx);
			let saved: unknown;
			try {
				saved = await saveLicenseKey(ctx, admin, {
					key: KEY,
					edition: "pro",
				}).then(
					() => null,
					(e: unknown) => e,
				);
			} finally {
				await undo();
			}
			expect(saved).toBeInstanceOf(Error);
			expect(thrownMessage(saved)).toContain(
				"No se pudo guardar la clave de licencia",
			);
			const text = `${loggable(saved)}\n${ctx.warnings.join("\n")}`;
			for (const secret of [KEY, KEY.slice(-7), sealed, sealed.slice(-12)])
				expect(text.includes(secret), "it names the key").toBe(false);
			expect(await readLicenseKey(ctx)).toBeNull();
		},
	);

	it.each(refusals)(
		"encrypting a plain key the database refuses to rewrite (%s) never carries it",
		async (_how, refuse) => {
			const { ctx } = await boot();
			await ctx.db
				.insert(instanceSettings)
				.values({ key: "license_key", value: KEY });
			const undo = await refuse(ctx);
			let failed: unknown;
			try {
				failed = await encryptLegacyLicenseKey(ctx).then(
					() => null,
					(e: unknown) => e,
				);
			} finally {
				await undo();
			}
			expect(failed).toBeInstanceOf(Error);
			const sealed = await ctx.secrets.encrypt(KEY);
			const text = `${loggable(failed)}\n${ctx.warnings.join("\n")}`;
			for (const secret of [KEY, KEY.slice(-7), sealed, sealed.slice(-12)])
				expect(text.includes(secret), "it names the key").toBe(false);
			expect(await storedRow(ctx)).toBe(KEY);
		},
	);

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
			// One at a time: each call starts when the one before has failed, so no refusal is
			// left without a handler while an earlier one is awaited (a real PostgreSQL answers
			// in any order).
			for (const call of [
				() => saveLicenseKey(ctx, actor, { key: KEY, edition: "pro" }),
				() => clearLicenseKey(ctx, actor),
				() =>
					recordModuleChange(ctx, actor, {
						change: "module_removed",
						moduleId: "sample",
						moduleVersion: "1.0.0",
					}),
			])
				expect((await rejection(call()))?.code).toBe("forbidden");
		}
		expect(await readLicenseKey(ctx)).toBeNull();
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
		expect(await readLicenseKey(ctx)).toBeNull();
	});
});
