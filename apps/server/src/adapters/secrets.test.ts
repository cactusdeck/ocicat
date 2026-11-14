import { randomBytes } from "node:crypto";
import {
	chmodSync,
	existsSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../testing";
import { createSecrets } from "./secrets";

const keyPath = () => join(tempDir(), "data", "secret.key");

describe("createSecrets (AES-256-GCM, key file)", () => {
	it("creates <dir>/secret.key with 32 bytes and mode 600, once", () => {
		const path = keyPath();
		createSecrets(path);
		expect(existsSync(path)).toBe(true);
		expect(statSync(path).mode & 0o777).toBe(0o600);
		const key = readFileSync(path);
		createSecrets(path);
		expect(readFileSync(path).equals(key)).toBe(true);
		expect(Buffer.from(key.toString("utf8").trim(), "base64url")).toHaveLength(
			32,
		);
	});

	it("round-trips text (empty and non-ASCII too); the blob hides it and differs each time", async () => {
		const secrets = createSecrets(keyPath());
		for (const plain of ["", "whsec_abc123", "ñandú ✓ 日本"]) {
			const a = await secrets.encrypt(plain);
			const b = await secrets.encrypt(plain);
			expect(a).not.toBe(b);
			expect(a).not.toContain(plain === "" ? "§" : plain);
			expect(await secrets.decrypt(a)).toBe(plain);
		}
	});

	it("a second instance on the same file reads what the first wrote", async () => {
		const path = keyPath();
		const blob = await createSecrets(path).encrypt("shared");
		expect(await createSecrets(path).decrypt(blob)).toBe("shared");
	});

	it("rejects a blob made with another key, a tampered blob and garbage", async () => {
		const secrets = createSecrets(keyPath());
		const foreign = await createSecrets(keyPath()).encrypt("x");
		await expect(secrets.decrypt(foreign)).rejects.toThrow();
		const blob = await secrets.encrypt("hello");
		const parts = blob.split(":");
		const ct = Buffer.from(parts[2] ?? "", "base64url");
		ct[0] = (ct[0] ?? 0) ^ 1;
		parts[2] = ct.toString("base64url");
		await expect(secrets.decrypt(parts.join(":"))).rejects.toThrow();
		await expect(secrets.decrypt("")).rejects.toThrow();
		await expect(secrets.decrypt("v1:abc")).rejects.toThrow();
		await expect(secrets.decrypt("v9:a:b")).rejects.toThrow();
	});

	it("tightens a loose key file to 600 and refuses a key of the wrong size", () => {
		const path = keyPath();
		createSecrets(path);
		chmodSync(path, 0o644);
		createSecrets(path);
		expect(statSync(path).mode & 0o777).toBe(0o600);
		writeFileSync(path, randomBytes(8).toString("base64url"), { mode: 0o600 });
		expect(() => createSecrets(path)).toThrow(/secret\.key/);
	});
});
