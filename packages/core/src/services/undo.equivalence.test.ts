import { PulsoError, UNDOABLE_EVENT_KINDS } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import {
	buildBatteryWorld,
	dumpUndoState,
	sessionEventsOf,
} from "../testing/undoBattery";
import { legacyUndoEvent, legacyUndoSession } from "../testing/undoLegacy";
import { undoEvent, undoSession } from "./undo";

// The guard of E3-04b: the undo of `undo.ts` against the frozen copy of
// 807e7ab (`testing/undoLegacy.ts`), seed by seed, on two worlds built alike.
// Same result (or the same error), and the same `dumpUndoState`.

/** Seeds 1–40: 1 to 60 generator steps; 41 and 42: 300. */
const SEEDS = Array.from({ length: 42 }, (_, i) => i + 1);
const sizeOf = (seed: number) =>
	seed > 40 ? 300 : seed === 1 ? 1 : 1 + ((seed * 37) % 60);
const timeoutOf = (seed: number) => (seed > 40 ? 600_000 : 120_000);

const ORDERED_PREFIX = /^[0-9a-z]{10}-(?=b-\d{8}$)/;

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
			error: { code: e.code, message: e.message, details: e.details },
		};
	}
}

const kindsSeen = new Map<string, number>();
const reasonsSeen = new Map<string, number>();
const seedsRun = { session: 0, event: 0 };
const bump = (map: Map<string, number>, key: string) =>
	map.set(key, (map.get(key) ?? 0) + 1);

/** Counts the kinds this run reached (undone or skipped) and the reasons it gave. */
function count(
	before: { id: string; kind: string; undoneBy: string | null }[],
	after: { id: string; undoneBy: string | null }[],
	skipped: { eventId: string; reason: string }[],
) {
	const undoneNow = new Set(
		after.filter((e) => e.undoneBy !== null).map((e) => e.id),
	);
	const skippedIds = new Set(skipped.map((s) => s.eventId));
	for (const e of before)
		if (
			e.undoneBy === null &&
			(undoneNow.has(e.id) || skippedIds.has(e.id.replace(ORDERED_PREFIX, "")))
		)
			bump(kindsSeen, e.kind);
	for (const s of skipped) bump(reasonsSeen, s.reason);
}

describe("undoSession: the engine of undo.ts against the frozen 807e7ab copy", () => {
	for (const seed of SEEDS)
		it(
			`seed ${seed}`,
			async () => {
				const size = sizeOf(seed);
				const legacy = await buildBatteryWorld(seed, size);
				const before = await sessionEventsOf(legacy.ctx);
				const expected = await settle(
					legacyUndoSession(legacy.ctx, legacy.sessionUndoer, legacy.sessionId),
				);
				const want = await dumpUndoState(legacy.ctx);
				if (expected.ok)
					count(
						before,
						await sessionEventsOf(legacy.ctx),
						(
							expected.value as {
								skipped: { eventId: string; reason: string }[];
							}
						).skipped,
					);

				const world = await buildBatteryWorld(seed, size);
				const got = await settle(
					undoSession(world.ctx, world.sessionUndoer, world.sessionId),
				);
				expect(got).toEqual(expected);
				expect(await dumpUndoState(world.ctx)).toEqual(want);
				// The long sessions really undo (and skip) a lot.
				if (size === 300 && expected.ok)
					expect(
						(expected.value as { undone: number }).undone,
					).toBeGreaterThanOrEqual(50);
				seedsRun.session += 1;
			},
			timeoutOf(seed),
		);
});

describe("undoEvent on the newest event of the session, as its first token", () => {
	for (const seed of SEEDS)
		it(
			`seed ${seed}`,
			async () => {
				const size = sizeOf(seed);
				const legacy = await buildBatteryWorld(seed, size);
				const eventId = legacy.newestEventId ?? "none";
				const expected = await settle(
					legacyUndoEvent(legacy.ctx, legacy.token1, eventId),
				);
				const want = await dumpUndoState(legacy.ctx);
				if (expected.ok) {
					const r = expected.value as { reason?: string };
					if (r.reason) bump(reasonsSeen, r.reason);
				}

				const world = await buildBatteryWorld(seed, size);
				const plain = (id: string | null) =>
					id?.replace(ORDERED_PREFIX, "") ?? null;
				expect(plain(world.newestEventId)).toBe(plain(legacy.newestEventId));
				const got = await settle(
					undoEvent(world.ctx, world.token1, world.newestEventId ?? "none"),
				);
				expect(got).toEqual(expected);
				expect(await dumpUndoState(world.ctx)).toEqual(want);
				seedsRun.event += 1;
			},
			timeoutOf(seed),
		);
});

describe("the battery itself", () => {
	it("a world built with one step fewer dumps differently (positive control)", async () => {
		const seed = 3;
		const size = sizeOf(seed);
		const full = await buildBatteryWorld(seed, size);
		// The last step of a token that worked.
		const omit = [...full.log]
			.reverse()
			.find((l) => l.ok && l.who.startsWith("token"))?.step;
		expect(omit).toBeDefined();
		const fullResult = await settle(
			legacyUndoSession(full.ctx, full.sessionUndoer, full.sessionId),
		);
		const fullDump = await dumpUndoState(full.ctx);
		const less = await buildBatteryWorld(seed, size, { omit });
		const lessResult = await settle(
			legacyUndoSession(less.ctx, less.sessionUndoer, less.sessionId),
		);
		const lessDump = await dumpUndoState(less.ctx);
		expect(lessDump).not.toEqual(fullDump);
		// And two worlds of the same seed do dump alike.
		const again = await buildBatteryWorld(seed, size);
		expect(
			await settle(
				legacyUndoSession(again.ctx, again.sessionUndoer, again.sessionId),
			),
		).toEqual(fullResult);
		expect(await dumpUndoState(again.ctx)).toEqual(fullDump);
		expect(lessResult).toBeDefined();
	}, 120_000);

	it("every undoable kind reached ≥ 5 times and every reason ≥ 3 times", () => {
		expect(seedsRun).toEqual({ session: SEEDS.length, event: SEEDS.length });
		for (const kind of UNDOABLE_EVENT_KINDS)
			expect([kind, kindsSeen.get(kind) ?? 0]).toEqual([
				kind,
				expect.toSatisfy((n: number) => n >= 5),
			]);
		for (const reason of ["changed_since", "not_undoable", "forbidden"])
			expect([reason, reasonsSeen.get(reason) ?? 0]).toEqual([
				reason,
				expect.toSatisfy((n: number) => n >= 3),
			]);
	});
});
