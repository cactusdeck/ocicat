import { z } from "zod";
import { ColorName } from "../palette";
import { type Locale, trimmed } from "./common";

export const STATUS_CATEGORIES = [
	"unstarted",
	"started",
	"done",
	"canceled",
] as const;
export const StatusCategory = z.enum(STATUS_CATEGORIES);
export type StatusCategory = z.infer<typeof StatusCategory>;

export const StatusName = trimmed(1, 40);
export const MAX_STATUSES_PER_PROJECT = 30;

export const CreateStatusInput = z.object({
	name: StatusName,
	category: StatusCategory,
	color: ColorName,
});
export type CreateStatusInput = z.infer<typeof CreateStatusInput>;

export const UpdateStatusInput = z
	.object({
		name: StatusName.optional(),
		category: StatusCategory.optional(),
		color: ColorName.optional(),
	})
	.refine((v) => Object.values(v).some((x) => x !== undefined), {
		message: "Nothing to update",
	});
export type UpdateStatusInput = z.infer<typeof UpdateStatusInput>;

export const MoveStatusInput = z.object({
	afterStatusId: z.string().nullable(),
});
export type MoveStatusInput = z.infer<typeof MoveStatusInput>;

export const StatusDTO = z.object({
	id: z.string(),
	projectId: z.string(),
	name: z.string(),
	category: StatusCategory,
	color: ColorName,
	position: z.string(),
	/** Non-deleted tasks in this status. */
	taskCount: z.number(),
});
export type StatusDTO = z.infer<typeof StatusDTO>;

export const DEFAULT_STATUSES: Record<
	Locale,
	{ name: string; category: StatusCategory; color: ColorName }[]
> = {
	es: [
		{ name: "Por hacer", category: "unstarted", color: "gray" },
		{ name: "En curso", category: "started", color: "amber" },
		{ name: "En revisión", category: "started", color: "violet" },
		{ name: "Hecho", category: "done", color: "green" },
		{ name: "Cancelado", category: "canceled", color: "gray" },
	],
	en: [
		{ name: "To do", category: "unstarted", color: "gray" },
		{ name: "In progress", category: "started", color: "amber" },
		{ name: "In review", category: "started", color: "violet" },
		{ name: "Done", category: "done", color: "green" },
		{ name: "Canceled", category: "canceled", color: "gray" },
	],
};
