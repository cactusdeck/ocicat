import { sniffImageType } from "@cactusdeck/pulso-shared";

/** Why a chosen image is refused before it is sent. */
export type ImageFileProblem = "tooBig" | "badType";

/**
 * The checks the server makes on an uploaded image, done first in the browser only to save a round
 * trip: the size, and the type by the file's own first bytes (never by its name or claimed type).
 */
export async function checkImageFile(
	file: File,
	rules: { maxBytes: number; types: readonly string[] },
): Promise<ImageFileProblem | null> {
	if (file.size > rules.maxBytes) return "tooBig";
	const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
	const type = sniffImageType(head);
	return type !== null && rules.types.includes(type) ? null : "badType";
}
