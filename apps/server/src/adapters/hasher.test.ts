import { describe, expect, it } from "vitest";
import { scryptHasher } from "./hasher";

describe("scryptHasher", () => {
	it("verifies the right password and rejects another", async () => {
		const stored = await scryptHasher.hash("correct horse");
		expect(await scryptHasher.verify("correct horse", stored)).toBe(true);
		expect(await scryptHasher.verify("wrong", stored)).toBe(false);
	});

	it("uses the documented format with a fresh salt each time", async () => {
		const a = await scryptHasher.hash("pw");
		const b = await scryptHasher.hash("pw");
		expect(a).toMatch(
			/^scrypt\$16384\$8\$1\$[A-Za-z0-9+/]+=*\$[A-Za-z0-9+/]+=*$/,
		);
		expect(a).not.toBe(b);
		const [, , , , salt, hash] = a.split("$");
		expect(Buffer.from(salt ?? "", "base64")).toHaveLength(16);
		expect(Buffer.from(hash ?? "", "base64")).toHaveLength(64);
	});

	it("returns false, without throwing, for corrupt input", async () => {
		for (const stored of [
			"",
			"garbage",
			"scrypt$16384$8$1$abc",
			"scrypt$1$1$1$AAAA$AAAA",
			"scrypt$16384$8$1$$",
			"bcrypt$16384$8$1$AAAA$AAAA",
		]) {
			expect(await scryptHasher.verify("pw", stored)).toBe(false);
		}
	});
});
