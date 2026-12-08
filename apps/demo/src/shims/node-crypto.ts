// The part of `node:crypto` the server reaches while it serves the demo, over
// the browser's `crypto` and @noble/hashes (MIT). The build adds every other
// name of the real module as a function that throws (see node-empty.ts).
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { Buffer } from "./node-buffer";

type Data = string | Uint8Array;
type Encoding = "hex" | "base64" | "base64url" | "utf8" | "latin1" | "binary";

const bytesOf = (data: Data, encoding?: Encoding): Uint8Array =>
	typeof data === "string" ? Buffer.from(data, encoding ?? "utf8") : data;

function output(digest: Uint8Array, encoding?: Encoding): Buffer | string {
	const out = Buffer.from(digest);
	return encoding ? out.toString(encoding) : out;
}

function supported(algorithm: string): void {
	if (algorithm.toLowerCase() !== "sha256")
		throw new Error(`crypto: ${algorithm} is not available in the demo`);
}

export function randomBytes(size: number): Buffer {
	const out = Buffer.alloc(size);
	// getRandomValues fills at most 64 KiB per call.
	for (let at = 0; at < size; at += 65536)
		crypto.getRandomValues(out.subarray(at, Math.min(size, at + 65536)));
	return out;
}

export function randomUUID(): string {
	return crypto.randomUUID();
}

export function createHash(algorithm: string) {
	supported(algorithm);
	const hash = sha256.create();
	const api = {
		update(data: Data, encoding?: Encoding) {
			hash.update(bytesOf(data, encoding));
			return api;
		},
		digest(encoding?: Encoding) {
			return output(hash.digest(), encoding);
		},
	};
	return api;
}

export function createHmac(algorithm: string, key: Data) {
	supported(algorithm);
	const mac = hmac.create(sha256, bytesOf(key));
	const api = {
		update(data: Data, encoding?: Encoding) {
			mac.update(bytesOf(data, encoding));
			return api;
		},
		digest(encoding?: Encoding) {
			return output(mac.digest(), encoding);
		},
	};
	return api;
}

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.byteLength !== b.byteLength)
		throw new RangeError("Input buffers must have the same byte length");
	let diff = 0;
	for (let i = 0; i < a.byteLength; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
	return diff === 0;
}
