import { describe, expect, it } from "vitest";
import { newId, randomToken, sha256Hex } from "./crypto";

describe("crypto adapter", () => {
	it("randomToken is 32 random bytes as base64url", () => {
		const token = randomToken();
		expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(randomToken()).not.toBe(token);
	});

	it("sha256Hex matches a known digest", async () => {
		expect(await sha256Hex("abc")).toBe(
			"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
		);
	});

	it("newId is a uuid", () => {
		expect(newId()).toMatch(/^[0-9a-f-]{36}$/);
	});
});
