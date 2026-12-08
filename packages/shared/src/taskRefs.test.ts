import { describe, expect, it } from "vitest";
import { extractTaskRefs } from "./taskRefs";

const keys = new Set(["PUL", "WEB"]);

describe("extractTaskRefs", () => {
	it("finds a key of the workspace in a title, a body, a branch and a commit message", () => {
		expect(extractTaskRefs("PUL-12 fix the login", keys)).toEqual([
			{ key: "PUL", number: 12 },
		]);
		expect(
			extractTaskRefs("Closes PUL-12.\n\nAlso touches (WEB-3).", keys),
		).toEqual([
			{ key: "PUL", number: 12 },
			{ key: "WEB", number: 3 },
		]);
		expect(extractTaskRefs("feat/pul-12-something", keys)).toEqual([
			{ key: "PUL", number: 12 },
		]);
		expect(extractTaskRefs("fix: login (pul-12, PUL-13)", keys)).toEqual([
			{ key: "PUL", number: 12 },
			{ key: "PUL", number: 13 },
		]);
	});

	it("never inside an address, a longer number or a longer word", () => {
		expect(extractTaskRefs("ver https://x/PUL-12", keys)).toEqual([]);
		expect(extractTaskRefs("ver http://x.test/a?ref=PUL-12", keys)).toEqual([]);
		expect(extractTaskRefs("PUL-123", keys)).toEqual([
			{ key: "PUL", number: 123 },
		]);
		expect(extractTaskRefs("PUL-123", keys).some((r) => r.number === 12)).toBe(
			false,
		);
		expect(extractTaskRefs("XPUL-12 PUL1-2 PUL12", keys)).toEqual([]);
		expect(extractTaskRefs("CVE-2024-1234", keys)).toEqual([]);
		expect(extractTaskRefs("CVE-2024-1234", new Set(["CVE"]))).toEqual([
			{ key: "CVE", number: 2024 },
		]);
	});

	it("counts each reference once and stops at the maximum", () => {
		expect(extractTaskRefs("PUL-1 pul-1 PUL-1", keys)).toEqual([
			{ key: "PUL", number: 1 },
		]);
		const many = Array.from({ length: 30 }, (_, i) => `PUL-${i + 1}`).join(" ");
		const found = extractTaskRefs(many, keys);
		expect(found).toHaveLength(20);
		expect(found[19]).toEqual({ key: "PUL", number: 20 });
		expect(extractTaskRefs(many, keys, 3)).toHaveLength(3);
	});

	it("knows only the keys it is given (current and older ones alike)", () => {
		expect(extractTaskRefs("OLD-4 y PUL-5", new Set(["OLD"]))).toEqual([
			{ key: "OLD", number: 4 },
		]);
		expect(extractTaskRefs("PUL-5", new Set())).toEqual([]);
		expect(extractTaskRefs("", keys)).toEqual([]);
	});
});
