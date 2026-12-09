import { z } from "zod";
import { EXT_LAYOUT, LANE_FIELDS, LAYOUTS } from "../filterFields";
import { trimmed } from "./common";
import { GroupField, TaskFilter, TaskSort } from "./filter";

/** Ocicat's own layouts. */
export const Layout = z.enum(LAYOUTS);
export type Layout = z.infer<typeof Layout>;

/**
 * What a saved view may name: one of Ocicat's layouts or an extension's,
 * `ext:<id>.<name>`. Kept as it is when that extension is not there (the web
 * then opens the list).
 */
export const ViewLayout = z.union([
	Layout,
	z.templateLiteral(["ext:", z.string().regex(EXT_LAYOUT)]),
]);
export type ViewLayout = z.infer<typeof ViewLayout>;

/** Swimlanes of a board; absent = "none" so views saved before lanes keep reading. */
export const Lanes = z.enum(["none", ...LANE_FIELDS]);
export type Lanes = z.infer<typeof Lanes>;

export const ViewName = trimmed(1, 60);

export const ViewConfig = z.object({
	layout: ViewLayout,
	filter: TaskFilter,
	sort: TaskSort,
	groupBy: GroupField,
	lanes: Lanes.optional(),
});
export type ViewConfig = z.infer<typeof ViewConfig>;

export const CreateViewInput = z.object({
	workspaceId: z.string(),
	projectId: z.string().nullable(),
	name: ViewName,
	shared: z.boolean(),
	config: ViewConfig,
});
export type CreateViewInput = z.infer<typeof CreateViewInput>;

export const UpdateViewInput = z
	.object({
		name: ViewName.optional(),
		shared: z.boolean().optional(),
		config: ViewConfig.optional(),
	})
	.refine((v) => Object.values(v).some((x) => x !== undefined), {
		message: "Nothing to update",
	});
export type UpdateViewInput = z.infer<typeof UpdateViewInput>;

export const ViewDTO = z.object({
	id: z.string(),
	workspaceId: z.string(),
	projectId: z.string().nullable(),
	ownerId: z.string().nullable(),
	name: z.string(),
	shared: z.boolean(),
	config: ViewConfig,
	mine: z.boolean(),
	canEdit: z.boolean(),
	/** The stored config no longer parses; `config` is the default one. */
	broken: z.boolean(),
	createdAt: z.number(),
	updatedAt: z.number(),
});
export type ViewDTO = z.infer<typeof ViewDTO>;
