import {
	type CreateTaskInput,
	type CreateTemplateInput,
	CreateTemplateInput as CreateTemplateInputSchema,
	type FieldValuesInput,
	MAX_TEMPLATES,
	normalizeSearch,
	PulsoError,
	type TemplateBody,
	TemplateBody as TemplateBodySchema,
	type TemplateDropped,
	type TemplateDTO,
	type UpdateTemplateInput,
	UpdateTemplateInput as UpdateTemplateInputSchema,
} from "@cactusdeck/pulso-shared";
import { and, asc, count, eq, inArray } from "drizzle-orm";
import type { Action, Actor, Ctx } from "../ctx";
import { isUniqueViolation } from "../db/errors";
import { labels, taskTemplates } from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import {
	assertAssignable,
	assertLabelsInWorkspace,
	unassignable,
} from "./assignable";
import { loadFieldDTOs } from "./customFields";
import { planFieldValues } from "./fieldValues";
import { loadProjectFor, type ProjectRow } from "./projects";
import { announce, projectEvent } from "./realtime";
import { parseInput } from "./validate";

export { MAX_TEMPLATE_SUBTASKS, MAX_TEMPLATES } from "@cactusdeck/pulso-shared";

type TemplateRow = typeof taskTemplates.$inferSelect;

const templateNotFound = () =>
	new PulsoError("not_found", {
		es: "No encontramos esa plantilla",
		en: "We could not find that template",
	});

/** Loads a template and checks `action` on its project; hidden ones are `not_found`. */
async function loadTemplateFor(
	ctx: Ctx,
	actor: Actor,
	templateId: string,
	action: Action,
	db: DbOrTx,
) {
	const [row] = await db
		.select()
		.from(taskTemplates)
		.where(eq(taskTemplates.id, templateId))
		.limit(1);
	if (!row) throw templateNotFound();
	try {
		const project = await loadProjectFor(ctx, actor, row.projectId, action, db);
		return { row, project };
	} catch (e) {
		if (e instanceof PulsoError && e.code === "not_found")
			throw templateNotFound();
		throw e;
	}
}

/**
 * Removes from `body` what no longer exists or is no longer valid (labels,
 * people, fields, options) and lists it. Field values go through the same
 * validation as a task's, one at a time.
 */
async function sanitize(
	ctx: Ctx,
	db: DbOrTx,
	project: ProjectRow,
	body: TemplateBody,
): Promise<{ body: TemplateBody; dropped: TemplateDropped[] }> {
	const dropped = new Map<string, TemplateDropped>();
	const drop = (kind: TemplateDropped["kind"], id: string) =>
		dropped.set(`${kind}:${id}`, { kind, id });

	const labelIds = [...new Set(body.labelIds)];
	const live =
		labelIds.length === 0
			? []
			: await db
					.select({ id: labels.id })
					.from(labels)
					.where(
						and(
							eq(labels.workspaceId, project.workspaceId),
							inArray(labels.id, labelIds),
						),
					);
	const liveLabels = new Set(live.map((l) => l.id));
	for (const id of labelIds) if (!liveLabels.has(id)) drop("label", id);

	const assigneeIds = [...new Set(body.assigneeIds)];
	const badPeople = new Set(await unassignable(ctx, db, project, assigneeIds));
	for (const id of badPeople) drop("person", id);

	const defs = new Map(
		(await loadFieldDTOs(db, project.id)).map((f) => [f.id, f]),
	);
	const fields: FieldValuesInput = {};
	for (const [fieldId, value] of Object.entries(body.fields)) {
		const def = defs.get(fieldId);
		if (!def) {
			drop("field", fieldId);
			continue;
		}
		try {
			const [planned] = await planFieldValues(ctx, db, project, {
				[fieldId]: value,
			});
			if (planned && planned.value !== null) fields[fieldId] = planned.value;
		} catch (e) {
			if (!(e instanceof PulsoError) || e.code !== "validation") throw e;
			if (def.kind === "select" && typeof value === "string")
				drop("option", value);
			else if (def.kind === "person" && typeof value === "string")
				drop("person", value);
			else drop("field", fieldId);
		}
	}

	return {
		body: {
			...body,
			labelIds: labelIds.filter((id) => liveLabels.has(id)),
			assigneeIds: assigneeIds.filter((id) => !badPeople.has(id)),
			fields,
		},
		dropped: [...dropped.values()],
	};
}

