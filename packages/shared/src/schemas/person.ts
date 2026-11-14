import { z } from "zod";
import { ColorName } from "../palette";
import { Role } from "./common";

export const PersonDTO = z.object({
	id: z.string(),
	name: z.string(),
	avatarUrl: z.string().nullable(),
	kind: z.enum(["person", "agent"]),
	/** An agent's avatar colour (chosen or derived); absent for people. */
	avatarColor: ColorName.nullable().optional(),
	disabled: z.boolean(),
	/** Role in the workspace; null when they are not a member (e.g. a former member in history). */
	role: Role.nullable(),
	/** Whether they can currently see the project this list was asked for. */
	hasAccess: z.boolean(),
});
export type PersonDTO = z.infer<typeof PersonDTO>;
