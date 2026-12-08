import {
	type CreateMilestoneInput,
	CreateMilestoneInput as CreateMilestoneInputSchema,
	MAX_OPEN_MILESTONES,
	type MilestoneDTO,
	normalizeSearch,
	PulsoError,
	type UpdateMilestoneInput,
	UpdateMilestoneInput as UpdateMilestoneInputSchema,
} from "@cactusdeck/pulso-shared";
import { and, asc, count, eq, isNull, ne } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { isUniqueViolation } from "../db/errors";
import { milestones, tasks } from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { assertCan } from "../policy";
import {
	assertMilestoneAccess,
	loadMilestoneFor,
	type MilestoneRow,
} from "./milestoneAccess";
import { progressOfMilestones } from "./progress";
import { readableProjectIds } from "./projects";
import { announce, groupEvent } from "./realtime";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

const toDTO = (
	row: MilestoneRow,
	progress: MilestoneDTO["progress"],
): MilestoneDTO => ({
	id: row.id,
	workspaceId: row.workspaceId,
	name: row.name,
	description: row.description,
	targetDate: row.targetDate,
	closedAt: row.closedAt,
	progress,
});

/** The progress of `rows` over the projects the person can read, in one query. */
async function withProgress(
	ctx: Ctx,
	actor: Actor,
	workspaceId: string,
	rows: MilestoneRow[],
): Promise<MilestoneDTO[]> {
	const readable = await readableProjectIds(ctx, actor, workspaceId);
	const progress = await progressOfMilestones(
		ctx.db,
		rows.map((r) => r.id),
		readable,
	);
	return rows.flatMap((r) => {
		const p = progress.get(r.id);
		return p ? [toDTO(r, p)] : [];
	});
}

const zeroProgress = (): MilestoneDTO["progress"] => {
	const zero = { unstarted: 0, started: 0, done: 0, canceled: 0 };
	return { tasks: { ...zero }, points: { ...zero }, percent: 0 };
};

const duplicateName = () =>
	new PulsoError(
		"conflict",
		{
			es: "Ya hay un hito con ese nombre",
			en: "A milestone with that name already exists",
		},
		{
			field: "name",
		},
	);

async function assertRoomForOpen(
	db: DbOrTx,
	workspaceId: string,
	exceptId?: string,
): Promise<void> {
	const [row] = await db
		.select({ n: count() })
		.from(milestones)
		.where(
			and(
				eq(milestones.workspaceId, workspaceId),
				isNull(milestones.closedAt),
				exceptId === undefined ? undefined : ne(milestones.id, exceptId),
			),
		);
	if ((row?.n ?? 0) >= MAX_OPEN_MILESTONES)
		throw new PulsoError(
			"conflict",
			{
				es: `Un espacio puede tener como máximo ${MAX_OPEN_MILESTONES} hitos abiertos`,
				en: `A workspace can have at most ${MAX_OPEN_MILESTONES} open milestones`,
			},
			{ limit: MAX_OPEN_MILESTONES },
		);
}

async function assertNameFree(
	db: DbOrTx,
	workspaceId: string,
	nameKey: string,
	exceptId?: string,
): Promise<void> {
	const [clash] = await db
		.select({ id: milestones.id })
		.from(milestones)
		.where(
			and(
				eq(milestones.workspaceId, workspaceId),
				eq(milestones.nameKey, nameKey),
				exceptId === undefined ? undefined : ne(milestones.id, exceptId),
			),
		)
		.limit(1);
	if (clash) throw duplicateName();
}