async function toDTO(
	ctx: Ctx,
	db: DbOrTx,
	project: ProjectRow,
	row: TemplateRow,
): Promise<TemplateDTO> {
	const stored = TemplateBodySchema.parse(JSON.parse(row.body));
	const { body, dropped } = await sanitize(ctx, db, project, stored);
	return {
		id: row.id,
		projectId: row.projectId,
		name: row.name,
		body,
		dropped,
		createdBy: row.createdBy,
		updatedAt: row.updatedAt,
	};
}

/**
 * Checks every reference of `body` against the project and returns it ready
 * to store (duplicates removed, field values normalized, empty ones left out).
 */
async function validateBody(
	ctx: Ctx,
	db: DbOrTx,
	project: ProjectRow,
	body: TemplateBody,
): Promise<TemplateBody> {
	const labelIds = [...new Set(body.labelIds)];
	const assigneeIds = [...new Set(body.assigneeIds)];
	await assertLabelsInWorkspace(
		db,
		project.workspaceId,
		labelIds,
		"body.labelIds",
	);
	await assertAssignable(ctx, db, project, assigneeIds, "body.assigneeIds");
	const fields: FieldValuesInput = {};
	for (const p of await planFieldValues(
		ctx,
		db,
		project,
		body.fields,
		"body.fields",
	))
		if (p.value !== null) fields[p.def.id] = p.value;
	return { ...body, labelIds, assigneeIds, fields };
}

async function assertNameFree(
	db: DbOrTx,
	projectId: string,
	name: string,
	exceptId?: string,
) {
	const rows = await db
		.select({ id: taskTemplates.id })
		.from(taskTemplates)
		.where(
			and(
				eq(taskTemplates.projectId, projectId),
				eq(taskTemplates.searchName, normalizeSearch(name)),
			),
		);
	if (rows.some((r) => r.id !== exceptId)) throw nameTaken();
}

const nameTaken = () =>
	new PulsoError(
		"conflict",
		{
			es: "Ya existe una plantilla con ese nombre",
			en: "A template with that name already exists",
		},
		{
			field: "name",
		},
	);

export async function listTemplates(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
): Promise<TemplateDTO[]> {
	const project = await loadProjectFor(ctx, actor, projectId, "project.read");
	const rows = await ctx.db
		.select()
		.from(taskTemplates)
		.where(eq(taskTemplates.projectId, project.id))
		.orderBy(asc(taskTemplates.searchName), asc(taskTemplates.id));
	const out: TemplateDTO[] = [];
	for (const row of rows) out.push(await toDTO(ctx, ctx.db, project, row));
	return out;
}

export async function getTemplate(
	ctx: Ctx,
	actor: Actor,
	templateId: string,
): Promise<TemplateDTO> {
	const { row, project } = await loadTemplateFor(
		ctx,
		actor,
		templateId,
		"project.read",
		ctx.db,
	);
	return toDTO(ctx, ctx.db, project, row);
}

