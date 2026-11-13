import { z } from "zod";
import { TeamName } from "./common";

export const CreateTeamInput = z.object({ name: TeamName });
export type CreateTeamInput = z.infer<typeof CreateTeamInput>;

export const UpdateTeamInput = z.object({ name: TeamName });
export type UpdateTeamInput = z.infer<typeof UpdateTeamInput>;

export const TeamDTO = z.object({
	id: z.string(),
	name: z.string(),
	memberIds: z.array(z.string()),
});
export type TeamDTO = z.infer<typeof TeamDTO>;
