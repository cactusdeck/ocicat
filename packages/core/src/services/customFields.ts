import {
	type CreateCustomFieldInput,
	CreateCustomFieldInput as CreateCustomFieldInputSchema,
	type CustomFieldDTO,
	generateKeyBetween,
	MAX_CUSTOM_FIELDS,
	MAX_FIELD_OPTIONS,
	type MoveCustomFieldInput,
	MoveCustomFieldInput as MoveCustomFieldInputSchema,
	normalizeSearch,
	OcicatError,
	type UpdateCustomFieldInput,
	UpdateCustomFieldInput as UpdateCustomFieldInputSchema,
} from "@ocicat/shared";
import { and, asc, count, eq, inArray, isNull, ne } from "drizzle-orm";
import type { Action, Actor, Ctx } from "../ctx";
import {
	customFieldOptions,
	customFields,
	taskFieldValues,
	tasks,
} from "../db/schema";
import { runTx } from "../db/tx";
import type { DbOrTx } from "../db/types";
import { loadProjectFor } from "./projects";
import { announce, projectEvent } from "./realtime";
import { parseInput } from "./validate";

export type CustomFieldRow = typeof customFields.$inferSelect;

const fieldNotFound = () =>
	new OcicatError("not_found", {
		es: "No encontramos ese campo",
		en: "We could not find that field",
	});

/** Loads a field and checks `action` on its project; hidden ones are `not_found`. */
export async function loadFieldFor(
	ctx: Ctx,
	actor: Actor,
	fieldId: string,
	action: Action,
	db: DbOrTx,
) {
	const [field] = await db
		.select()
		.from(customFields)
		.where(eq(customFields.id, fieldId))
		.limit(1);
	if (!field) throw fieldNotFound();
	try {
		const project = await loadProjectFor(
			ctx,
			actor,
			field.projectId,
			action,
			db,
		);
		return { field, project };
	} catch (e) {
		if (e instanceof OcicatError && e.code === "not_found")
			throw fieldNotFound();
		throw e;
	}
}

/** The fields of a project in order, with their options. */
export async function loadFieldDTOs(
	db: DbOrTx,
	projectId: string,
): Promise<CustomFieldDTO[]> {
	const fields = await db
		.select()
		.from(customFields)
		.where(eq(customFields.projectId, projectId))
		.orderBy(asc(customFields.position), asc(customFields.id));
	if (fields.length === 0) return [];
	const options = await db
		.select()
		.from(customFieldOptions)
		.where(
			inArray(
				customFieldOptions.fieldId,
				fields.map((f) => f.id),
			),
		)
		.orderBy(asc(customFieldOptions.position), asc(customFieldOptions.id));
	return fields.map((f) => ({
		id: f.id,
		projectId: f.projectId,
		name: f.name,
		kind: f.kind as CustomFieldDTO["kind"],
		position: f.position,
		options: options
			.filter((o) => o.fieldId === f.id)
			.map((o) => ({
				id: o.id,
				name: o.name,
				color: o.color as CustomFieldDTO["options"][number]["color"],
			})),
	}));
}

async function dtoOf(db: DbOrTx, projectId: string, fieldId: string) {
	const found = (await loadFieldDTOs(db, projectId)).find(
		(f) => f.id === fieldId,
	);
	if (!found) throw fieldNotFound();
	return found;
}

async function assertNameFree(
	db: DbOrTx,
	projectId: string,
	name: string,
	exceptFieldId?: string,
) {
	const wanted = normalizeSearch(name);
	const rows = await db
		.select({ id: customFields.id })
		.from(customFields)
		.where(
			and(
				eq(customFields.projectId, projectId),
				eq(customFields.searchName, wanted),
				exceptFieldId ? ne(customFields.id, exceptFieldId) : undefined,
			),
		)
		.limit(1);
	if (rows.length > 0)
		throw new OcicatError(
			"conflict",
			{
				es: "Ya existe un campo con ese nombre",
				en: "A field with that name already exists",
			},
			{
				field: "name",
			},
		);
}

const duplicateOption = (field: string) =>
	new OcicatError(
		"conflict",
		{
			es: "Ya existe una opción con ese nombre",
			en: "An option with that name already exists",
		},
		{ field },
	);

/** Option names must differ (case and accents ignored) within one field. */
function assertDistinctNames(names: string[], field: string) {
	const seen = new Set<string>();
	for (const n of names) {
		const key = normalizeSearch(n);
		if (seen.has(key)) throw duplicateOption(field);
		seen.add(key);
	}
}

export async function listCustomFields(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
): Promise<CustomFieldDTO[]> {
	const project = await loadProjectFor(ctx, actor, projectId, "project.read");
	return loadFieldDTOs(ctx.db, project.id);
}