export async function createTemplate(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
	input: CreateTemplateInput,
): Promise<TemplateDTO> {
	const data = parseInput(CreateTemplateInputSchema, input);
	return runTx(ctx, async (tx) => {
		const project = await loadProjectFor(
			ctx,
			actor,
			projectId,
			"project.write",
			tx,
		);
		const [total] = await tx
			.select({ n: count() })
			.from(taskTemplates)
			.where(eq(taskTemplates.projectId, project.id));
		if ((total?.n ?? 0) >= MAX_TEMPLATES)
			throw new PulsoError(
				"validation",
				{
					es: `Un proyecto admite como máximo ${MAX_TEMPLATES} plantillas`,
					en: `A project can have at most ${MAX_TEMPLATES} templates`,
				},
				{ limit: MAX_TEMPLATES },
			);
		await assertNameFree(tx, project.id, data.name);
		const body = await validateBody(ctx, tx, project, data.body);
		const now = ctx.now();
		const row = {
			id: ctx.newId(),
			projectId: project.id,
			name: data.name,
			searchName: normalizeSearch(data.name),
			body: JSON.stringify(body),
			createdBy: actor.kind === "user" ? actor.userId : null,
			createdAt: now,
			updatedAt: now,
		} satisfies typeof taskTemplates.$inferInsert;
		try {
			await tx.insert(taskTemplates).values(row);
		} catch (e) {
			if (isUniqueViolation(e)) throw nameTaken();
			throw e;
		}
		announce(tx, projectEvent("templates", project, actor, ctx));
		return toDTO(ctx, tx, project, row);
	});
}

export async function updateTemplate(
	ctx: Ctx,
	actor: Actor,
	templateId: string,
	input: UpdateTemplateInput,
): Promise<TemplateDTO> {
	const data = parseInput(UpdateTemplateInputSchema, input);
	return runTx(ctx, async (tx) => {
		const { row, project } = await loadTemplateFor(
			ctx,
			actor,
			templateId,
			"project.write",
			tx,
		);
		const set: Partial<typeof taskTemplates.$inferInsert> = {
			updatedAt: ctx.now(),
		};
		if (data.name !== undefined) {
			await assertNameFree(tx, project.id, data.name, row.id);
			set.name = data.name;
			set.searchName = normalizeSearch(data.name);
		}
		if (data.body !== undefined)
			set.body = JSON.stringify(
				await validateBody(ctx, tx, project, data.body),
			);
		try {
			await tx
				.update(taskTemplates)
				.set(set)
				.where(eq(taskTemplates.id, row.id));
		} catch (e) {
			if (isUniqueViolation(e)) throw nameTaken();
			throw e;
		}
		announce(tx, projectEvent("templates", project, actor, ctx));
		return toDTO(ctx, tx, project, { ...row, ...set });
	});
}

export async function deleteTemplate(
	ctx: Ctx,
	actor: Actor,
	templateId: string,
): Promise<void> {
	await runTx(ctx, async (tx) => {
		const { row, project } = await loadTemplateFor(
			ctx,
			actor,
			templateId,
			"project.write",
			tx,
		);
		await tx.delete(taskTemplates).where(eq(taskTemplates.id, row.id));
		announce(tx, projectEvent("templates", project, actor, ctx));
	});
}

/**
 * Subtask titles of a template of `projectId`, for `createTask`. A template of
 * another project (or a missing one) is a `validation` error naming `templateId`.
 */
export async function templateSubtaskTitles(
	db: DbOrTx,
	projectId: string,
	templateId: string,
): Promise<string[]> {
	const [row] = await db
		.select({ projectId: taskTemplates.projectId, body: taskTemplates.body })
		.from(taskTemplates)
		.where(eq(taskTemplates.id, templateId))
		.limit(1);
	if (!row || row.projectId !== projectId)
		throw new PulsoError(
			"validation",
			{
				es: "Esa plantilla no existe en este proyecto",
				en: "That template does not exist in this project",
			},
			{ field: "templateId" },
		);
	const { subtasks } = JSON.parse(row.body) as { subtasks?: unknown };
	return Array.isArray(subtasks)
		? subtasks.filter((t): t is string => typeof t === "string")
		: [];
}

/**
 * The template as default values for a new task (the MCP spreads explicit
 * arguments after it, so they win). `templateId` is included so the server
 * adds the template's subtasks. An empty title is left out.
 */
export function templateDefaults(t: TemplateDTO): Partial<CreateTaskInput> {
	const { title, ...rest } = t.body;
	const { subtasks: _subtasks, ...values } = rest;
	return {
		...values,
		...(title === "" ? {} : { title }),
		templateId: t.id,
	};
}
