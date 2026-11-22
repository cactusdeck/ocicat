import { z } from "zod";
import { ThemeDTO } from "./appearance";
import { AuthMethodDTO } from "./instance";

export const API_VERSION = 1;
export const PULSO_JSON_FORMAT = 1;

/**
 * `/.well-known/pulso.json`: public, installation-only. Lenient with unknown
 * keys so an old mobile app can read a newer server.
 */
export const PulsoJson = z.object({
	format: z.literal(PULSO_JSON_FORMAT),
	name: z.string(),
	url: z.string(),
	version: z.string(),
	api: z.object({ version: z.number(), base: z.literal("/api/v1") }),
	auth: z.object({
		password: z.literal(true),
		google: z.boolean(),
		github: z.boolean(),
		methods: z.array(AuthMethodDTO),
	}),
	/** The active extension, if any. */
	extension: z.object({ id: z.string(), version: z.string() }).optional(),
	mcp: z.object({
		url: z.string(),
		requiresHttps: z.boolean(),
		oauth: z.literal(true),
	}),
	theme: ThemeDTO.extend({ workspaceId: z.null() }),
});
export type PulsoJson = z.infer<typeof PulsoJson>;
