import { z } from "zod";
import { ColorName } from "../palette";
import { trimmed } from "./common";

export const CUSTOM_FIELD_KINDS = [
	"text",
	"number",
	"date",
	"select",
	"person",
] as const;
export const CustomFieldKind = z.enum(CUSTOM_FIELD_KINDS);
export type CustomFieldKind = z.infer<typeof CustomFieldKind>;

export const MAX_CUSTOM_FIELDS = 20;
export const MAX_FIELD_OPTIONS = 50;
export const FIELD_TEXT_MAX = 500;
export const FIELD_NUMBER_ABS_MAX = 1e12;

export const CustomFieldName = trimmed(1, 50);
export const FieldOptionName = trimmed(1, 50);

const OptionInput = z.object({
	name: FieldOptionName,
	color: ColorName.optional(),
});

export const CreateCustomFieldInput = z.object({
	name: CustomFieldName,
	kind: CustomFieldKind,
	/** Only for `select`. */
	options: z.array(OptionInput).max(MAX_FIELD_OPTIONS).optional(),
});
export type CreateCustomFieldInput = z.infer<typeof CreateCustomFieldInput>;

export const UpdateCustomFieldInput = z
	.object({
		name: CustomFieldName.optional(),
		addOptions: z.array(OptionInput).max(MAX_FIELD_OPTIONS).optional(),
		updateOptions: z
			.array(
				z.object({
					id: z.string(),
					name: FieldOptionName.optional(),
					color: ColorName.optional(),
				}),
			)
			.max(MAX_FIELD_OPTIONS)
			.optional(),
		removeOptionIds: z.array(z.string()).max(MAX_FIELD_OPTIONS).optional(),
	})
	.refine((v) => Object.values(v).some((x) => x !== undefined), {
		message: "Nothing to update",
	});
export type UpdateCustomFieldInput = z.infer<typeof UpdateCustomFieldInput>;

export const MoveCustomFieldInput = z.object({
	afterFieldId: z.string().nullable(),
});
export type MoveCustomFieldInput = z.infer<typeof MoveCustomFieldInput>;

export const CustomFieldOptionDTO = z.object({
	id: z.string(),
	name: z.string(),
	color: ColorName,
});
export type CustomFieldOptionDTO = z.infer<typeof CustomFieldOptionDTO>;

export const CustomFieldDTO = z.object({
	id: z.string(),
	projectId: z.string(),
	name: z.string(),
	kind: CustomFieldKind,
	position: z.string(),
	/** Only for `select`; empty otherwise. */
	options: z.array(CustomFieldOptionDTO),
});
export type CustomFieldDTO = z.infer<typeof CustomFieldDTO>;

/** Text, number, date `YYYY-MM-DD`, option id or person id; null clears. */
export const FieldValue = z.union([
	z.string().max(FIELD_TEXT_MAX),
	z.number().min(-FIELD_NUMBER_ABS_MAX).max(FIELD_NUMBER_ABS_MAX),
	z.null(),
]);
export type FieldValue = z.infer<typeof FieldValue>;

export const MAX_FIELD_VALUES_PER_CALL = 20;

/** Field id -> value; at most 20 keys. */
export const FieldValuesInput = z
	.record(z.string(), FieldValue)
	.refine((v) => Object.keys(v).length <= MAX_FIELD_VALUES_PER_CALL, {
		message: `At most ${MAX_FIELD_VALUES_PER_CALL} fields per call`,
	});
export type FieldValuesInput = z.infer<typeof FieldValuesInput>;
