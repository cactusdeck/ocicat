import {
	CalendarDate,
	FIELD_NUMBER_ABS_MAX,
	FIELD_TEXT_MAX,
	type FieldValue,
	type FieldValuesInput,
	PulsoError,
	type Text,
} from "@cactusdeck/pulso-shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Actor, Ctx } from "../ctx";
import { jsonRows } from "../db/dialect";
import {
	customFieldOptions,
	customFields,
	taskFieldValues,
} from "../db/schema";
import type { DbOrTx, Tx } from "../db/types";
import { assertAssignable } from "./assignable";
import type { EventInput } from "./events";
import type { ProjectRow } from "./projects";

type ValueRow = typeof taskFieldValues.$inferSelect;
type FieldKind = "text" | "number" | "date" | "select" | "person";

/** The one column of a stored value that holds it, by kind. */
export function valueOfRow(kind: string, row: ValueRow): FieldValue {
	switch (kind) {
		case "text":
			return row.textValue;
		case "number":
			return row.numberValue;
		case "date":
			return row.dateValue;
		case "select":
			return row.optionId;
		default:
			return row.userId;
	}
}

function columnsOf(
	kind: string,
	value: Exclude<FieldValue, null>,
): Partial<typeof taskFieldValues.$inferInsert> {
	const empty = {
		textValue: null,
		numberValue: null,
		dateValue: null,
		optionId: null,
		userId: null,
	};
	switch (kind) {
		case "text":
			return { ...empty, textValue: String(value) };
		case "number":
			return { ...empty, numberValue: Number(value) };
		case "date":
			return { ...empty, dateValue: String(value) };
		case "select":
			return { ...empty, optionId: String(value) };
		default:
			return { ...empty, userId: String(value) };
	}
}

/** Values of one task by field id; fields without a value are left out. */
export async function readFieldValues(
	db: DbOrTx,
	taskId: string,
): Promise<Record<string, FieldValue>> {
	const rows = await db
		.select({ row: taskFieldValues, kind: customFields.kind })
		.from(taskFieldValues)
		.innerJoin(customFields, eq(customFields.id, taskFieldValues.fieldId))
		.where(eq(taskFieldValues.taskId, taskId));
	const out: Record<string, FieldValue> = {};
	for (const { row, kind } of rows) {
		const v = valueOfRow(kind, row);
		if (v !== null) out[row.fieldId] = v;
	}
	return out;
}

/** Writes (or clears, with null) one value; no validation, no history. */
export async function writeFieldValue(
	ctx: Pick<Ctx, "now">,
	tx: Tx,
	taskId: string,
	fieldId: string,
	kind: string,
	value: FieldValue,
): Promise<void> {
	if (value === null) {
		await tx
			.delete(taskFieldValues)
			.where(
				and(
					eq(taskFieldValues.taskId, taskId),
					eq(taskFieldValues.fieldId, fieldId),
				),
			);
		return;
	}
	const cols = columnsOf(kind, value);
	const updatedAt = ctx.now();
	await tx
		.insert(taskFieldValues)
		.values({ taskId, fieldId, updatedAt, ...cols })
		.onConflictDoUpdate({
			target: [taskFieldValues.taskId, taskFieldValues.fieldId],
			set: { ...cols, updatedAt },
		});
}

/**
 * `writeFieldValue` for many values at once, inside the caller's transaction:
 * each (task, field) of `rows` is cleared and, unless its value is null,
 * written again with `updatedAt` now. Two statements for any number of rows
 * (the sets travel as one JSON parameter). No validation, no history.
 */
export async function writeFieldValuesSet(
	ctx: Pick<Ctx, "now">,
	tx: Tx,
	rows: { taskId: string; fieldId: string; kind: string; value: FieldValue }[],
): Promise<void> {
	if (rows.length === 0) return;
	const pairs = jsonRows(
		tx,
		"p",
		[
			{ name: "task_id", type: "text" },
			{ name: "field_id", type: "text" },
		],
		rows.map((r) => ({ task_id: r.taskId, field_id: r.fieldId })),
	);
	await tx
		.delete(taskFieldValues)
		.where(
			sql`(${taskFieldValues.taskId}, ${taskFieldValues.fieldId}) IN (SELECT p.task_id, p.field_id FROM ${pairs})`,
		);
	const updatedAt = ctx.now();
	const values = rows.flatMap((r) => {
		if (r.value === null) return [];
		const c = columnsOf(r.kind, r.value);
		return [
			{
				task_id: r.taskId,
				field_id: r.fieldId,
				text_value: c.textValue ?? null,
				number_value: c.numberValue ?? null,
				date_value: c.dateValue ?? null,
				option_id: c.optionId ?? null,
				user_id: c.userId ?? null,
				updated_at: updatedAt,
			},
		];
	});
	if (values.length === 0) return;
	const v = jsonRows(
		tx,
		"v",
		[
			{ name: "task_id", type: "text" },
			{ name: "field_id", type: "text" },
			{ name: "text_value", type: "text" },
			{ name: "number_value", type: "real" },
			{ name: "date_value", type: "text" },
			{ name: "option_id", type: "text" },
			{ name: "user_id", type: "text" },
			{ name: "updated_at", type: "int" },
		],
		values,
	);
	// Columns in the table's order (drizzle names them all).
	await tx
		.insert(taskFieldValues)
		.select(
			sql`SELECT v.task_id, v.field_id, v.text_value, v.number_value, v.date_value, v.option_id, v.user_id, v.updated_at FROM ${v}`,
		);
}