export async function createCustomField(
	ctx: Ctx,
	actor: Actor,
	projectId: string,
	input: CreateCustomFieldInput,
): Promise<CustomFieldDTO> {
	const data = parseInput(CreateCustomFieldInputSchema, input);
	return runTx(ctx, async (tx) => {
		const project = await loadProjectFor(
			ctx,
			actor,
			projectId,
			"project.manage",
			tx,
		);
		if (data.options !== undefined && data.kind !== "select")
			throw new OcicatError(
				"validation",
				{
					es: "Solo los campos de selección tienen opciones",
					en: "Only select fields have options",
				},
				{ field: "options" },
			);
		const existing = await tx
			.select({ position: customFields.position })
			.from(customFields)
			.where(eq(customFields.projectId, project.id))
			.orderBy(asc(customFields.position));
		if (existing.length >= MAX_CUSTOM_FIELDS)
			throw new OcicatError(
				"validation",
				{
					es: `Un proyecto admite como máximo ${MAX_CUSTOM_FIELDS} campos personalizados`,
					en: `A project can have at most ${MAX_CUSTOM_FIELDS} custom fields`,
				},
				{ limit: MAX_CUSTOM_FIELDS },
			);
		await assertNameFree(tx, project.id, data.name);
		const options = data.options ?? [];
		assertDistinctNames(
			options.map((o) => o.name),
			"options",
		);
		const id = ctx.newId();
		await tx.insert(customFields).values({
			id,
			projectId: project.id,
			name: data.name,
			searchName: normalizeSearch(data.name),
			kind: data.kind,
			position: generateKeyBetween(existing.at(-1)?.position ?? null, null),
			createdAt: ctx.now(),
		});
		let last: string | null = null;
		for (const o of options) {
			last = generateKeyBetween(last, null);
			await tx.insert(customFieldOptions).values({
				id: ctx.newId(),
				fieldId: id,
				name: o.name,
				color: o.color ?? "gray",
				position: last,
			});
		}
		announce(tx, projectEvent("fields", project, actor, ctx));
		return dtoOf(tx, project.id, id);
	});
}

export async function updateCustomField(
	ctx: Ctx,
	actor: Actor,
	fieldId: string,
	input: UpdateCustomFieldInput,
): Promise<CustomFieldDTO> {
	const data = parseInput(UpdateCustomFieldInputSchema, input);
	return runTx(ctx, async (tx) => {
		const { field, project } = await loadFieldFor(
			ctx,
			actor,
			fieldId,
			"project.manage",
			tx,
		);
		const touchesOptions =
			data.addOptions !== undefined ||
			data.updateOptions !== undefined ||
			data.removeOptionIds !== undefined;
		if (touchesOptions && field.kind !== "select")
			throw new OcicatError(
				"validation",
				{
					es: "Solo los campos de selección tienen opciones",
					en: "Only select fields have options",
				},
				{ field: "addOptions" },
			);
		if (data.name !== undefined) {
			await assertNameFree(tx, project.id, data.name, field.id);
			await tx
				.update(customFields)
				.set({ name: data.name, searchName: normalizeSearch(data.name) })
				.where(eq(customFields.id, field.id));
		}
		if (touchesOptions) {
			const current = await tx
				.select()
				.from(customFieldOptions)
				.where(eq(customFieldOptions.fieldId, field.id))
				.orderBy(asc(customFieldOptions.position));
			const byId = new Map(current.map((o) => [o.id, o]));
			const unknown = (id: string, name: string) =>
				new OcicatError(
					"validation",
					{
						es: "Esa opción no pertenece a este campo",
						en: "That option does not belong to this field",
					},
					{
						field: name,
						invalid: id,
						valid: current.map((o) => ({ id: o.id, name: o.name })),
					},
				);
			for (const u of data.updateOptions ?? [])
				if (!byId.has(u.id)) throw unknown(u.id, "updateOptions");
			for (const id of data.removeOptionIds ?? [])
				if (!byId.has(id)) throw unknown(id, "removeOptionIds");
			const removed = new Set(data.removeOptionIds ?? []);
			const renamed = new Map(
				(data.updateOptions ?? []).flatMap((u) =>
					u.name !== undefined ? [[u.id, u.name] as const] : [],
				),
			);
			const finalNames = [
				...current
					.filter((o) => !removed.has(o.id))
					.map((o) => renamed.get(o.id) ?? o.name),
				...(data.addOptions ?? []).map((o) => o.name),
			];
			if (finalNames.length > MAX_FIELD_OPTIONS)
				throw new OcicatError(
					"validation",
					{
						es: `Un campo admite como máximo ${MAX_FIELD_OPTIONS} opciones`,
						en: `A field can have at most ${MAX_FIELD_OPTIONS} options`,
					},
					{ limit: MAX_FIELD_OPTIONS, field: "addOptions" },
				);
			assertDistinctNames(finalNames, "addOptions");
			for (const u of data.updateOptions ?? []) {
				const set: Partial<typeof customFieldOptions.$inferInsert> = {};
				if (u.name !== undefined) set.name = u.name;
				if (u.color !== undefined) set.color = u.color;
				if (Object.keys(set).length > 0)
					await tx
						.update(customFieldOptions)
						.set(set)
						.where(eq(customFieldOptions.id, u.id));
			}
			if (removed.size > 0) {
				const ids = [...removed];
				// The values go with the option (stated here, not left to the foreign key).
				await tx
					.delete(taskFieldValues)
					.where(inArray(taskFieldValues.optionId, ids));
				await tx
					.delete(customFieldOptions)
					.where(inArray(customFieldOptions.id, ids));
			}
			let last =
				current.filter((o) => !removed.has(o.id)).at(-1)?.position ?? null;
			for (const o of data.addOptions ?? []) {
				last = generateKeyBetween(last, null);
				await tx.insert(customFieldOptions).values({
					id: ctx.newId(),
					fieldId: field.id,
					name: o.name,
					color: o.color ?? "gray",
					position: last,
				});
			}
		}
		announce(tx, projectEvent("fields", project, actor, ctx));
		return dtoOf(tx, project.id, field.id);
	});
}

