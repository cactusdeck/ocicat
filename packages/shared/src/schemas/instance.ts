import { z } from "zod";

/** A sign-in button of the active extension: `href` is a path on this installation. */
export const AuthMethodDTO = z.object({
	id: z.string(),
	label: z.object({ es: z.string(), en: z.string() }),
	href: z.string(),
});
export type AuthMethodDTO = z.infer<typeof AuthMethodDTO>;

export const InstanceDTO = z.object({
	name: z.string(),
	setupDone: z.boolean(),
	version: z.string(),
	apiVersion: z.number(),
	auth: z.object({
		password: z.literal(true),
		google: z.boolean(),
		github: z.boolean(),
		methods: z.array(AuthMethodDTO),
	}),
	/** The active extension; `web` is the path of its chunk, for signed-in screens only. */
	extension: z
		.object({ id: z.string(), version: z.string(), web: z.string().nullable() })
		.nullable(),
	/** Ocicat's own unless the active extension's brand changes it (white label). */
	branding: z.object({
		showPoweredBy: z.boolean(),
		appName: z.string(),
		/** The MCP server's name, for the snippets that connect an agent. */
		mcpName: z.string(),
	}),
	mail: z.boolean(),
	/** Setup needs the link printed in the server console; never the token itself. */
	setupTokenRequired: z.boolean(),
	/** `OCICAT_TIMEZONE`: the zone of "today" for cycles and of the daily digest's hour. */
	timeZone: z.string(),
});
export type InstanceDTO = z.infer<typeof InstanceDTO>;
