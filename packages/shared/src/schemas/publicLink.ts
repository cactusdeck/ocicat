import { z } from "zod";
import { ColorName } from "../palette";
import { ProjectIcon } from "./project";
import { StatusCategory } from "./status";
import { Priority, TaskType } from "./task";

/** Cards per column a public board shows, in the project's order; `total` says how many there are. */
export const PUBLIC_COLUMN_MAX = 200;

/**
 * The shape of a public link's token: 32 random bytes in base64url (43
 * characters). Anything else is answered as an unknown link without looking.
 */
export const PUBLIC_LINK_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** The project's public link as its managers see it (`project.share`). */
export const PublicLinkDTO = z.object({
	/**
	 * `${publicUrl}/public/<token>`; `null` when the link is live but cannot be
	 * shown (the database came back without its `secret.key`): change it or
	 * turn it off.
	 */
	url: z.string().nullable(),
	createdAt: z.number(),
	/** `null` once that person's account is gone: the link belongs to the project. */
	createdBy: z.object({ name: z.string() }).nullable(),
});
export type PublicLinkDTO = z.infer<typeof PublicLinkDTO>;

/** `GET /projects/:id/public-link`. */
export const PublicLinkResponse = z.object({ link: PublicLinkDTO.nullable() });
export type PublicLinkResponse = z.infer<typeof PublicLinkResponse>;

/** A card as anyone with the link sees it: no people, description, ids or anything else. */
export const PublicCardDTO = z.object({
	ref: z.string(),
	title: z.string(),
	type: TaskType,
	priority: Priority,
	dueDate: z.string().nullable(),
	labels: z.array(z.object({ name: z.string(), color: ColorName })),
	subtasks: z.object({ total: z.number().int(), done: z.number().int() }),
});
export type PublicCardDTO = z.infer<typeof PublicCardDTO>;

/** A status of the project; the web keys columns by position (no ids leave). */
export const PublicColumnDTO = z.object({
	name: z.string(),
	category: StatusCategory,
	color: ColorName.nullable(),
	/** Every live task of the column; `cards` holds the first `PUBLIC_COLUMN_MAX`. */
	total: z.number().int(),
	cards: z.array(PublicCardDTO),
});
export type PublicColumnDTO = z.infer<typeof PublicColumnDTO>;

/** `GET /api/v1/public/boards/:token`: the read-only board, no session. */
export const PublicBoardDTO = z.object({
	project: z.object({
		name: z.string(),
		key: z.string(),
		color: ColorName,
		icon: ProjectIcon.nullable(),
	}),
	columns: z.array(PublicColumnDTO),
	generatedAt: z.number(),
});
export type PublicBoardDTO = z.infer<typeof PublicBoardDTO>;