export async function moveCustomField(
	ctx: Ctx,
	actor: Actor,
	fieldId: string,
	input: MoveCustomFieldInput,
): Promise<CustomFieldDTO> {
	const data = parseInput(MoveCustomFieldInputSchema, input);
	return runTx(ctx, async (tx) => {
		const { field, project } = await loadFieldFor(
			ctx,
			actor,
			fieldId,
			"project.manage",
			tx,
		);
		const others = await tx
			.select({ id: customFields.id, position: customFields.position })
			.from(customFields)
			.where(
				and(
					eq(customFields.projectId, project.id),
					ne(customFields.id, field.id),
				),
			)
			.orderBy(asc(customFields.position));
		let index = -1;
		if (data.afterFieldId !== null) {
			if (data.afterFieldId === field.id)
				return dtoOf(tx, project.id, field.id);
			index = others.findIndex((o) => o.id === data.afterFieldId);
			if (index < 0)
				throw new OcicatError(
					"validation",
					{
						es: "El campo de referencia no pertenece a este proyecto",
						en: "The reference field does not belong to this project",
					},
					{ field: "afterFieldId" },
				);
		}
		const before = index >= 0 ? (others[index]?.position ?? null) : null;
		const after = others[index + 1]?.position ?? null;
		await tx
			.update(customFields)
			.set({ position: generateKeyBetween(before, after) })
			.where(eq(customFields.id, field.id));
		announce(tx, projectEvent("fields", project, actor, ctx));
		return dtoOf(tx, project.id, field.id);
	});
}

export async function deleteCustomField(
	ctx: Ctx,
	actor: Actor,
	fieldId: string,
): Promise<void> {
	await runTx(ctx, async (tx) => {
		const { field, project } = await loadFieldFor(
			ctx,
			actor,
			fieldId,
			"project.manage",
			tx,
		);
		await tx
			.delete(taskFieldValues)
			.where(eq(taskFieldValues.fieldId, field.id));
		await tx
			.delete(customFieldOptions)
			.where(eq(customFieldOptions.fieldId, field.id));
		await tx.delete(customFields).where(eq(customFields.id, field.id));
		announce(tx, projectEvent("fields", project, actor, ctx));
	});
}

/**
 * Live tasks with a value for the field (or for one option of it): what
 * deleting it would erase, so the confirmation can say how many.
 */
export async function countFieldUsage(
	ctx: Ctx,
	actor: Actor,
	fieldId: string,
	optionId?: string,
): Promise<number> {
	const { field } = await loadFieldFor(
		ctx,
		actor,
		fieldId,
		"project.manage",
		ctx.db,
	);
	const [row] = await ctx.db
		.select({ n: count() })
		.from(taskFieldValues)
		.innerJoin(tasks, eq(tasks.id, taskFieldValues.taskId))
		.where(
			and(
				eq(taskFieldValues.fieldId, field.id),
				isNull(tasks.deletedAt),
				optionId === undefined
					? undefined
					: eq(taskFieldValues.optionId, optionId),
			),
		);
	return row?.n ?? 0;
}
