import {
	type CreateStatusInput,
	CreateStatusInput as CreateStatusInputSchema,
	generateKeyBetween,
	MAX_STATUSES_PER_PROJECT,
	type MoveStatusInput,
	MoveStatusInput as MoveStatusInputSchema,
	OcicatError,
	STATUS_CATEGORIES,
	type StatusCategory,
	type StatusDTO,
	type UpdateStatusInput,
	UpdateStatusInput as UpdateStatusInputSchema,
} from "@ocicat/shared";
import { and, asc, eq, isNull, ne } from "drizzle-orm";
import type { Action, Actor, Ctx } from "../ctx";
import { statuses, tasks } from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { releaseClaimsIfClosing } from "./claims";
import { recordTaskEvents, statusEvent } from "./events";
import { loadProjectFor, loadStatusDTOs } from "./projects";
import { announce, announceFewTasks, projectEvent } from "./realtime";
import { parseInput } from "./validate";

type StatusRow = typeof statuses.$inferSelect;

const statusNotFound = () =>
	new OcicatError("not_found", {
		es: "No encontramos ese estado",
		en: "We could not find that status",
	});

const isClosing = (category: StatusCategory) =>
	category === "done" || category === "canceled";

/** `completedAt` of a task that is (now) in a status of `category`. */
export function completedAtFor(
	category: StatusCategory,
	current: number | null,
	now: number,
): number | null {
	return isClosing(category) ? (current ?? now) : null;
}

/** Applies `completedAtFor` to every task of a status (soft-deleted ones too). */
async function syncCompletedAt(
	tx: DbOrTx,
	statusId: string,
	category: StatusCategory,
	now: number,
) {
	if (isClosing(category))
		await tx
			.update(tasks)
			.set({ completedAt: now })
			.where(and(eq(tasks.statusId, statusId), isNull(tasks.completedAt)));
	else
		await tx
			.update(tasks)
			.set({ completedAt: null })
			.where(eq(tasks.statusId, statusId));
}

/** Loads a status and checks `action` on its project; hidden ones are `not_found`. */
async function loadStatusFor(
	ctx: Ctx,
	actor: Actor,
	statusId: string,
	action: Action,
	db: DbOrTx,
) {
	const [status] = await db
		.select()
		.from(statuses)
		.where(eq(statuses.id, statusId))
		.limit(1);
	if (!status) throw statusNotFound();
	try {
		const project = await loadProjectFor(
			ctx,
			actor,
			status.projectId,
			action,
			db,
		);
		return { status, project };
	} catch (e) {
		if (e instanceof OcicatError && e.code === "not_found")
			throw statusNotFound();
		throw e;
	}
}

const normalizeName = (name: string) => name.trim().toLowerCase();

async function assertNameFree(
	db: DbOrTx,
	projectId: string,
	name: string,
	exceptStatusId?: string,
) {
	const rows = await db
		.select({ id: statuses.id, name: statuses.name })
		.from(statuses)
		.where(eq(statuses.projectId, projectId));
	const wanted = normalizeName(name);
	if (
		rows.some(
			(r) => r.id !== exceptStatusId && normalizeName(r.name) === wanted,
		)
	)
		throw new OcicatError(
			"conflict",
			{
				es: "Ya existe un estado con ese nombre",
				en: "A status with that name already exists",
			},
			{
				field: "name",
			},
		);
}

/** Every category keeps at least one status, so new, done and canceled tasks always have a destination. */
async function assertCategoryKeepsAnother(
	db: DbOrTx,
	status: StatusRow,
): Promise<void> {
	const others = await db
		.select({ id: statuses.id })
		.from(statuses)
		.where(
			and(
				eq(statuses.projectId, status.projectId),
				eq(statuses.category, status.category),
				ne(statuses.id, status.id),
			),
		)
		.limit(1);
	if (others.length === 0)
		throw new OcicatError(
			"conflict",
			{
				es: "Cada categoría necesita al menos un estado",
				en: "Each category needs at least one status",
			},
			{ category: status.category },
		);
}

async function dtoOf(db: DbOrTx, projectId: string, statusId: string) {
	const found = (await loadStatusDTOs(db, projectId)).find(
		(s) => s.id === statusId,
	);
	if (!found) throw statusNotFound();
	return found;
}

export async function listStatuses(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
): Promise<StatusDTO[]> {
	const project = await loadProjectFor(ctx, actor, projectId, "project.read");
	return loadStatusDTOs(ctx.db, project.id);
}

