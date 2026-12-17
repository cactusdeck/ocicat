import { z } from "zod";
import { normalizeEmail } from "../email";
import { isUuidShaped } from "../slug";

export const Role = z.enum(["admin", "member", "guest"]);
export type Role = z.infer<typeof Role>;
export const Locale = z.enum(["es", "en"]);
export type Locale = z.infer<typeof Locale>;
export const ThemePref = z.enum(["system", "light", "dark"]);
export type ThemePref = z.infer<typeof ThemePref>;
/** How tight lists and cards are drawn; a personal preference, comfortable by default. */
export const DENSITIES = ["comfortable", "compact"] as const;
export const Density = z.enum(DENSITIES);
export type Density = z.infer<typeof Density>;

/** `contained` centers pages in a column; `full` uses all the width next to the sidebar. */
export const CONTENT_WIDTHS = ["contained", "full"] as const;
export const ContentWidth = z.enum(CONTENT_WIDTHS);
export type ContentWidth = z.infer<typeof ContentWidth>;

/** How a task opens from a list or a board: a side panel or a centered window. */
export const TASK_VIEWS = ["drawer", "modal"] as const;
export const TaskView = z.enum(TASK_VIEWS);
export type TaskView = z.infer<typeof TaskView>;

export const Email = z.string().transform(normalizeEmail).pipe(z.email());
export const Password = z.string().min(10).max(128);

export const trimmed = (min: number, max: number) =>
	z.string().trim().min(min).max(max);
export const PersonName = trimmed(1, 80);
export const WorkspaceName = trimmed(1, 60);
export const TeamName = trimmed(1, 40);
export const InstanceName = trimmed(1, 60);
export const Slug = z
	.string()
	.min(2)
	.max(40)
	.regex(/^[a-z0-9](-?[a-z0-9])*$/)
	.refine((v) => !isUuidShaped(v), {
		message: "The address cannot look like an id",
	});
