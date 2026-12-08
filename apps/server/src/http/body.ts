import {
	PulsoError,
	type Text,
	tooLarge as tooLargeBody,
} from "@cactusdeck/pulso-shared";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

export const BODY_LIMIT_BYTES = 100 * 1024;

export const tooLarge = () =>
	new HTTPException(413, { message: "Payload too large" });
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
 * A request body that broke its word: it ended before its Content-Length, ran
 * past it, or failed while arriving (the client went away). Answered with 400.
 */
export class BadRequestBody extends Error {
	/** What the client reads, in both languages; `message` is its English side. */
	readonly text: Text;

	/** `message` as a plain string is served unchanged in both languages. */
	constructor(message: Text | string) {
		const text: Text =
			typeof message === "string"
				? { es: message, en: message }
				: { es: message.es, en: message.en };
		super(text.en);
		this.name = "BadRequestBody";
		this.text = text;
	}
}

/**
 * The request body as a stream for an upload that must not be held in memory.
 * A declared Content-Length over `maxBytes` is refused with `too_large` before
 * a byte is read; one that the bytes do not match fails the stream with
 * {@link BadRequestBody}, as does a body that breaks off. Counting past
 * `maxBytes` without a Content-Length is the reader's job (`putStream`).
 * Cancelling the stream cancels the request body.
 */
export function requestBody(
	c: Context,
	maxBytes: number,
): ReadableStream<Uint8Array> {
	const header = c.req.header("content-length");
	const declared = header === undefined ? Number.NaN : Number(header);
	const known = Number.isInteger(declared) && declared >= 0;
	if (known && declared > maxBytes) throw tooLargeBody(maxBytes);
	const source = c.req.raw.body?.getReader();
	let total = 0;
	let cancelled = false;
	return new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				if (!source) return controller.close();
				let next: Awaited<ReturnType<typeof source.read>>;
				try {
					next = await source.read();
				} catch {
					if (!cancelled)
						controller.error(
							new BadRequestBody({
								es: "La subida se cortó antes de terminar. Inténtalo de nuevo.",
								en: "The upload broke off before it finished. Try again.",
							}),
						);
					return;
				}
				if (cancelled) return;
				if (next.done) {
					if (known && total < declared)
						return controller.error(
							new BadRequestBody({
								es: "El cuerpo de la petición terminó antes de lo que anunciaba Content-Length",
								en: "The request body ended before what Content-Length announced",
							}),
						);
					return controller.close();
				}
				total += next.value.byteLength;
				if (known && total > declared) {
					source.cancel().catch(() => {});
					return controller.error(
						new BadRequestBody({
							es: "El cuerpo de la petición es más largo de lo que anunciaba Content-Length",
							en: "The request body is longer than Content-Length announced",
						}),
					);
				}
				controller.enqueue(next.value);
			},
			cancel(reason) {
				cancelled = true;
				// Do not wait for a stalled client to answer.
				source?.cancel(reason).catch(() => {});
			},
		},
		{ highWaterMark: 0 },
	);
}

/**
 * Reads a JSON request body, enforcing the size limit (100 KB unless a route
 * needs more) while streaming.
 * An empty body is `{}` so the service's own validation names what is missing.
 * `T` only labels what the receiving service expects: the body is NOT
 * validated here, every core service parses its own input.
 */
export async function readJson<T = unknown>(
	c: Context,
	maxBytes = BODY_LIMIT_BYTES,
): Promise<T> {
	const bytes = await readBytes(c, maxBytes);
	const text = new TextDecoder().decode(bytes);
	if (text.trim() === "") return {} as T;
	try {
		return JSON.parse(text) as T;
	} catch {
		throw new PulsoError("validation", {
			es: "El cuerpo de la petición no es JSON válido",
			en: "The request body is not valid JSON",
		});
	}
}

/**
 * A body handed on without being read here: 413 at once when it declares more
 * than `maxBytes`, and cut as soon as more arrives. `exceeded()` says it was
 * cut, whatever its reader made of that.
 */
export function capBody(
	request: Request,
	maxBytes: number,
): { body: ReadableStream<Uint8Array> | null; exceeded(): boolean } {
	if (Number(request.headers.get("content-length")) > maxBytes)
		throw tooLarge();
	const source = request.body;
	if (!source) return { body: null, exceeded: () => false };
	let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
	let total = 0;
	let exceeded = false;
	const body = new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				reader ??= source.getReader();
				const { done, value } = await reader.read();
				if (done) return controller.close();
				total += value.byteLength;
				if (total > maxBytes) {
					exceeded = true;
					controller.error(tooLarge());
					// Stop pulling from the client; do not wait for it to answer.
					reader.cancel().catch(() => {});
					return;
				}
				controller.enqueue(value);
			},
			cancel(reason) {
				reader?.cancel(reason).catch(() => {});
			},
		},
		// Nothing is read before the reader asks.
		{ highWaterMark: 0 },
	);
	return { body, exceeded: () => exceeded };
}
