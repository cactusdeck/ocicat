import { z } from "zod";
import { trimmed } from "./common";
import { FieldValuesInput } from "./customField";
import {
	Estimate,
	MAX_ASSIGNEES,
	MAX_LABELS,
	Markdown,
	Priority,
	TaskTitle,
	TaskType,
} from "./task";

export const MAX_TEMPLATES = 50;
export const MAX_TEMPLATE_SUBTASKS = 20;

export const TemplateName = trimmed(1, 50);

export const TemplateBody = z.object({
	type: TaskType,
	/** May be empty: the person writes the title when applying the template. */
	title: z.string().max(200),
	description: Markdown,
	priority: Priority,
	labelIds: z.array(z.string()).max(MAX_LABELS),
	assigneeIds: z.array(z.string()).max(MAX_ASSIGNEES),
	estimate: Estimate.nullable(),
	fields: FieldValuesInput,
	subtasks: z.array(TaskTitle).max(MAX_TEMPLATE_SUBTASKS),
});
export type TemplateBody = z.infer<typeof TemplateBody>;

export const CreateTemplateInput = z.object({
	name: TemplateName,
	body: TemplateBody,
});
export type CreateTemplateInput = z.infer<typeof CreateTemplateInput>;

export const UpdateTemplateInput = z
	.object({ name: TemplateName.optional(), body: TemplateBody.optional() })
	.refine((v) => Object.values(v).some((x) => x !== undefined), {
		message: "Nothing to update",
	});
export type UpdateTemplateInput = z.infer<typeof UpdateTemplateInput>;

/** What reading a template removed because it no longer exists or is no longer valid. */
export const TemplateDropped = z.object({
	kind: z.enum(["label", "person", "field", "option"]),
	id: z.string(),
});
export type TemplateDropped = z.infer<typeof TemplateDropped>;

export const TemplateDTO = z.object({
	id: z.string(),
	projectId: z.string(),
	name: z.string(),
	body: TemplateBody,
	dropped: z.array(TemplateDropped),
	createdBy: z.string().nullable(),
	updatedAt: z.number().int(),
});
export type TemplateDTO = z.infer<typeof TemplateDTO>;
