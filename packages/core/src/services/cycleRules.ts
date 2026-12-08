import {
	type CycleState,
	CycleSummary,
	PulsoError,
} from "@cactusdeck/pulso-shared";
import { and, asc, eq, isNull } from "drizzle-orm";
import { cycles } from "../db/schema";
import type { DbOrTx } from "../db/types";

// A leaf module (no service imports): the mappers, the task services and undo
// all need these rules, and services must not import each other in circles.

/**
 * The state of a cycle on `today` (`YYYY-MM-DD`). Only `closedAt` is stored:
 * a cycle that ends today is still `active`; the day after, `ended`.
 */
export function cycleState(
	c: { startDate: string; endDate: string; closedAt: number | null },
	today: string,
): CycleState {
	if (c.closedAt !== null) return "closed";
	if (today < c.startDate) return "upcoming";
	if (today <= c.endDate) return "active";
	return "ended";
}

/** The stored summary of a closed cycle; text that is not a summary reads as none. */
export function parseCycleSummary(text: string | null): CycleSummary | null {
	if (text === null) return null;
	try {
		const parsed = CycleSummary.safeParse(JSON.parse(text));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

/** The most open cycles `details.valid` lists. */
const VALID_LIST_MAX = 50;

/**
 * Checks that `cycleId` can hold a task of `projectId` (null always can): a
 * cycle of that same project that is not closed. Rejections name `cycleId`
 * and list the project's open cycles in `details.valid`.
 */
export async function assertValidCycle(
	db: DbOrTx,
	projectId: string,
	cycleId: string | null,
): Promise<void> {
	if (cycleId === null) return;
	const [cycle] = await db
		.select({ projectId: cycles.projectId, closedAt: cycles.closedAt })
		.from(cycles)
		.where(eq(cycles.id, cycleId))
		.limit(1);
	if (cycle && cycle.projectId === projectId && cycle.closedAt === null) return;
	const open = await db
		.select({ id: cycles.id, number: cycles.number, name: cycles.name })
		.from(cycles)
		.where(and(eq(cycles.projectId, projectId), isNull(cycles.closedAt)))
		.orderBy(asc(cycles.startDate), asc(cycles.number))
		.limit(VALID_LIST_MAX);
	throw new PulsoError(
		"validation",
		{
			es: "Ese ciclo no existe en este proyecto o ya está cerrado",
			en: "That cycle does not exist in this project or is already closed",
		},
		{ field: "cycleId", valid: open },
	);
}
