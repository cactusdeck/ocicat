import { createHash, generateKeyPairSync } from "node:crypto";
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { decodeStrict, kidOf, TRUSTED_KEYS } from "./keys";
import { makeTestKeys } from "./testing";

// Which keys a release trusts is `pnpm release:check --production`'s question (one per family at
// least); these hold for the lists as they are, empty or with the release's public keys.
describe("TRUSTED_KEYS", () => {
	it("has the two families only, and cannot be changed at run time", () => {
		expect(Object.keys(TRUSTED_KEYS).sort()).toEqual(["license", "module"]);
		expect(Object.isFrozen(TRUSTED_KEYS)).toBe(true);
		expect(Object.isFrozen(TRUSTED_KEYS.license)).toBe(true);
		expect(Object.isFrozen(TRUSTED_KEYS.module)).toBe(true);
		for (const entry of [...TRUSTED_KEYS.license, ...TRUSTED_KEYS.module])
			expect(Object.isFrozen(entry)).toBe(true);
	});

	it("every entry's kid is the one its public key gives", () => {
		for (const entry of [...TRUSTED_KEYS.license, ...TRUSTED_KEYS.module])
			expect(kidOf(entry.publicKey)).toBe(entry.kid);
	});

	it("no key is listed twice, nor in both families", () => {
		const kids = [...TRUSTED_KEYS.license, ...TRUSTED_KEYS.module].map(
			(entry) => entry.kid,
		);
		expect(new Set(kids).size).toBe(kids.length);
	});
});

describe("kidOf", () => {
	it("is the first 16 base64url characters of sha256 of the 32 raw bytes", () => {
		const { publicKey } = generateKeyPairSync("ed25519");
		const x = publicKey.export({ format: "jwk" }).x as string;
		const raw = Buffer.from(x, "base64url");
		expect(raw).toHaveLength(32);
		expect(kidOf(x)).toBe(
			createHash("sha256").update(raw).digest("base64url").slice(0, 16),
		);
		expect(kidOf(x)).toMatch(/^[A-Za-z0-9_-]{16}$/);
	});

	it("refuses what is not 32 raw bytes in strict base64url", () => {
		expect(() => kidOf("abc")).toThrow();
		expect(() => kidOf(`${"A".repeat(43)}=`)).toThrow();
	});
});

describe("decodeStrict", () => {
	it("decodes canonical base64 and base64url", () => {
		expect(Buffer.from(decodeStrict("aGVsbG8=", "base64") ?? [])).toEqual(
			Buffer.from("hello"),
		);
		expect(Buffer.from(decodeStrict("aGVsbG8", "base64url") ?? [])).toEqual(
			Buffer.from("hello"),
		);
		expect(decodeStrict("", "base64")).toEqual(new Uint8Array());
	});

	it.each([
		["garbage after the data", "aGVsbG8=!!", "base64"],
		["a missing pad", "aGVsbG8", "base64"],
		["a space", "aGVs bG8=", "base64"],
		["a line break", "aGVs\nbG8=", "base64"],
		["base64url characters", "-_8=", "base64"],
		["non-zero trailing bits", "aGVsbG9=", "base64"],
		["padding", "aGVsbG8=", "base64url"],
		["base64 characters", "+/8", "base64url"],
		["garbage", "aGVsbG8!", "base64url"],
		["non-zero trailing bits", "aGVsbG9", "base64url"],
	] as const)("rejects %s (%j as %s)", (_, text, encoding) => {
		expect(decodeStrict(text, encoding)).toBeNull();
	});
});

describe("makeTestKeys", () => {
	it("makes one pair per family, trusted by kid, and never shows a private key", () => {
		const keys = makeTestKeys();
		expect(keys.license.kid).not.toBe(keys.module.kid);
		expect(keys.trusted).toEqual({
			license: [{ kid: keys.license.kid, publicKey: keys.license.publicKey }],
			module: [{ kid: keys.module.kid, publicKey: keys.module.publicKey }],
		});
		expect(kidOf(keys.license.publicKey)).toBe(keys.license.kid);
		const pkcs8 = keys.license.privateKey
			.export({ format: "der", type: "pkcs8" })
			.toString("base64");
		const shown = `${inspect(keys, { depth: 9 })}${JSON.stringify(keys)}`;
		expect(shown.includes(pkcs8)).toBe(false);
		expect(shown.includes(pkcs8.slice(-43))).toBe(false);
	});
});
