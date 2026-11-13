import { z } from "zod";
import { ColorName } from "../palette";
import { trimmed } from "./common";

export const LabelName = trimmed(1, 40);

export const CreateLabelInput = z.object({ name: LabelName, color: ColorName });
export type CreateLabelInput = z.infer<typeof CreateLabelInput>;

export const UpdateLabelInput = z
	.object({ name: LabelName.optional(), color: ColorName.optional() })
	.refine((v) => v.name !== undefined || v.color !== undefined, {
		message: "Nothing to update",
	});
export type UpdateLabelInput = z.infer<typeof UpdateLabelInput>;

export const LabelDTO = z.object({
	id: z.string(),
	workspaceId: z.string(),
	name: z.string(),
	color: ColorName,
});
export type LabelDTO = z.infer<typeof LabelDTO>;
