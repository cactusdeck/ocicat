import { PulsoError } from "@cactusdeck/pulso-shared";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

export const BODY_LIMIT_BYTES = 100 * 1024;

const tooLarge = () => new HTTPException(413, { message: "Payload too large" });

/**
 * Reads a JSON request body, enforcing the size limit while streaming.
 * An empty body is `{}` so the service's own validation names what is missing.
 */
export async function readJson(c: Context): Promise<unknown> {
	const declared = Number(c.req.header("content-length"));
	if (Number.isFinite(declared) && declared > BODY_LIMIT_BYTES)
		throw tooLarge();

	const chunks: Uint8Array[] = [];
	let total = 0;
	const reader = c.req.raw.body?.getReader();
	if (reader) {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > BODY_LIMIT_BYTES) {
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
	const text = new TextDecoder().decode(bytes);
	if (text.trim() === "") return {};
	try {
		return JSON.parse(text);
	} catch {
		throw new PulsoError(
			"validation",
			"El cuerpo de la petición no es JSON válido",
		);
	}
}
