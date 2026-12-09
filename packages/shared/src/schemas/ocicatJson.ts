import { z } from "zod";
import { ThemeDTO } from "./appearance";
import { AuthMethodDTO } from "./instance";

export const API_VERSION = 1;
export const OCICAT_JSON_FORMAT = 1;

/**
 * `/.well-known/ocicat.json`: public, installation-only. Lenient with unknown
 * keys so an old client can read a newer server.
 */
export const OcicatJson = z.object({
	format: z.literal(OCICAT_JSON_FORMAT),
	name: z.string(),
	url: z.string(),
	version: z.string(),
	api: z.object({ version: z.number(), base: z.literal("/api/v1") }),
	auth: z.object({
		password: z.literal(true),
		google: z.boolean(),
		github: z.boolean(),
		/** Absent in an older installation's document, of this same format: none. */
		methods: z.array(AuthMethodDTO).default([]),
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
export type OcicatJson = z.infer<typeof OcicatJson>;
