import {
	DEFAULT_NOTIFY_PREFS,
	type NotifyPrefs,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { users } from "../db/schema";
import { seedSetup, seedUser } from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { rejection } from "../testing/taskFixtures";
import { listInstanceUsers } from "./admin";
import { getMe } from "./auth";
import { updateProfile } from "./users";

const web = (userId: string): Actor => ({ kind: "user", userId, via: "web" });
const token = (userId: string): Actor => ({
	kind: "user",
	userId,
	via: "api",
	token: {
		id: "t",
		workspaceId: "w",
		scope: "write",
		projectIds: null,
		clientName: null,
	},
});

describe("notify_prefs migration", () => {
	it("is a named migration", async () => {
		const { migrations } = await import("../db/migrations.generated");
		expect(migrations.some((m) => m.tag.endsWith("_notify_prefs"))).toBe(true);
	});
});

describe("notification preferences", () => {
	it("by default: mail for mentions and assignments only, no digest, at 8", async () => {
		expect(DEFAULT_NOTIFY_PREFS).toEqual({
			email: {
				mention: true,
				assigned: true,
				comment: false,
				status: false,
				created: false,
			},
			digest: { enabled: false, hour: 8 },
		} satisfies NotifyPrefs);
		const ctx = await createTestCtx();
		const user = await seedUser(ctx, { name: "Ana" });
		const me = await getMe(ctx, web(user.id));
		expect(me.user.notifyPrefs).toEqual(DEFAULT_NOTIFY_PREFS);
	});

	it("changing one part keeps the rest", async () => {
		const ctx = await createTestCtx();
		const user = await seedUser(ctx, { name: "Ana" });
		const a = await updateProfile(ctx, web(user.id), {
			notifyPrefs: { email: { comment: true } },
		});
		expect(a.notifyPrefs.email).toEqual({
			...DEFAULT_NOTIFY_PREFS.email,
			comment: true,
		});
		const b = await updateProfile(ctx, web(user.id), {
			notifyPrefs: { email: { mention: false }, digest: { hour: 17 } },
		});
		expect(b.notifyPrefs).toEqual({
			email: { ...DEFAULT_NOTIFY_PREFS.email, comment: true, mention: false },
			digest: { enabled: false, hour: 17 },
		});
		const c = await updateProfile(ctx, web(user.id), {
			notifyPrefs: { digest: { enabled: true } },
		});
		expect(c.notifyPrefs.digest).toEqual({ enabled: true, hour: 17 });
		// Other profile fields are untouched, and the stored row says the same.
		expect(c.name).toBe("Ana");
		expect((await getMe(ctx, web(user.id))).user.notifyPrefs).toEqual(
			c.notifyPrefs,
		);
	});

	it("an empty change changes nothing", async () => {
		const ctx = await createTestCtx();
		const user = await seedUser(ctx, { name: "Ana" });
		const me = await updateProfile(ctx, web(user.id), { notifyPrefs: {} });
		expect(me.notifyPrefs).toEqual(DEFAULT_NOTIFY_PREFS);
	});

	it("an hour outside 0–23 or an unknown kind is a validation error", async () => {
		const ctx = await createTestCtx();
		const user = await seedUser(ctx, { name: "Ana" });
		for (const hour of [24, -1, 7.5]) {
			const err = await rejection(
				updateProfile(ctx, web(user.id), {
					notifyPrefs: { digest: { hour } },
				}),
			);
			expect(err?.code).toBe("validation");
			expect(err?.details?.field).toBe("notifyPrefs.digest.hour");
		}
		const err = await rejection(
			updateProfile(ctx, web(user.id), {
				notifyPrefs: { email: { nope: true } as never },
			}),
		);
		expect(err?.code).toBe("validation");
		expect((await getMe(ctx, web(user.id))).user.notifyPrefs).toEqual(
			DEFAULT_NOTIFY_PREFS,
		);
	});

	it("a token cannot change them", async () => {
		const ctx = await createTestCtx();
		const user = await seedUser(ctx, { name: "Ana" });
		const err = await rejection(
			updateProfile(ctx, token(user.id), {
				notifyPrefs: { email: { comment: true } },
			}),
		);
		expect(err?.code).toBe("forbidden");
		expect((await getMe(ctx, web(user.id))).user.notifyPrefs).toEqual(
			DEFAULT_NOTIFY_PREFS,
		);
	});

	it("a kind missing from what was saved reads as its default; garbage reads as the defaults", async () => {
		const ctx = await createTestCtx();
		const user = await seedUser(ctx, { name: "Ana" });
		await ctx.db
			.update(users)
			.set({ notifyPrefs: JSON.stringify({ email: { mention: false } }) })
			.where(eq(users.id, user.id));
		expect((await getMe(ctx, web(user.id))).user.notifyPrefs.email).toEqual({
			...DEFAULT_NOTIFY_PREFS.email,
			mention: false,
		});
		await ctx.db
			.update(users)
			.set({ notifyPrefs: "{not json" })
			.where(eq(users.id, user.id));
		expect((await getMe(ctx, web(user.id))).user.notifyPrefs).toEqual(
			DEFAULT_NOTIFY_PREFS,
		);
	});

	it("the instance admin's people list does not carry anyone's preferences", async () => {
		const ctx = await createTestCtx();
		const { user: ana } = await seedSetup(ctx);
		const list = await listInstanceUsers(ctx, web(ana.id));
		expect(list.length).toBeGreaterThan(0);
		for (const u of list) expect(u).not.toHaveProperty("notifyPrefs");
	});
});
