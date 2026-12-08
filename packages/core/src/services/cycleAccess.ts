import { PulsoError } from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import type { Action, Actor, Ctx } from "../ctx";
import { cycles } from "../db/schema";
import type { DbOrTx } from "../db/types";
import { loadProjectFor, type ProjectRow } from "./projects";

export type CycleRow = typeof cycles.$inferSelect;

export const cycleNotFound = () =>
	new PulsoError("not_found", {
		es: "No encontramos ese ciclo",
		en: "We could not find that cycle",
	});

/**
 * Loads a cycle and checks `action` on its project: LA puerta a un ciclo.
 * Whoever cannot see the project gets the same `not_found` as for an id that
 * does not exist; someone who sees it but may not write gets `forbidden`.
 */
export async function loadCycleFor(
	ctx: Ctx,
	actor: Actor,
	cycleId: string,
	action: Action,
	db: DbOrTx = ctx.db,
): Promise<{ cycle: CycleRow; project: ProjectRow }> {
	const [cycle] = await db
		.select()
		.from(cycles)
		.where(eq(cycles.id, cycleId))
		.limit(1);
	if (!cycle) throw cycleNotFound();
	try {
		const project = await loadProjectFor(
			ctx,
			actor,
			cycle.projectId,
			action,
			db,
		);
		return { cycle, project };
	} catch (e) {
		if (e instanceof PulsoError && e.code === "not_found")
			throw cycleNotFound();
		throw e;
	}
}
