import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../testing";
import { createDiskFileStore } from "./files";

const store = () => {
	const dir = join(tempDir(), "files");
	return { dir, files: createDiskFileStore(dir) };
};

describe("createDiskFileStore", () => {
	it("round-trips bytes under <first two chars>/<key>", async () => {
		const { dir, files } = store();
		const key = randomUUID();
		await files.put(key, new Uint8Array([1, 2, 3]));
		expect(existsSync(join(dir, key.slice(0, 2), key))).toBe(true);
		expect(Array.from((await files.get(key)) ?? [])).toEqual([1, 2, 3]);
		await files.put(key, new Uint8Array([4]));
		expect(Array.from((await files.get(key)) ?? [])).toEqual([4]);
	});

	it("returns null for a key that is not there and deletes quietly", async () => {
		const { files } = store();
		const key = randomUUID();
		expect(await files.get(key)).toBeNull();
		await files.delete(key);
		await files.put(key, new Uint8Array([1]));
		await files.delete(key);
		expect(await files.get(key)).toBeNull();
	});

	it("leaves no temporary files behind", async () => {
		const { dir, files } = store();
		const key = randomUUID();
		await files.put(key, new Uint8Array([1]));
		expect(readdirSync(join(dir, key.slice(0, 2)))).toEqual([key]);
	});

	it.each([
		"../x",
		"..%2Fx",
		"/etc/passwd",
		"a/b",
		"a\\b",
		"",
		"x",
		`${randomUUID()}/..`,
		`${randomUUID()}\u0000`,
		randomUUID().toUpperCase().replace("-", "/"),
	])("refuses the key %j in every operation", async (key) => {
		const { files } = store();
		await expect(files.put(key, new Uint8Array([1]))).rejects.toThrow();
		await expect(files.get(key)).rejects.toThrow();
		await expect(files.delete(key)).rejects.toThrow();
	});

	it("will not follow a shard directory that points outside the files directory", async () => {
		const { dir, files } = store();
		const outside = tempDir();
		const key = randomUUID();
		mkdirSync(dir, { recursive: true });
		symlinkSync(outside, join(dir, key.slice(0, 2)));
		await expect(files.put(key, new Uint8Array([1]))).rejects.toThrow();
		expect(readdirSync(outside)).toEqual([]);
		await expect(files.get(key)).rejects.toThrow();
		await expect(files.delete(key)).rejects.toThrow();
	});
});
