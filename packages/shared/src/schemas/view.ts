import { z } from "zod";
import { LAYOUTS } from "../filterFields";
import { trimmed } from "./common";
import { GroupField, TaskFilter, TaskSort } from "./filter";

export const Layout = z.enum(LAYOUTS);
export type Layout = z.infer<typeof Layout>;

export const ViewName = trimmed(1, 60);

export const ViewConfig = z.object({
	layout: Layout,
	filter: TaskFilter,
	sort: TaskSort,
	groupBy: GroupField,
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
