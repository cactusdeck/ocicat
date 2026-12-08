import { describe, expect, it } from "vitest";
import { extractMentionIds, MENTION_SOURCE } from "./mentions";
import { generateKeyBetween, generateNKeysBetween } from "./rank";
import { normalizeSearch } from "./text";

describe("extractMentionIds", () => {
	it("returns unique ids in order of appearance", () => {
		expect(extractMentionIds("hello <@u1> and <@u2> <@u1>")).toEqual([
			"u1",
			"u2",
		]);
	});
	it("ignores malformed mentions and works repeatedly", () => {
		expect(extractMentionIds("<@> @u1 <@a b>")).toEqual([]);
		expect(extractMentionIds("<@u1>")).toEqual(["u1"]);
		expect(extractMentionIds("<@u1>")).toEqual(["u1"]);
	});
});

describe("MENTION_SOURCE", () => {
	it("is the shape extractMentionIds reads, and rejects underscores", () => {
		const re = new RegExp(`^${MENTION_SOURCE}`);
		expect(re.exec("<@u-1>")?.[1]).toBe("u-1");
		expect(re.test("<@a_b>")).toBe(false);
		expect(extractMentionIds("<@a_b>")).toEqual([]);
	});
});

describe("normalizeSearch", () => {
	it("strips diacritics, lowercases and collapses spaces", () => {
		expect(normalizeSearch("  Árbol  LOGÍN ")).toBe("arbol login");
	});
});

describe("rank", () => {
	it("generates keys strictly between", () => {
		const k = generateKeyBetween("a0", "a1");
		expect(k > "a0" && k < "a1").toBe(true);
		const many = generateNKeysBetween(null, null, 3);
		expect([...many].sort()).toEqual(many);
	});
});