const invalid = (
	key: string,
	message: Text,
	extra: Record<string, unknown> = {},
) => new PulsoError("validation", message, { field: key, ...extra });

export interface PlannedFieldValue {
	def: typeof customFields.$inferSelect;
	/** Normalized: text trimmed, an empty text is null. */
	value: FieldValue;
}

/**
 * Validates `values` against the fields of `project` and returns each one
 * normalized, writing nothing. `field` names the argument in rejections
 * (`fields.<fieldId>`).
 */
export async function planFieldValues(
	ctx: Ctx,
	tx: DbOrTx,
	project: ProjectRow,
	values: FieldValuesInput,
	field = "fields",
): Promise<PlannedFieldValue[]> {
	const ids = Object.keys(values);
	if (ids.length === 0) return [];
	const defs = await tx
		.select()
		.from(customFields)
		.where(inArray(customFields.id, ids));
	const byId = new Map(defs.map((d) => [d.id, d]));
	const inProject = await tx
		.select({ id: customFields.id, name: customFields.name })
		.from(customFields)
		.where(eq(customFields.projectId, project.id));
	const validFields = inProject.map((f) => ({ id: f.id, name: f.name }));

	const planned: PlannedFieldValue[] = [];
	for (const id of ids) {
		const key = `${field}.${id}`;
		const def = byId.get(id);
		if (!def || def.projectId !== project.id)
			throw invalid(
				key,
				{
					es: "Ese campo no pertenece a este proyecto",
					en: "That field does not belong to this project",
				},
				{
					valid: validFields,
				},
			);
		const raw = values[id] ?? null;
		let value: FieldValue = raw;
		const kind = def.kind as FieldKind;
		if (raw !== null) {
			switch (kind) {
				case "text": {
					if (typeof raw !== "string")
						throw invalid(key, {
							es: "Este campo es de texto",
							en: "This is a text field",
						});
					const t = raw.trim();
					if (t.length > FIELD_TEXT_MAX)
						throw invalid(key, {
							es: `El texto admite como máximo ${FIELD_TEXT_MAX} caracteres`,
							en: `The text can have at most ${FIELD_TEXT_MAX} characters`,
						});
					value = t === "" ? null : t;
					break;
				}
				case "number":
					if (
						typeof raw !== "number" ||
						!Number.isFinite(raw) ||
						Math.abs(raw) > FIELD_NUMBER_ABS_MAX
					)
						throw invalid(key, {
							es: "Este campo es un número finito (hasta 1e12 en valor absoluto)",
							en: "This field takes a finite number (up to 1e12 in absolute value)",
						});
					break;
				case "date":
					if (typeof raw !== "string" || !CalendarDate.safeParse(raw).success)
						throw invalid(key, {
							es: "Este campo es una fecha real AAAA-MM-DD",
							en: "This field takes a real date, YYYY-MM-DD",
						});
					break;
				case "select": {
					const options = await tx
						.select({
							id: customFieldOptions.id,
							name: customFieldOptions.name,
						})
						.from(customFieldOptions)
						.where(eq(customFieldOptions.fieldId, def.id));
					if (typeof raw !== "string" || !options.some((o) => o.id === raw))
						throw invalid(
							key,
							{
								es: "Esa opción no pertenece a este campo",
								en: "That option does not belong to this field",
							},
							{
								valid: options,
							},
						);
					break;
				}
				case "person":
					if (typeof raw !== "string")
						throw invalid(key, {
							es: "Este campo es una persona (su id)",
							en: "This field takes a person (their id)",
						});
					await assertAssignable(ctx, tx, project, [raw], key);
					break;
			}
		}
		planned.push({ def, value });
	}
	return planned;
}

/**
 * Validates `values` against the fields of the task's project, writes them
 * and returns one `field` event per value that changed. Nothing is written
 * unless every value is valid. Callers run it inside their transaction.
 */
export async function applyFieldValues(
	ctx: Ctx,
	tx: Tx,
	_actor: Actor,
	task: { id: string; projectId: string },
	project: ProjectRow,
	values: FieldValuesInput,
	field = "fields",
): Promise<EventInput[]> {
	const planned = await planFieldValues(ctx, tx, project, values, field);
	if (planned.length === 0) return [];
	const current = await tx
		.select()
		.from(taskFieldValues)
		.where(
			and(
				eq(taskFieldValues.taskId, task.id),
				inArray(
					taskFieldValues.fieldId,
					planned.map((p) => p.def.id),
				),
			),
		);
	const currentOf = new Map(current.map((r) => [r.fieldId, r]));
	const events: EventInput[] = [];
	for (const { def, value } of planned) {
		const row = currentOf.get(def.id);
		const from = row ? valueOfRow(def.kind, row) : null;
		if (from === value) continue;
		await writeFieldValue(ctx, tx, task.id, def.id, def.kind, value);
		events.push({
			kind: "field",
			data: {
				fieldId: def.id,
				name: def.name,
				kind: def.kind,
				from,
				to: value,
			},
		});
	}
	return events;
}
