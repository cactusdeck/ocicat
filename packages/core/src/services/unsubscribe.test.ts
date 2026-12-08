import { DEFAULT_NOTIFY_PREFS } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Actor } from "../ctx";
import { unsubscribeTokens, users } from "../db/schema";
import { expectDefined, seedSetup, seedUser } from "../testing/fixtures";
import { createTestCtx } from "../testing/harness";
import { rejection } from "../testing/taskFixtures";
import { getMe } from "./auth";
import { purgeExpired } from "./maintenance";
import {
	confirmUnsubscribe,
	issueUnsubscribe,
	UNSUBSCRIBE_TTL_MS,
} from "./unsubscribe";
import { updateProfile } from "./users";

const DAY = 24 * 60 * 60 * 1000;
const GENERIC = "El enlace no es válido o venció";
const web = (userId: string): Actor => ({ kind: "user", userId, via: "web" });

async function setup() {
	const ctx = await createTestCtx();
	const ana = await seedUser(ctx, { name: "Ana", emailVerifiedAt: 1 });
	const prefs = async () => (await getMe(ctx, web(ana.id))).user.notifyPrefs;
	return { ctx, ana, prefs };
}

describe("unsubscribing with a mail's link", () => {
	it("turns off the kinds that mail carried, without a session, and says which", async () => {
		const { ctx, ana, prefs } = await setup();
		await updateProfile(ctx, web(ana.id), {
			notifyPrefs: { email: { comment: true } },
		});
		const token = await issueUnsubscribe(ctx, ana.id, ["mention", "comment"]);
		// Only the hash is stored.
		const [row] = await ctx.db.select().from(unsubscribeTokens);
		expect(row?.tokenHash).not.toBe(token);
		expect(row?.expiresAt).toBe(ctx.now() + UNSUBSCRIBE_TTL_MS);
		expect(UNSUBSCRIBE_TTL_MS).toBe(60 * DAY);

		expect(await confirmUnsubscribe(ctx, token)).toEqual({
			what: ["mention", "comment"],
		});
		expect((await prefs()).email).toEqual({
			...DEFAULT_NOTIFY_PREFS.email,
			mention: false,
			comment: false,
		});
	});

	it("tells the person's open tabs (`me`)", async () => {
		const ctx = await createTestCtx();
		const { user: ana, workspace } = await seedSetup(ctx);
		const token = await issueUnsubscribe(ctx, ana.id, ["assigned"]);
		ctx.published.length = 0;
		await confirmUnsubscribe(ctx, token);
		expect(ctx.published).toEqual([
			expect.objectContaining({
				to: ana.id,
				event: expect.objectContaining({
					type: "me",
					workspaceId: workspace.id,
				}),
			}),
		]);
	});

	it("the digest link turns the digest off and keeps its hour", async () => {
		const { ctx, ana, prefs } = await setup();
		await updateProfile(ctx, web(ana.id), {
			notifyPrefs: { digest: { enabled: true, hour: 6 } },
		});
		const token = await issueUnsubscribe(ctx, ana.id, "digest");
		expect(await confirmUnsubscribe(ctx, token)).toEqual({ what: "digest" });
		expect(await prefs()).toEqual({
			...DEFAULT_NOTIFY_PREFS,
			digest: { enabled: false, hour: 6 },
		});
		const [row] = await ctx.db
			.select({ enabled: users.digestEnabled })
			.from(users)
			.where(eq(users.id, ana.id));
		expect(row?.enabled).toBe(false);
	});

	it("works once: a second use gets the generic answer", async () => {
		const { ctx, ana } = await setup();
		const token = await issueUnsubscribe(ctx, ana.id, ["assigned"]);
		await confirmUnsubscribe(ctx, token);
		const err = await rejection(confirmUnsubscribe(ctx, token));
		expect(err?.code).toBe("expired");
		expect(err?.text?.es).toBe(GENERIC);
	});

	it("an invented, malformed or expired token gets the same answer, naming no one", async () => {
		const { ctx, ana, prefs } = await setup();
		const old = await issueUnsubscribe(ctx, ana.id, ["assigned"]);
		ctx.advance(UNSUBSCRIBE_TTL_MS + 1);
		for (const token of [old, "nope", "", "x".repeat(600)]) {
			const err = await rejection(confirmUnsubscribe(ctx, token));
			expect(err?.code).toBe("expired");
			expect(err?.text?.es).toBe(GENERIC);
			expect(JSON.stringify(err?.details ?? {})).not.toContain(ana.id);
		}
		expect(await prefs()).toEqual(DEFAULT_NOTIFY_PREFS);
	});

	it("a disabled person's link does nothing", async () => {
		const { ctx, ana } = await setup();
		const token = await issueUnsubscribe(ctx, ana.id, ["assigned"]);
		await ctx.db
			.update(users)
			.set({ disabledAt: 1 })
			.where(eq(users.id, ana.id));
		const err = await rejection(confirmUnsubscribe(ctx, token));
		expect(err?.text?.es).toBe(GENERIC);
	});

	it("purgeExpired drops used and expired links, keeps live ones", async () => {
		const { ctx, ana } = await setup();
		const used = await issueUnsubscribe(ctx, ana.id, ["assigned"]);
		await confirmUnsubscribe(ctx, used);
		await issueUnsubscribe(ctx, ana.id, ["mention"]);
		ctx.advance(UNSUBSCRIBE_TTL_MS - DAY);
		const live = await issueUnsubscribe(ctx, ana.id, ["comment"]);
		ctx.advance(2 * DAY);
		const r = await purgeExpired(ctx);
		expect(r.unsubscribeTokens).toBe(2);
		const left = await ctx.db.select().from(unsubscribeTokens);
		expect(left).toHaveLength(1);
		expect(expectDefined(left[0]).tokenHash).toBe(await ctx.sha256(live));
	});
});
