import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type { Config } from "./config";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** A temp directory removed after the current test. */
export function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "pulso-server-test-"));
	dirs.push(dir);
	return dir;
}

export function testConfig(overrides: Partial<Config> = {}): Config {
	return {
		publicUrl: "https://pulso.test",
		port: 3000,
		dataDir: join(tempDir(), "data"),
		smtp: null,
		google: null,
		github: null,
		webDir: null,
		trustProxy: false,
		s3: null,
		inDocker: false,
		minFreeBytes: 512 * 1024 * 1024,
		...overrides,
	};
}
