import { z } from "zod";

export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
/** Most attachments one task may hold. */
export const ATTACHMENTS_MAX_PER_TASK = 50;
/** The whole upload body must arrive within this time, or the request ends with 408 and frees its slot. */
export const ATTACHMENT_READ_DEADLINE_MS = 60_000;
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

export type InlineImageType = (typeof INLINE_IMAGE_TYPES)[number];

const startsWith = (data: Uint8Array, at: number, bytes: number[]) =>
	data.length >= at + bytes.length && bytes.every((b, i) => data[at + i] === b);
const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));

/** The inline image type the first bytes prove, or `null`: the bytes decide, never the client. */
export function sniffImageType(data: Uint8Array): InlineImageType | null {
	if (startsWith(data, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
		return "image/png";
	if (startsWith(data, 0, [0xff, 0xd8, 0xff])) return "image/jpeg";
	if (
		startsWith(data, 0, ascii("GIF87a")) ||
		startsWith(data, 0, ascii("GIF89a"))
	)
		return "image/gif";
	if (startsWith(data, 0, ascii("RIFF")) && startsWith(data, 8, ascii("WEBP")))
		return "image/webp";
	return null;
}
