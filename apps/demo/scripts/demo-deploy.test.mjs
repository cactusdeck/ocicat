import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test, vi } from "vitest";
import { main, SITE_ID_ENV } from "./demo-deploy.mjs";

const dist = mkdtempSync(join(tmpdir(), "demo-dist-"));
for (const file of [
	"index.html",
	"sw.js",
	"_headers",
	"_redirects",
	"robots.txt",
	"seed/seed.json",
]) {
	mkdirSync(dirname(join(dist, file)), { recursive: true });
	writeFileSync(join(dist, file), "x");
}
afterAll(() => rmSync(dist, { recursive: true, force: true }));

const spies = (env = {}) => {
	const lines = [];
	return {
		lines,
		options: {
			dist,
			env,
			log: (line) => lines.push(line),
			fetchFn: vi.fn(async () => Response.json({ id: "d1", state: "ready" })),
			readToken: vi.fn(() => "not-a-real-token"),
		},
	};
};

describe("demo-deploy", () => {
	test("without --deploy it lists the files and never calls fetch", async () => {
		const { lines, options } = spies({ [SITE_ID_ENV]: "site-1" });
		await main([], options);
		expect(options.fetchFn).not.toHaveBeenCalled();
		expect(options.readToken).not.toHaveBeenCalled();
		expect(lines.join("\n")).toContain("sw.js");
		expect(lines.join("\n")).toMatch(/6 files, 0\.00 MB/);
		expect(lines.at(-1)).toBe("Dry run: nothing was sent.");
	});

	test("--deploy without the site id fails before the token is read", async () => {
		const { options } = spies();
		await expect(main(["--deploy"], options)).rejects.toThrow(SITE_ID_ENV);
		expect(options.readToken).not.toHaveBeenCalled();
		expect(options.fetchFn).not.toHaveBeenCalled();
	});

	test("--deploy with the id posts one zip to that site", async () => {
		const { options } = spies({ [SITE_ID_ENV]: "site-1" });
		await main(["--deploy"], options);
		expect(options.fetchFn).toHaveBeenCalledTimes(1);
		expect(options.fetchFn.mock.calls[0][0]).toBe(
			"https://api.netlify.com/api/v1/sites/site-1/deploys",
		);
	});

	test("a folder without the host's rules, or an unknown flag, is refused", async () => {
		const empty = mkdtempSync(join(tmpdir(), "demo-empty-"));
		try {
			await expect(
				main([], { ...spies().options, dist: empty }),
			).rejects.toThrow(/missing: index\.html/);
		} finally {
			rmSync(empty, { recursive: true, force: true });
		}
		await expect(main(["--prod"], spies().options)).rejects.toThrow(/Unknown/);
	});
});
