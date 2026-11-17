import { z } from "zod";
import { Density, Locale, ThemePref } from "./common";

export const UserDTO = z.object({
	id: z.string(),
	kind: z.enum(["person", "agent"]),
	email: z.string().nullable(),
	name: z.string(),
	avatarUrl: z.string().nullable(),
	locale: Locale,
	theme: ThemePref,
	density: Density,
	isInstanceAdmin: z.boolean(),
	disabled: z.boolean(),
	/** Whether the email was ever proven to belong to the person. */
	emailVerified: z.boolean(),
});
export type UserDTO = z.infer<typeof UserDTO>;

/** The signed-in person's own view: only they learn whether they have a password. */
export const MeUserDTO = UserDTO.extend({
	/** False for people who only sign in with Google or GitHub. */
	hasPassword: z.boolean(),
});
export type MeUserDTO = z.infer<typeof MeUserDTO>;
