// `Buffer` for the browser: the `buffer` package (MIT), taught the one
// encoding Node has and it lacks, `base64url` (tokens, cursors, digests).
import { Buffer } from "buffer";

type Encoding = Parameters<Buffer["toString"]>[0];

const toBase64 = (text: string): string => {
	const plain = text.replace(/-/g, "+").replace(/_/g, "/");
	return plain + "=".repeat((4 - (plain.length % 4)) % 4);
};

const BASE64URL = "base64url" as Encoding;
const patched = Buffer as typeof Buffer & { base64urlPatched?: true };

if (!patched.base64urlPatched) {
	patched.base64urlPatched = true;
	const nativeToString = Buffer.prototype.toString;
	Buffer.prototype.toString = function (
		this: Buffer,
		encoding?: Encoding,
		start?: number,
		end?: number,
	): string {
		if (encoding !== BASE64URL)
			return nativeToString.call(this, encoding, start, end);
		return nativeToString
			.call(this, "base64", start, end)
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/, "");
	};
	const from = Buffer.from as (...args: unknown[]) => Buffer;
	Buffer.from = ((value: unknown, encoding?: unknown, length?: unknown) =>
		typeof value === "string" && encoding === BASE64URL
			? from(toBase64(value), "base64")
			: from(value, encoding, length)) as typeof Buffer.from;
	const isEncoding = Buffer.isEncoding;
	Buffer.isEncoding = (encoding: string) =>
		encoding === BASE64URL || isEncoding(encoding);
	const byteLength = Buffer.byteLength as (...args: unknown[]) => number;
	Buffer.byteLength = ((value: unknown, encoding?: unknown) =>
		typeof value === "string" && encoding === BASE64URL
			? byteLength(toBase64(value), "base64")
			: byteLength(value, encoding)) as typeof Buffer.byteLength;
}

export { Buffer };
