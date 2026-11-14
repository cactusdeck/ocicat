import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
	chmodSync,
	closeSync,
	mkdirSync,
	openSync,
	readFileSync,
	statSync,
	writeSync,
} from "node:fs";
import { dirname } from "node:path";
import type { Secrets } from "@cactusdeck/pulso-core";

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const VERSION = "v1";

/** Reads the key, or creates it (mode 600) the first time. Never logs it. */
function loadKey(path: string): Buffer {
	mkdirSync(dirname(path), { recursive: true });
	try {
		const fd = openSync(path, "wx", 0o600);
		try {
			writeSync(fd, randomBytes(KEY_BYTES).toString("base64url"));
		} finally {
			closeSync(fd);
		}
	} catch (e) {
		if ((e as { code?: unknown }).code !== "EEXIST") throw e;
	}
	// A key file somebody loosened is tightened, not trusted as it is.
	if ((statSync(path).mode & 0o077) !== 0) chmodSync(path, 0o600);
	const key = Buffer.from(readFileSync(path, "utf8").trim(), "base64url");
	if (key.length !== KEY_BYTES)
		throw new Error(
			`secret.key is not a ${KEY_BYTES}-byte key; restore it from a backup or delete it (secrets stored with it become unreadable)`,
		);
	return key;
}

/**
 * AES-256-GCM with the key in a file (`<dataDir>/secret.key`, mode 600).
 * A blob is `v1:<iv>:<ciphertext + tag>`, all base64url; every call uses a
 * fresh random IV. Decrypting with another key or a changed blob rejects.
 */
export function createSecrets(keyPath: string): Secrets {
	const key = loadKey(keyPath);
	return {
		async encrypt(plain) {
			const iv = randomBytes(IV_BYTES);
			const cipher = createCipheriv("aes-256-gcm", key, iv);
			const body = Buffer.concat([
				cipher.update(plain, "utf8"),
				cipher.final(),
				cipher.getAuthTag(),
			]);
			return `${VERSION}:${iv.toString("base64url")}:${body.toString("base64url")}`;
		},
		async decrypt(blob) {
			const [version, ivPart, bodyPart, extra] = blob.split(":");
			if (version !== VERSION || !ivPart || bodyPart === undefined || extra)
				throw new Error("Unreadable secret");
			const iv = Buffer.from(ivPart, "base64url");
			const body = Buffer.from(bodyPart, "base64url");
			if (iv.length !== IV_BYTES || body.length < TAG_BYTES)
				throw new Error("Unreadable secret");
			const decipher = createDecipheriv("aes-256-gcm", key, iv);
			decipher.setAuthTag(body.subarray(body.length - TAG_BYTES));
			return Buffer.concat([
				decipher.update(body.subarray(0, body.length - TAG_BYTES)),
				decipher.final(),
			]).toString("utf8");
		},
	};
}
