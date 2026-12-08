import { PulsoError, UNDOABLE_EVENT_KINDS } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { taskClaims } from "../db/schema";
import {
	type BatteryWorld,
	batteryReport,
	buildBatteryWorld,
	dumpUndoState,
	sessionEventsOf,
	TAIL,
} from "../testing/undoBattery";
import { ORDERED_PREFIX } from "../testing/undoDump";
import { legacyUndoEvent, legacyUndoSession } from "../testing/undoLegacy";
import { undoEvent, undoSession } from "./undo";

// The guard of E3-04b: the undo of `undo.ts` against the frozen copy of
// 807e7ab (`testing/undoLegacy.ts`), seed by seed, on two worlds built alike.
// Same result (or the same error), and the same `dumpUndoState`.

/**
 * Session events per seed: 0 for seeds 1 and 26 (an empty session is
 * `not_found`), 1–58 for the other seeds up to 40 (a step may overshoot by a
 * few, so at most 60), 300 for 41 and 42.
 */
const SEEDS = Array.from({ length: 42 }, (_, i) => i + 1);
const targetOf = (seed: number) =>
	seed > 40 ? 300 : seed === 1 || seed === 26 ? 0 : 1 + ((seed * 37) % 58);
const timeoutOf = (seed: number) => (seed > 40 ? 900_000 : 180_000);

type Settled =
	| { ok: true; value: unknown }
	| { ok: false; error: { code: string; message: string; details: unknown } };

/** What a call gave back, or the `PulsoError` it threw, with event ids normalized. */
async function settle(call: Promise<unknown>): Promise<Settled> {
	try {
		const value = await call;
		return {
			ok: true,
			value: JSON.parse(JSON.stringify(value), (_k, v: unknown) =>
				typeof v === "string" ? v.replace(ORDERED_PREFIX, "") : v,
			),
		};
	} catch (e) {
		if (!(e instanceof PulsoError)) throw e;
		return {
			ok: false,
			// The frozen copy words its errors in Spanish only: that side is compared.
			error: { code: e.code, message: e.text.es, details: e.details },
		};
	}
}

const plain = (id: string) => id.replace(ORDERED_PREFIX, "");

/** Counters over every seed, checked by the last test. */
const seen = {
	/** Kind → times an undo reached an event of it (undone or skipped). */
	reached: new Map<string, number>(),
	/** Kind → times it was really undone. */
	undone: new Map<string, number>(),
	/** Reason → times it was given (sessions and single events). */
	reasons: new Map<string, number>(),
	/** "kind reason" → times. */
	pairs: new Map<string, number>(),
	/** Ending → seeds where the session undo gave it the answer it must give. */
	endings: new Map<string, number>(),
	/** Seeds whose session undo released a claim. */
	claimsReleased: 0,
	seeds: { session: 0, event: 0 },
	/** seed → [events, undone, skipped] of its session undo (for the report). */
	sizes: {} as Record<number, [number, number, number] | string>,
};
const bump = (map: Map<string, number>, key: string) =>
	map.set(key, (map.get(key) ?? 0) + 1);

type SessionResult = {
	undone: number;
	skipped: { eventId: string; reason: string }[];
};

/** Counts what one session undo of the frozen copy did, and checks its endings. */
async function account(
	world: BatteryWorld,
	before: Awaited<ReturnType<typeof sessionEventsOf>>,
	result: SessionResult,
) {
	const after = new Map(
		(await sessionEventsOf(world.ctx)).map((e) => [e.id, e.undoneBy]),
	);
	const skipped = new Map(result.skipped.map((s) => [s.eventId, s.reason]));
	const outcome = (id: string) =>
		skipped.get(plain(id)) ?? (after.get(id) ? "undone" : "none");
	for (const e of before) {
		if (e.undoneBy !== null) continue;
		const o = outcome(e.id);
		if (o === "none") continue;
		bump(seen.reached, e.kind);
		if (o === "undone") bump(seen.undone, e.kind);
		else bump(seen.pairs, `${e.kind} ${o}`);
	}
	for (const s of result.skipped) bump(seen.reasons, s.reason);
	// Every ending got the answer it was built for.
	for (const end of world.tail) {
		expect([end.scenario, outcome(end.eventId)]).toEqual([
			end.scenario,
			end.expect,
		]);
		// An admin sees the hidden task: only the owner's undo checks it.
		const hiddenFromUndoer =
			end.scenario !== "hidden" || world.undoer !== "admin";
		if (end.expect !== "forbidden" && hiddenFromUndoer)
			bump(seen.endings, end.scenario);
	}
}

