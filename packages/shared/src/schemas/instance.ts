import { z } from "zod";

export const InstanceDTO = z.object({
	name: z.string(),
	setupDone: z.boolean(),
	version: z.string(),
	apiVersion: z.number(),
	auth: z.object({
		password: z.literal(true),
		google: z.boolean(),
		github: z.boolean(),
	}),
	mail: z.boolean(),
	/** Setup needs the link printed in the server console; never the token itself. */
	setupTokenRequired: z.boolean(),
});
export type InstanceDTO = z.infer<typeof InstanceDTO>;