export async function createStatus(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
	input: CreateStatusInput,
): Promise<StatusDTO> {
	const data = parseInput(CreateStatusInputSchema, input);
	return runTx(ctx, async (tx) => {
		const project = await loadProjectFor(
			ctx,
			actor,
			projectId,
			"project.manage",
			tx,
		);
		const existing = await tx
			.select({
				id: statuses.id,
				position: statuses.position,
				category: statuses.category,
			})
			.from(statuses)
			.where(eq(statuses.projectId, project.id))
			.orderBy(asc(statuses.position));
		if (existing.length >= MAX_STATUSES_PER_PROJECT)
			throw new OcicatError(
				"validation",
				{
					es: `Un proyecto admite como máximo ${MAX_STATUSES_PER_PROJECT} estados`,
					en: `A project can have at most ${MAX_STATUSES_PER_PROJECT} statuses`,
				},
				{ limit: MAX_STATUSES_PER_PROJECT },
			);
		await assertNameFree(tx, project.id, data.name);
		const row = {
			id: ctx.newId(),
			projectId: project.id,
			name: data.name,
			category: data.category,
			color: data.color,
			position:
				data.afterStatusId === undefined
					? positionInCategory(existing, data.category)
					: positionAfter(existing, data.afterStatusId, data.category),
			createdAt: ctx.now(),
		} satisfies typeof statuses.$inferInsert;
		await tx.insert(statuses).values(row);
		announce(tx, projectEvent("statuses", project, actor, ctx));
		return {
			id: row.id,
			projectId: row.projectId,
			name: row.name,
			category: data.category,
			color: data.color,
			position: row.position,
			taskCount: 0,
			wipLimit: null,
		};
	});
}

export async function updateStatus(
	ctx: Ctx,
	actor: Actor,
	statusId: string,
	input: UpdateStatusInput,
): Promise<StatusDTO> {
	const data = parseInput(UpdateStatusInputSchema, input);
	return runTx(ctx, async (tx) => {
		const { status, project } = await loadStatusFor(
			ctx,
			actor,
			statusId,
			"project.manage",
			tx,
		);
		if (data.name !== undefined)
			await assertNameFree(tx, project.id, data.name, status.id);
		const recategorized =
			data.category !== undefined && data.category !== status.category;
		if (recategorized) await assertCategoryKeepsAnother(tx, status);
		const changes: Partial<typeof statuses.$inferInsert> = {};
		if (data.name !== undefined) changes.name = data.name;
		if (data.color !== undefined) changes.color = data.color;
		if (data.wipLimit !== undefined) changes.wipLimit = data.wipLimit;
		if (data.category !== undefined) changes.category = data.category;
		if (Object.keys(changes).length > 0)
			await tx.update(statuses).set(changes).where(eq(statuses.id, status.id));
		if (recategorized && data.category !== undefined) {
			await syncCompletedAt(tx, status.id, data.category, ctx.now());
			const inStatus = await tx
				.select({ id: tasks.id })
				.from(tasks)
				.where(eq(tasks.statusId, status.id));
			await releaseClaimsIfClosing(
				tx,
				inStatus.map((t) => t.id),
				data.category,
			);
		}
		if (Object.keys(changes).length > 0)
			announce(tx, projectEvent("statuses", project, actor, ctx));
		return dtoOf(tx, project.id, status.id);
	});
}

/**
 * Where a new status of `category` goes on the board: right after the last status of its category
 * (or of an earlier one, when it is the first of its kind), so it lands beside its group, not after
 * Done and Canceled.
 */
function positionInCategory(
	existing: { position: string; category: string }[],
	category: StatusCategory,
): string {
	const rank = (c: string) =>
		(STATUS_CATEGORIES as readonly string[]).indexOf(c);
	let index = -1;
	existing.forEach((s, i) => {
		if (rank(s.category) <= rank(category)) index = i;
	});
	return generateKeyBetween(
		existing[index]?.position ?? null,
		existing[index + 1]?.position ?? null,
	);
}

/**
 * Where a new status of `category` goes when it is placed right after `afterStatusId` (first with
 * null). The place must keep the categories in groups: next to a status of its own category (or,
 * for a category with none, not inside another group); anywhere else is a validation error.
 */