describe("undoSession: the engine of undo.ts against the frozen 807e7ab copy", () => {
	for (const seed of SEEDS)
		it(
			`seed ${seed}`,
			async () => {
				const target = targetOf(seed);
				const legacy = await buildBatteryWorld(seed, target);
				// The session has the size the seed asks for.
				if (target === 0) expect(legacy.events).toBe(0);
				else {
					expect(legacy.events).toBeGreaterThanOrEqual(target);
					expect(legacy.events).toBeLessThanOrEqual(
						target > 60 ? target + 3 : 60,
					);
				}
				const before = await sessionEventsOf(legacy.ctx);
				const claimsBefore = (await legacy.ctx.db.select().from(taskClaims))
					.length;
				const expected = await settle(
					legacyUndoSession(legacy.ctx, legacy.sessionUndoer, legacy.sessionId),
				);
				const want = await dumpUndoState(legacy.ctx);
				const world = await buildBatteryWorld(seed, target);
				const got = await settle(
					undoSession(world.ctx, world.sessionUndoer, world.sessionId),
				);
				expect(got).toEqual(expected);
				expect(await dumpUndoState(world.ctx)).toEqual(want);
				// Then what the frozen copy did, for the counts (after the
				// comparison, so that a red above is the engines' difference).
				seen.sizes[seed] = expected.ok
					? [
							legacy.events,
							(expected.value as SessionResult).undone,
							(expected.value as SessionResult).skipped.length,
						]
					: `${legacy.events} ${expected.error.code}`;
				if (expected.ok) {
					await account(legacy, before, expected.value as SessionResult);
					const claimsAfter = (await legacy.ctx.db.select().from(taskClaims))
						.length;
					if (claimsAfter < claimsBefore) seen.claimsReleased += 1;
				}

				// The long sessions really undo (and skip) a lot.
				if (target === 300) {
					if (!expected.ok) throw new Error("a long session must undo");
					expect(
						(expected.value as SessionResult).undone,
					).toBeGreaterThanOrEqual(50);
				}
				seen.seeds.session += 1;
			},
			timeoutOf(seed),
		);
});

describe("undoEvent on the newest event of the session, as its first token", () => {
	for (const seed of SEEDS)
		it(
			`seed ${seed}`,
			async () => {
				const target = targetOf(seed);
				const legacy = await buildBatteryWorld(seed, target);
				const eventId = legacy.newestEventId ?? "none";
				const expected = await settle(
					legacyUndoEvent(legacy.ctx, legacy.token1, eventId),
				);
				const want = await dumpUndoState(legacy.ctx);
				if (expected.ok) {
					const r = expected.value as { reason?: string };
					if (r.reason) bump(seen.reasons, r.reason);
				}

				const world = await buildBatteryWorld(seed, target);
				expect(world.newestEventId && plain(world.newestEventId)).toBe(
					legacy.newestEventId && plain(legacy.newestEventId),
				);
				const got = await settle(
					undoEvent(world.ctx, world.token1, world.newestEventId ?? "none"),
				);
				expect(got).toEqual(expected);
				expect(await dumpUndoState(world.ctx)).toEqual(want);
				seen.seeds.event += 1;
			},
			timeoutOf(seed),
		);
});

describe("the battery itself", () => {
	it("a world built with one step fewer dumps differently (positive control)", async () => {
		const seed = 3;
		const target = targetOf(seed);
		const full = await buildBatteryWorld(seed, target);
		// The last random step of a token that worked.
		const omit = [...full.log]
			.reverse()
			.find((l) => l.ok && l.who.startsWith("token"))?.step;
		expect(omit).toBeDefined();
		const fullResult = await settle(
			legacyUndoSession(full.ctx, full.sessionUndoer, full.sessionId),
		);
		const fullDump = await dumpUndoState(full.ctx);
		const less = await buildBatteryWorld(seed, target, { omit });
		await settle(
			legacyUndoSession(less.ctx, less.sessionUndoer, less.sessionId),
		);
		expect(await dumpUndoState(less.ctx)).not.toEqual(fullDump);
		// And two worlds of the same seed do dump alike.
		const again = await buildBatteryWorld(seed, target);
		expect(
			await settle(
				legacyUndoSession(again.ctx, again.sessionUndoer, again.sessionId),
			),
		).toEqual(fullResult);
		expect(await dumpUndoState(again.ctx)).toEqual(fullDump);
	}, 180_000);

	it("reaches every kind, every reason and every ending often enough", () => {
		batteryReport({
			reached: Object.fromEntries(seen.reached),
			undone: Object.fromEntries(seen.undone),
			reasons: Object.fromEntries(seen.reasons),
			pairs: Object.fromEntries(seen.pairs),
			endings: Object.fromEntries(seen.endings),
			claimsReleased: seen.claimsReleased,
			sizes: seen.sizes,
		});
		expect(seen.seeds).toEqual({
			session: SEEDS.length,
			event: SEEDS.length,
		});
		const atLeast = (map: Map<string, number>, key: string, n: number) =>
			expect([key, map.get(key) ?? 0]).toEqual([
				key,
				expect.toSatisfy((v: number) => v >= n),
			]);
		for (const kind of UNDOABLE_EVENT_KINDS) {
			atLeast(seen.reached, kind, 5);
			atLeast(seen.undone, kind, 3);
		}
		for (const reason of ["changed_since", "not_undoable", "forbidden"])
			atLeast(seen.reasons, reason, 3);
		// The class-2 checks are reached, not just the kinds.
		for (const pair of [
			"cycle not_undoable",
			"milestone not_undoable",
			"epic not_undoable",
			"field not_undoable",
			"status not_undoable",
			"relation_removed changed_since",
		])
			atLeast(seen.pairs, pair, 3);
		for (const ending of TAIL) atLeast(seen.endings, ending, 3);
		expect(seen.claimsReleased).toBeGreaterThanOrEqual(3);
	});
});
