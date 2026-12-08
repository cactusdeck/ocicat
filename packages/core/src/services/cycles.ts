import {
	addDays,
	CalendarDate,
	type CreateCycleInput,
	CreateCycleInput as CreateCycleInputSchema,
	CYCLE_MAX_WEEKS,
	type CycleDetailDTO,
	type CycleDTO,
	daysBetween,
	nextCycleStart,
	PulsoError,
	type Text,
	type UpdateCycleInput,
	UpdateCycleInput as UpdateCycleInputSchema,
} from "@cactusdeck/pulso-shared";
import { and, asc, desc, eq, gte, isNull, lte, ne } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { isUniqueViolation } from "../db/errors";
import { cycles, tasks } from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { type CycleRow, loadCycleFor } from "./cycleAccess";
import { closeAndCarry } from "./cycleRollover";
import { toCycleDTO } from "./mappers";
import { progressOfCycle } from "./progress";
import { loadProjectFor } from "./projects";
import { announce, projectEvent } from "./realtime";
import { parseInput } from "./validate";

export { cycleState } from "./cycleRules";

/** "Today" of whoever asks, as `YYYY-MM-DD`: the state of a cycle depends on it. */
export interface CycleToday {
	today: string;
}

const parseToday = (today: string): string => parseInput(CalendarDate, today);

const invalid = (field: string, message: Text, extra: object = {}) =>
	new PulsoError("validation", message, { field, ...extra });

/** A cycle runs from `startDate` to `endDate`, both days included, for at most 12 weeks. */
function assertRange(startDate: string, endDate: string): void {
	const days = daysBetween(startDate, endDate) + 1;
	if (days < 1)
		throw invalid("endDate", {
			es: "El ciclo no puede terminar antes de empezar",
			en: "The cycle cannot end before it starts",
		});
	if (days > CYCLE_MAX_WEEKS * 7)
		throw invalid(
			"endDate",
			{
				es: `Un ciclo dura como máximo ${CYCLE_MAX_WEEKS} semanas`,
				en: `A cycle lasts at most ${CYCLE_MAX_WEEKS} weeks`,
			},
			{ limit: CYCLE_MAX_WEEKS },
		);
}

/** Two cycles of a project never share a day (closed ones count). */
async function assertNoOverlap(
	db: DbOrTx,
	projectId: string,
	startDate: string,
	endDate: string,
	exceptId?: string,
): Promise<void> {
	const [clash] = await db
		.select({ id: cycles.id, number: cycles.number })
		.from(cycles)
		.where(
			and(
				eq(cycles.projectId, projectId),
				lte(cycles.startDate, endDate),
				gte(cycles.endDate, startDate),
				exceptId === undefined ? undefined : ne(cycles.id, exceptId),
			),
		)
		.limit(1);
	if (clash)
		throw new PulsoError(
			"conflict",
			{
				es: `Las fechas se solapan con el Ciclo ${clash.number}`,
				en: `The dates overlap Cycle ${clash.number}`,
			},
			{ field: "startDate", cycleId: clash.id, number: clash.number },
		);
}

export async function listCycles(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
	opts: CycleToday & { include?: "open" | "all" },
): Promise<CycleDTO[]> {
	const today = parseToday(opts.today);
	const project = await loadProjectFor(ctx, actor, projectId, "project.read");
	const rows = await ctx.db
		.select()
		.from(cycles)
		.where(
			and(
				eq(cycles.projectId, project.id),
				opts.include === "all" ? undefined : isNull(cycles.closedAt),
			),
		)
		.orderBy(asc(cycles.startDate), asc(cycles.number));
	return rows.map((r) => toCycleDTO(r, today));
}

export async function getCycle(
	ctx: Ctx,
	actor: Actor,
	cycleId: string,
	opts: CycleToday,
): Promise<CycleDetailDTO> {
	const today = parseToday(opts.today);
	const { cycle } = await loadCycleFor(ctx, actor, cycleId, "project.read");
	return {
		...toCycleDTO(cycle, today),
		progress: await progressOfCycle(ctx.db, cycle),
	};
}

