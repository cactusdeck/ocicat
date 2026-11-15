import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildCtx } from "./ctx";
import { openDatabase } from "./db";
import { testConfig } from "./testing";
import { startFakeS3 } from "./testing/fakeS3";

describe("buildCtx secrets", () => {
	it("creates <dataDir>/secret.key (600) and offers a working secrets port", async () => {
		const config = testConfig();
		const { db, close } = await openDatabase(config);
		try {
			const ctx = buildCtx(config, db);
			const path = join(config.dataDir, "secret.key");
			expect(existsSync(path)).toBe(true);
			expect(statSync(path).mode & 0o777).toBe(0o600);
			const blob = await ctx.secrets.encrypt("whsec_1");
			expect(blob).not.toContain("whsec_1");
			expect(await ctx.secrets.decrypt(blob)).toBe("whsec_1");
			// A second build in the same data dir reads the same key.
			expect(await buildCtx(config, db).secrets.decrypt(blob)).toBe("whsec_1");
		} finally {
			await close();
		}
	});
});

describe("buildCtx files", () => {
	it("the disk store keeps PULSO_MIN_FREE_MB free (minFreeBytes)", async () => {
		const config = testConfig({ minFreeBytes: Number.MAX_SAFE_INTEGER });
		const { db, close } = await openDatabase(config);
		try {
			const err = await buildCtx(config, db)
				.files.put(randomUUID(), new Uint8Array([1]))
				.catch((e: unknown) => e);
			expect((err as { code?: string }).code).toBe("storage_full");
			const roomy = testConfig({ minFreeBytes: 0 });
			const other = await openDatabase(roomy);
			try {
				await buildCtx(roomy, other.db).files.put(
					randomUUID(),
					new Uint8Array([1]),
				);
			} finally {
				await other.close();
			}
		} finally {
			await close();
		}
	});

	it("keeps files on disk without PULSO_S3_*, and in the bucket with them", async () => {
		const fake = await startFakeS3({
			bucket: "b",
			accessKeyId: "AK",
			secretAccessKey: "SK",
			region: "auto",
		});
		const config = testConfig({
			s3: {
				endpoint: fake.endpoint,
				bucket: "b",
				region: "auto",
				accessKeyId: "AK",
				secretAccessKey: "SK",
				prefix: "pulso/",
				pathStyle: true,
			},
		});
		const { db, close } = await openDatabase(config);
		try {
			const key = randomUUID();
			await buildCtx(config, db).files.put(key, new Uint8Array([1]));
			expect(fake.objects.has(`pulso/${key}`)).toBe(true);
			expect(existsSync(join(config.dataDir, "files"))).toBe(false);
		} finally {
			await close();
			await fake.close();
		}
	});
});
