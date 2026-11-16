import { z } from "zod";
import { ProgressDTO } from "./cycle";
import { CalendarDate } from "./task";

/** A workspace keeps at most this many open milestones. */
export const MAX_OPEN_MILESTONES = 200;
export const MILESTONE_NAME_MAX = 80;
export const MILESTONE_DESCRIPTION_MAX = 2000;

const MilestoneName = z.string().trim().min(1).max(MILESTONE_NAME_MAX);
const MilestoneDescription = z.string().trim().max(MILESTONE_DESCRIPTION_MAX);

/** A milestone of the workspace; `progress` counts only the tasks the caller can read. */
export const MilestoneDTO = z.object({
	id: z.string(),
	workspaceId: z.string(),
	name: z.string(),
	description: z.string(),
	targetDate: CalendarDate.nullable(),
	closedAt: z.number().nullable(),
	progress: ProgressDTO,
});
export type MilestoneDTO = z.infer<typeof MilestoneDTO>;

export const CreateMilestoneInput = z.object({
	name: MilestoneName,
	description: MilestoneDescription.optional(),
	targetDate: CalendarDate.nullable().optional(),
});
export type CreateMilestoneInput = z.infer<typeof CreateMilestoneInput>;

/** `closed: true` closes it now, `closed: false` opens it again. */
export const UpdateMilestoneInput = z
	.object({
		name: MilestoneName.optional(),
		description: MilestoneDescription.optional(),
		targetDate: CalendarDate.nullable().optional(),
		closed: z.boolean().optional(),
	})
	.refine((v) => Object.values(v).some((x) => x !== undefined), {
		message: "Nothing to update",
	});
export type UpdateMilestoneInput = z.infer<typeof UpdateMilestoneInput>;