function positionAfter(
	existing: { id: string; position: string; category: string }[],
	afterStatusId: string | null,
	category: StatusCategory,
): string {
	const index =
		afterStatusId === null
			? -1
			: existing.findIndex((s) => s.id === afterStatusId);
	if (index < 0 && afterStatusId !== null)
		throw new OcicatError(
			"validation",
			{
				es: "El estado de referencia no pertenece a este proyecto",
				en: "The reference status does not belong to this project",
			},
			{ field: "afterStatusId" },
		);
	const before = existing[index];
	const after = existing[index + 1];
	const fits = existing.some((s) => s.category === category)
		? before?.category === category || after?.category === category
		: !(before && after && before.category === after.category);
	if (!fits)
		throw new OcicatError(
			"validation",
			{
				es: "Un estado nuevo va junto a los de su categoría: elige un sitio dentro de su grupo",
				en: "A new status goes next to the others of its category: choose a place inside its group",
			},
			{ field: "afterStatusId" },
		);
	return generateKeyBetween(before?.position ?? null, after?.position ?? null);
}

export async function moveStatus(
	ctx: Ctx,
	actor: Actor,
	statusId: string,
	input: MoveStatusInput,
): Promise<StatusDTO> {
	const data = parseInput(MoveStatusInputSchema, input);
	return runTx(ctx, async (tx) => {
		const { status, project } = await loadStatusFor(
			ctx,
			actor,
			statusId,
			"project.manage",
			tx,
		);
		const others = await tx
			.select({ id: statuses.id, position: statuses.position })
			.from(statuses)
			.where(
				and(eq(statuses.projectId, project.id), ne(statuses.id, status.id)),
			)
			.orderBy(asc(statuses.position));
		let index = -1; // index in `others` of the status it goes after
		if (data.afterStatusId !== null) {
			if (data.afterStatusId === status.id)
				return dtoOf(tx, project.id, status.id);
			index = others.findIndex((o) => o.id === data.afterStatusId);
			if (index < 0)
				throw new OcicatError(
					"validation",
					{
						es: "El estado de referencia no pertenece a este proyecto",
						en: "The reference status does not belong to this project",
					},
					{ field: "afterStatusId" },
				);
		}
		const before = index >= 0 ? (others[index]?.position ?? null) : null;
		const after = others[index + 1]?.position ?? null;
		await tx
			.update(statuses)
			.set({ position: generateKeyBetween(before, after) })
			.where(eq(statuses.id, status.id));
		announce(tx, projectEvent("statuses", project, actor, ctx));
		return dtoOf(tx, project.id, status.id);
	});
}

export async function deleteStatus(
	ctx: Ctx,
	actor: Actor,
	statusId: string,
	input: { replacementStatusId: string },
): Promise<void> {
	await runTx(ctx, async (tx) => {
		const { status, project } = await loadStatusFor(
			ctx,
			actor,
			statusId,
			"project.manage",
			tx,
		);
		const replacementId = input?.replacementStatusId;
		const [replacement] =
			typeof replacementId === "string" && replacementId !== status.id
				? await tx
						.select()
						.from(statuses)
						.where(
							and(
								eq(statuses.id, replacementId),
								eq(statuses.projectId, project.id),
							),
						)
						.limit(1)
				: [];
		if (!replacement)
			throw new OcicatError(
				"validation",
				{
					es: "Elige otro estado del mismo proyecto para recibir las tareas",
					en: "Choose another status of the same project to receive the tasks",
				},
				{ field: "replacementStatusId" },
			);
		await assertCategoryKeepsAnother(tx, status);
		const now = ctx.now();
		// Every task of the status moves (soft-deleted ones too: the foreign key
		// covers them) and every one gets a history entry, so a restored task
		// explains why it sits in another status.
		const moved = await tx
			.select({ id: tasks.id, deletedAt: tasks.deletedAt })
			.from(tasks)
			.where(eq(tasks.statusId, status.id));
		await tx
			.update(tasks)
			.set({ statusId: replacement.id, updatedAt: now })
			.where(eq(tasks.statusId, status.id));
		await syncCompletedAt(
			tx,
			replacement.id,
			replacement.category as StatusCategory,
			now,
		);
		await releaseClaimsIfClosing(
			tx,
			moved.map((t) => t.id),
			replacement.category,
		);
		await recordTaskEvents(
			ctx,
			tx,
			actor,
			moved.map((t) => ({
				taskId: t.id,
				events: [statusEvent(status, replacement)],
			})),
		);
		await tx.delete(statuses).where(eq(statuses.id, status.id));
		announce(tx, projectEvent("statuses", project, actor, ctx));
		await announceFewTasks(
			tx,
			ctx,
			actor,
			moved.filter((t) => t.deletedAt === null).map((t) => t.id),
			"moved",
		);
	});
}
