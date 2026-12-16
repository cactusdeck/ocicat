import { z } from "zod";
import { ColorName } from "../palette";
import { STATUS_CATEGORIES } from "../statusCategories";
import { type Locale, trimmed } from "./common";

export const StatusCategory = z.enum(STATUS_CATEGORIES);
export type StatusCategory = z.infer<typeof StatusCategory>;

export const StatusName = trimmed(1, 40);
export const MAX_STATUSES_PER_PROJECT = 30;

export const WIP_LIMIT_MAX = 999;
/** A column limit: a whole number from 1 to `WIP_LIMIT_MAX`. */
export const WipLimit = z.number().int().min(1).max(WIP_LIMIT_MAX);

export const CreateStatusInput = z.object({
	name: StatusName,
	category: StatusCategory,
	color: ColorName,
	/**
	 * Where the new status goes: right after this status of the project, or first with `null`. It
	 * must land next to its own category, so the categories stay in groups. Left out, it goes at the
	 * end of its category.
	 */
	afterStatusId: z.string().nullable().optional(),
});
export type CreateStatusInput = z.infer<typeof CreateStatusInput>;

export const UpdateStatusInput = z
	.object({
		name: StatusName.optional(),
		category: StatusCategory.optional(),
		color: ColorName.optional(),
		/** `null` removes the limit. */
		wipLimit: WipLimit.nullable().optional(),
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
	/** Work-in-progress limit of the column; a move or create past it is allowed but warns. */
	wipLimit: z.number().nullable(),
});
export type StatusDTO = z.infer<typeof StatusDTO>;

/** Sent with the result of a write that left a column over its limit. */
export const TaskWarning = z.object({
	code: z.literal("wip_exceeded"),
	statusId: z.string(),
	/** Live tasks in the column after the change. */
	count: z.number(),
	limit: z.number(),
});
export type TaskWarning = z.infer<typeof TaskWarning>;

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