export async function createCycle(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
	input: CreateCycleInput,
	opts: CycleToday,
): Promise<CycleDTO> {
	const data = parseInput(CreateCycleInputSchema, input);
	const today = parseToday(opts.today);
	return runTx(ctx, async (tx) => {
		const project = await loadProjectFor(
			ctx,
			actor,
			projectId,
			"project.write",
			tx,
		);
		if (data.endDate !== undefined && data.startDate === undefined)
			throw invalid("startDate", {
				es: "Indica también cuándo empieza el ciclo",
				en: "Also give the start date of the cycle",
			});
		const [last] = await tx
			.select({ endDate: cycles.endDate })
			.from(cycles)
			.where(eq(cycles.projectId, project.id))
			.orderBy(desc(cycles.endDate))
			.limit(1);
		// Without dates: the day after the last cycle, but never in the past.
		const fallback = last ? nextCycleStart(last.endDate, today) : today;
		const startDate = data.startDate ?? fallback;
		const endDate =
			data.endDate ?? addDays(startDate, project.cycleWeeks * 7 - 1);
		assertRange(startDate, endDate);
		await assertNoOverlap(tx, project.id, startDate, endDate);
		const [latest] = await tx
			.select({ number: cycles.number })
			.from(cycles)
			.where(eq(cycles.projectId, project.id))
			.orderBy(desc(cycles.number))
			.limit(1);
		const row = {
			id: ctx.newId(),
			projectId: project.id,
			number: (latest?.number ?? 0) + 1,
			name: data.name ?? null,
			startDate,
			endDate,
			closedAt: null,
			summary: null,
			createdBy: actor.kind === "user" ? actor.userId : null,
			createdAt: ctx.now(),
		} satisfies typeof cycles.$inferInsert;
		try {
			await tx.insert(cycles).values(row);
		} catch (e) {
			if (isUniqueViolation(e))
				throw new PulsoError("conflict", {
					es: "Prueba de nuevo: otra persona creó un ciclo a la vez",
					en: "Try again: someone else created a cycle at the same time",
				});
			throw e;
		}
		announce(tx, projectEvent("cycles", project, actor, ctx));
		return toCycleDTO(row, today);
	});
}

export async function updateCycle(
	ctx: Ctx,
	actor: Actor,
	cycleId: string,
	input: UpdateCycleInput,
	opts: CycleToday,
): Promise<CycleDTO> {
	const data = parseInput(UpdateCycleInputSchema, input);
	const today = parseToday(opts.today);
	return runTx(ctx, async (tx) => {
		const { cycle, project } = await loadCycleFor(
			ctx,
			actor,
			cycleId,
			"project.write",
			tx,
		);
		const startDate = data.startDate ?? cycle.startDate;
		const endDate = data.endDate ?? cycle.endDate;
		const datesChange =
			startDate !== cycle.startDate || endDate !== cycle.endDate;
		if (datesChange && cycle.closedAt !== null)
			throw new PulsoError(
				"conflict",
				{
					es: "Un ciclo cerrado ya no cambia de fechas",
					en: "The dates of a closed cycle can no longer change",
				},
				{ field: data.startDate !== undefined ? "startDate" : "endDate" },
			);
		const changes: Partial<typeof cycles.$inferInsert> = {};
		if (data.name !== undefined && data.name !== cycle.name)
			changes.name = data.name;
		if (datesChange) {
			assertRange(startDate, endDate);
			await assertNoOverlap(tx, project.id, startDate, endDate, cycle.id);
			changes.startDate = startDate;
			changes.endDate = endDate;
		}
		if (Object.keys(changes).length === 0) return toCycleDTO(cycle, today);
		await tx.update(cycles).set(changes).where(eq(cycles.id, cycle.id));
		announce(tx, projectEvent("cycles", project, actor, ctx));
		return toCycleDTO({ ...cycle, ...changes } as CycleRow, today);
	});
}

/** Deletes a cycle that is not closed; its tasks stay, without a cycle (and without task history, like a deleted field). */
export async function deleteCycle(
	ctx: Ctx,
	actor: Actor,
	cycleId: string,
): Promise<void> {
	return runTx(ctx, async (tx) => {
		const { cycle, project } = await loadCycleFor(
			ctx,
			actor,
			cycleId,
			"project.write",
			tx,
		);
		if (cycle.closedAt !== null)
			throw new PulsoError("conflict", {
				es: "Un ciclo cerrado no se puede borrar",
				en: "A closed cycle cannot be deleted",
			});
		await tx
			.update(tasks)
			.set({ cycleId: null })
			.where(eq(tasks.cycleId, cycle.id));
		await tx.delete(cycles).where(eq(cycles.id, cycle.id));
		announce(tx, projectEvent("cycles", project, actor, ctx));
	});
}

/**
 * Closes a cycle now, even before its end date, and hands its open tasks over
 * exactly like the automatic roll-over (next cycle, a new one when cycles are
 * on, or none). Closed early, it ends the day before `today` (its first day at
 * the earliest) and the next cycle starts today. Needs `project.write`; a cycle
 * that is closed already is a `conflict`.
 */
export async function closeCycle(
	ctx: Ctx,
	actor: Actor,
	cycleId: string,
	opts: CycleToday,
): Promise<CycleDTO> {
	const today = parseToday(opts.today);
	return runTx(ctx, async (tx) => {
		const { cycle, project } = await loadCycleFor(
			ctx,
			actor,
			cycleId,
			"project.write",
			tx,
		);
		if (cycle.closedAt !== null)
			throw new PulsoError("conflict", {
				es: "Ese ciclo ya está cerrado",
				en: "That cycle is already closed",
			});
		const { closedRow } = await closeAndCarry(
			ctx,
			tx,
			actor,
			project,
			cycle,
			today,
		);
		return toCycleDTO(closedRow, today);
	});
}
