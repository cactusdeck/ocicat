import {
	type CreateLabelInput,
	CreateLabelInput as CreateLabelInputSchema,
	type LabelDTO,
	PulsoError,
	type UpdateLabelInput,
	UpdateLabelInput as UpdateLabelInputSchema,
} from "@cactusdeck/pulso-shared";
import { eq } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { labels, taskLabels } from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { assertCan } from "../policy";
import { recordAdminEvent } from "./adminEvents";
import { labelRemovedEvent, recordTaskEvents } from "./events";
import { announce, announceFewTasks, groupEvent } from "./realtime";
import { parseInput } from "./validate";
import { resolveWorkspace } from "./workspaces";

const labelNotFound = () =>
	new PulsoError("not_found", {
		es: "No encontramos esa etiqueta",
		en: "We could not find that label",
	});

const normalizeName = (name: string) => name.trim().toLowerCase();

export function toLabelDTO(row: typeof labels.$inferSelect): LabelDTO {
	return {
		id: row.id,
		workspaceId: row.workspaceId,
		name: row.name,
		color: row.color as LabelDTO["color"],
	};
}

async function assertNameFree(
	db: DbOrTx,
	workspaceId: string,
	name: string,
	exceptLabelId?: string,
) {
	const rows = await db
		.select({ id: labels.id, name: labels.name })
		.from(labels)
		.where(eq(labels.workspaceId, workspaceId));
	const wanted = normalizeName(name);
	if (
		rows.some((r) => r.id !== exceptLabelId && normalizeName(r.name) === wanted)
	)
		throw new PulsoError(
			"conflict",
			{
				es: "Ya existe una etiqueta con ese nombre",
				en: "A label with that name already exists",
			},
			{
				field: "name",
			},
		);
}

/** Loads a label and checks `label.manage` on its workspace; hidden ones are `not_found`. */
async function loadLabelForManage(
	ctx: Ctx,
	actor: Actor,
	labelId: string,
	db: DbOrTx,
) {
	const [label] = await db
		.select()
		.from(labels)
		.where(eq(labels.id, labelId))
		.limit(1);
	if (!label) throw labelNotFound();
	try {
		await assertCan(
			ctx,
			actor,
			"label.manage",
			{ type: "workspace", workspaceId: label.workspaceId },
			db,
		);
	} catch (e) {
		if (e instanceof PulsoError && e.code === "not_found")
			throw labelNotFound();
		throw e;
	}
	return label;
}

export async function listLabels(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
): Promise<LabelDTO[]> {
	const ws = await resolveWorkspace(ctx.db, wsRef);
	await assertCan(ctx, actor, "workspace.read", {
		type: "workspace",
		workspaceId: ws.id,
	});
	const rows = await ctx.db
		.select()
		.from(labels)
		.where(eq(labels.workspaceId, ws.id));
	return rows
		.sort(
			(a, b) =>
				a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
				a.id.localeCompare(b.id),
		)
		.map(toLabelDTO);
}

export async function createLabel(
	ctx: Ctx,
	actor: Actor,
	wsRef: string,
	input: CreateLabelInput,
): Promise<LabelDTO> {
	const data = parseInput(CreateLabelInputSchema, input);
	return runTx(ctx, async (tx) => {
		const ws = await resolveWorkspace(tx, wsRef);
		await assertCan(
			ctx,
			actor,
			"label.manage",
			{ type: "workspace", workspaceId: ws.id },
			tx,
		);
		await assertNameFree(tx, ws.id, data.name);
		const row = {
			id: ctx.newId(),
			workspaceId: ws.id,
			name: data.name,
			color: data.color,
			createdAt: ctx.now(),
		} satisfies typeof labels.$inferInsert;
		await tx.insert(labels).values(row);
		announce(tx, groupEvent("labels", ws.id, null, actor, ctx));
		await recordAdminEvent(ctx, tx, actor, {
			kind: "label.changed",
			workspaceId: ws.id,
			projectId: null,
			targetId: row.id,
			data: { change: "created", name: row.name },
		});
		return toLabelDTO(row);
	});
}

export async function updateLabel(
	ctx: Ctx,
	actor: Actor,
	labelId: string,
	input: UpdateLabelInput,
): Promise<LabelDTO> {
	const data = parseInput(UpdateLabelInputSchema, input);
	return runTx(ctx, async (tx) => {
		const label = await loadLabelForManage(ctx, actor, labelId, tx);
		if (data.name !== undefined)
			await assertNameFree(tx, label.workspaceId, data.name, label.id);
		const changes: Partial<typeof labels.$inferInsert> = {};
		if (data.name !== undefined) changes.name = data.name;
		if (data.color !== undefined) changes.color = data.color;
		await tx.update(labels).set(changes).where(eq(labels.id, label.id));
		announce(tx, groupEvent("labels", label.workspaceId, null, actor, ctx));
		await recordAdminEvent(ctx, tx, actor, {
			kind: "label.changed",
			workspaceId: label.workspaceId,
			projectId: null,
			targetId: label.id,
			data: { change: "updated", name: changes.name ?? label.name },
		});
		return toLabelDTO({ ...label, ...changes });
	});
}

export async function deleteLabel(
	ctx: Ctx,
	actor: Actor,
	labelId: string,
): Promise<void> {
	await runTx(ctx, async (tx) => {
		const label = await loadLabelForManage(ctx, actor, labelId, tx);
		// The link goes for every task, and so does the history entry (soft-deleted
		// tasks too, so a restored one explains its labels).
		const linked = await tx
			.select({ taskId: taskLabels.taskId })
			.from(taskLabels)
			.where(eq(taskLabels.labelId, label.id));
		await recordTaskEvents(
			ctx,
			tx,
			actor,
			linked.map((t) => ({
				taskId: t.taskId,
				events: [labelRemovedEvent(label)],
			})),
		);
		await tx.delete(labels).where(eq(labels.id, label.id));
		announce(tx, groupEvent("labels", label.workspaceId, null, actor, ctx));
		await recordAdminEvent(ctx, tx, actor, {
			kind: "label.changed",
			workspaceId: label.workspaceId,
			projectId: null,
			targetId: label.id,
			data: { change: "deleted", name: label.name },
		});
		await announceFewTasks(
			tx,
			ctx,
			actor,
			linked.map((t) => t.taskId),
			"updated",
		);
	});
}
