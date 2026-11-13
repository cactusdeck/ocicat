import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { PasswordHasher } from "@cactusdeck/pulso-core";

const N = 16384;
const R = 8;
const P = 1;
const SALT_BYTES = 16;
const KEY_BYTES = 64;

function derive(password: string, salt: Buffer): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		scrypt(
			password.normalize("NFKC"),
			salt,
			KEY_BYTES,
			{ N, r: R, p: P },
			(err, key) => (err ? reject(err) : resolve(key)),
		);
	});
}

/** `scrypt$N$r$p$<salt b64>$<hash b64>`; `verify` never throws on bad input. */
export const scryptHasher: PasswordHasher = {
	async hash(pw) {
		const salt = randomBytes(SALT_BYTES);
		const key = await derive(pw, salt);
		return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
	},

	async verify(pw, stored) {
		const parts = stored.split("$");
		const [scheme, n, r, p, saltB64, hashB64] = parts;
		if (
			parts.length !== 6 ||
			scheme !== "scrypt" ||
			n !== String(N) ||
			r !== String(R) ||
			p !== String(P) ||
			!saltB64 ||
			!hashB64
		) {
			return false;
		}
		const salt = Buffer.from(saltB64, "base64");
		const expected = Buffer.from(hashB64, "base64");
		if (salt.length !== SALT_BYTES || expected.length !== KEY_BYTES) {
			return false;
		}
		try {
			return timingSafeEqual(await derive(pw, salt), expected);
		} catch {
			return false;
		}
	},
};
