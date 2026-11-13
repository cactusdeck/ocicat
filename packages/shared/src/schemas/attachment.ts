import { z } from "zod";

export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
/** The only types ever served inline; everything else is a download. */
export const INLINE_IMAGE_TYPES = [
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
] as const;

export const AttachmentDTO = z.object({
	id: z.string(),
	taskId: z.string(),
	name: z.string(),
	contentType: z.string(),
	size: z.number(),
	uploadedBy: z.string().nullable(),
	createdAt: z.number(),
	url: z.string(),
});
export type AttachmentDTO = z.infer<typeof AttachmentDTO>;

export function attachmentUrl(id: string): string {
	return `/api/v1/attachments/${id}/content`;
}
