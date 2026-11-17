import { z } from "zod";
import { ProgressDTO } from "./cycle";
import { MilestoneDTO } from "./milestone";
import { ProjectBriefDTO } from "./project";
import { CalendarDate } from "./task";

/** A project shows at most this many epics on the roadmap. */
export const ROADMAP_EPICS_PER_PROJECT = 200;

/** One epic of the roadmap; `progress` counts the live tasks of the epic. */
export const RoadmapEpicDTO = z.object({
	ref: z.string(),
	title: z.string(),
	startDate: CalendarDate.nullable(),
	dueDate: CalendarDate.nullable(),
	progress: ProgressDTO,
});
export type RoadmapEpicDTO = z.infer<typeof RoadmapEpicDTO>;

/**
 * What the roadmap page draws: the epics of every readable project (those
 * with epics only) and the open milestones, which a guest never gets.
 */
export const RoadmapDTO = z.object({
	projects: z.array(
		z.object({ project: ProjectBriefDTO, epics: z.array(RoadmapEpicDTO) }),
	),
	milestones: z.array(MilestoneDTO),
});
export type RoadmapDTO = z.infer<typeof RoadmapDTO>;
