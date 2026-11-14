import { PulsoError } from "@cactusdeck/pulso-shared";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

export const BODY_LIMIT_BYTES = 100 * 1024;

const tooLarge = () => new HTTPException(413, { message: "Payload too large" });
const tooSlow = () => new HTTPException(408, { message: "Request timeout" });

/**
 * Reads the request body in chunks, refusing it with 413 as soon as it passes
 * `maxBytes` (declared by Content-Length or counted while streaming). The one
 * size-limited reader: JSON bodies and file uploads both go through it.
 * With `deadlineMs` the whole body must arrive in that time (408 otherwise),
 * so a client that goes quiet cannot hold its place forever.
 */
export async function readBytes(
	c: Context,
	maxBytes: number,
	deadlineMs?: number,
): Promise<Uint8Array> {
	const header = c.req.header("content-length");
	const declared = header === undefined ? Number.NaN : Number(header);
	const known = Number.isInteger(declared) && declared >= 0;
	if (known && declared > maxBytes) throw tooLarge();

	const reader = c.req.raw.body?.getReader();
	if (!reader) return new Uint8Array(0);
	// Known length: fill one preallocated buffer. Otherwise gather the chunks
	// and join them once. Either way the bytes are copied a single time.
	const fixed = known ? new Uint8Array(declared) : null;
	const chunks: Uint8Array[] = [];
	let total = 0;
	const limit = known ? declared : maxBytes;

	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired =
		deadlineMs === undefined
			? null
			: new Promise<never>((_, reject) => {
					timer = setTimeout(() => reject(tooSlow()), deadlineMs);
				});
	expired?.catch(() => {});
	try {
		for (;;) {
			const next = await (expired
				? Promise.race([reader.read(), expired])
				: reader.read());
			if (next.done) break;
			const { value } = next;
			total += value.byteLength;
			if (total > limit) throw tooLarge();
			if (fixed) fixed.set(value, total - value.byteLength);
			else chunks.push(value);
		}
	} catch (e) {
		// Stop pulling from the client; do not wait for a stalled stream to answer.
		reader.cancel().catch(() => {});
		throw e;
	} finally {
		clearTimeout(timer);
	}
	if (fixed)
		return total === fixed.byteLength ? fixed : fixed.subarray(0, total);
	if (chunks.length === 1 && chunks[0]) return chunks[0];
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
