import { PulsoError } from "@cactusdeck/pulso-shared";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

export const BODY_LIMIT_BYTES = 100 * 1024;

const tooLarge = () => new HTTPException(413, { message: "Payload too large" });

/**
 * Reads the request body in chunks, refusing it with 413 as soon as it passes
 * `maxBytes` (declared by Content-Length or counted while streaming). The one
 * size-limited reader: JSON bodies and file uploads both go through it.
 */
export async function readBytes(
	c: Context,
	maxBytes: number,
): Promise<Uint8Array> {
	const declared = Number(c.req.header("content-length"));
	if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();

	const chunks: Uint8Array[] = [];
	let total = 0;
	const reader = c.req.raw.body?.getReader();
	if (reader) {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => {});
				throw tooLarge();
			}
			chunks.push(value);
		}
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

/**
 * Reads a JSON request body, enforcing the size limit while streaming.
 * An empty body is `{}` so the service's own validation names what is missing.
 * `T` only labels what the receiving service expects: the body is NOT
 * validated here, every core service parses its own input.
 */
export async function readJson<T = unknown>(c: Context): Promise<T> {
	const bytes = await readBytes(c, BODY_LIMIT_BYTES);
	const text = new TextDecoder().decode(bytes);
	if (text.trim() === "") return {} as T;
	try {
		return JSON.parse(text) as T;
	} catch {
		throw new PulsoError(
			"validation",
			"El cuerpo de la petición no es JSON válido",
		);
	}
}