/** Open milestones (or all) of a workspace, by target date (those without one last), then name. */
export async function listMilestones(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
	opts: { include?: "open" | "all" } = {},
): Promise<MilestoneDTO[]> {
	const ws = await resolveWorkspace(ctx.db, wsRef);
	await assertCan(ctx, actor, "workspace.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	await assertMilestoneAccess(ctx, actor, ws.id, "milestone.read");
	const rows = await ctx.db
		.select()
		.from(milestones)
		.where(
			and(
				eq(milestones.workspaceId, ws.id),
				opts.include === "all" ? undefined : isNull(milestones.closedAt),
			),
		)
		.orderBy(
			asc(isNull(milestones.targetDate)),
			asc(milestones.targetDate),
			asc(milestones.nameKey),
			asc(milestones.id),
		);
	return withProgress(ctx, actor, ws.id, rows);
}

export async function getMilestone(
	ctx: Ctx,
	actor: Actor,
	milestoneId: string,
): Promise<MilestoneDTO> {
	const milestone = await loadMilestoneFor(
		ctx,
		actor,
		milestoneId,
		"milestone.read",
	);
	const [dto] = await withProgress(ctx, actor, milestone.workspaceId, [
		milestone,
	]);
	if (!dto)
		throw new PulsoError("not_found", {
			es: "No encontramos ese hito",
			en: "We could not find that milestone",
		});
	return dto;
}

export async function createMilestone(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
	input: CreateMilestoneInput,
): Promise<MilestoneDTO> {
	const data = parseInput(CreateMilestoneInputSchema, input);
	return runTx(ctx, async (tx) => {
		const ws = await resolveWorkspace(tx, wsRef);
		await assertCan(
			ctx,
			actor,
			"workspace.read",
			{ type: "workspace", workspaceId: ws.id },
			tx,
		);
		await assertMilestoneAccess(ctx, actor, ws.id, "milestone.manage", tx);
		const nameKey = normalizeSearch(data.name);
		await assertNameFree(tx, ws.id, nameKey);
		await assertRoomForOpen(tx, ws.id);
		const row = {
			id: ctx.newId(),
			workspaceId: ws.id,
			name: data.name,
			nameKey,
			description: data.description ?? "",
			targetDate: data.targetDate ?? null,
			closedAt: null,
			createdBy: actor.kind === "user" ? actor.userId : null,
			createdAt: ctx.now(),
		} satisfies typeof milestones.$inferInsert;
		try {
			await tx.insert(milestones).values(row);
		} catch (e) {
			if (isUniqueViolation(e)) throw duplicateName();
			throw e;
		}
		announce(tx, groupEvent("milestones", ws.id, null, actor, ctx));
		return toDTO(row, zeroProgress());
	});
}

export async function updateMilestone(
	ctx: Ctx,
	actor: Actor,
	milestoneId: string,
	input: UpdateMilestoneInput,
): Promise<MilestoneDTO> {
	const data = parseInput(UpdateMilestoneInputSchema, input);
	const changed = await runTx(ctx, async (tx) => {
		const milestone = await loadMilestoneFor(
			ctx,
			actor,
			milestoneId,
			"milestone.manage",
			tx,
		);
		const changes: Partial<typeof milestones.$inferInsert> = {};
		if (data.name !== undefined && data.name !== milestone.name) {
			const nameKey = normalizeSearch(data.name);
			if (nameKey !== milestone.nameKey)
				await assertNameFree(tx, milestone.workspaceId, nameKey, milestone.id);
			changes.name = data.name;
			changes.nameKey = nameKey;
		}
		if (
			data.description !== undefined &&
			data.description !== milestone.description
		)
			changes.description = data.description;
		if (
			data.targetDate !== undefined &&
			data.targetDate !== milestone.targetDate
		)
			changes.targetDate = data.targetDate;
		if (data.closed === true && milestone.closedAt === null)
			changes.closedAt = ctx.now();
		if (data.closed === false && milestone.closedAt !== null) {
			await assertRoomForOpen(tx, milestone.workspaceId, milestone.id);
			changes.closedAt = null;
		}
		if (Object.keys(changes).length === 0) return milestone;
		try {
			await tx
				.update(milestones)
				.set(changes)
				.where(eq(milestones.id, milestone.id));
		} catch (e) {
			if (isUniqueViolation(e)) throw duplicateName();
			throw e;
		}
		announce(
			tx,
			groupEvent("milestones", milestone.workspaceId, null, actor, ctx),
		);
		return { ...milestone, ...changes } as MilestoneRow;
	});
	const [dto] = await withProgress(ctx, actor, changed.workspaceId, [changed]);
	if (!dto)
		throw new PulsoError("not_found", {
			es: "No encontramos ese hito",
			en: "We could not find that milestone",
		});
	return dto;
}

/** Deletes a milestone; its tasks stay, without a milestone (and without task history, like a deleted field). */
export async function deleteMilestone(
	ctx: Ctx,
	actor: Actor,
	milestoneId: string,
): Promise<void> {
	return runTx(ctx, async (tx) => {
		const milestone = await loadMilestoneFor(
			ctx,
			actor,
			milestoneId,
			"milestone.manage",
			tx,
		);
		await tx
			.update(tasks)
			.set({ milestoneId: null })
			.where(eq(tasks.milestoneId, milestone.id));
		await tx.delete(milestones).where(eq(milestones.id, milestone.id));
		announce(
			tx,
			groupEvent("milestones", milestone.workspaceId, null, actor, ctx),
		);
	});
}
