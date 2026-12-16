import { describe, expect, it } from "vitest";
import {
	CLAIM_TTL_MS,
	formatToken,
	MAX_TOKENS_PER_USER,
	MCP_LIST_MAX,
	MCP_TEXT_MAX,
	parseToken,
	stripToTokenAlphabet,
	TOKEN_KINDS,
	TOKEN_PREFIX_LENGTH,
	TOKEN_REQUESTS_PER_MIN,
	TOKEN_SCOPES,
	TOKEN_SECRET_LENGTH,
	TOOL_CALLS_PER_MIN,
	TOOL_CALLS_PER_TOKEN_PER_MIN,
	tokensEqual,
	truncateByCodePoints,
} from "./index";

const prefix = "aB3dE5gH";
const secret = "a".repeat(16) + "Z9".repeat(8);

describe("token format", () => {
	it("exposes the limits", () => {
		expect(TOKEN_KINDS).toEqual(["pat", "oat", "ort"]);
		expect(TOKEN_SCOPES).toEqual(["read", "write"]);
		expect(MAX_TOKENS_PER_USER).toBe(50);
		expect(MCP_LIST_MAX).toBe(50);
		expect(MCP_TEXT_MAX).toBe(2000);
		expect(CLAIM_TTL_MS).toBe(1_800_000);
		expect(TOKEN_PREFIX_LENGTH).toBe(8);
		expect(TOKEN_SECRET_LENGTH).toBe(32);
		expect(TOOL_CALLS_PER_MIN).toBe(60);
		expect(TOOL_CALLS_PER_TOKEN_PER_MIN).toBe(120);
		expect(TOKEN_REQUESTS_PER_MIN).toBe(600);
	});

	it.each(TOKEN_KINDS)("round-trips a %s token", (kind) => {
		const s = formatToken(kind, prefix, secret);
		expect(s).toBe(`ocicat_${kind}_${prefix}_${secret}`);
		expect(parseToken(s)).toEqual({ kind, prefix, secret });
	});

	it.each([
		"",
		"hello",
		`ocicat_xxx_aB3dE5gH_${"a".repeat(32)}`,
		`ocicat_pat_short_${"a".repeat(32)}`,
		`ocicat_pat_aB3dE5gH_${"a".repeat(31)}`,
		`ocicat_pat_aB3dE5gH_${"a".repeat(33)}`,
		`ocicat_pat_aB3dE5g-_${"a".repeat(32)}`,
		`ocicat_pat_aB3dE5gH_${"a".repeat(31)}_`,
		` ocicat_pat_aB3dE5gH_${"a".repeat(32)}`,
		`ocicat_pat_aB3dE5gH_${"a".repeat(32)}\n`,
	])("rejects %j", (s) => {
		expect(parseToken(s)).toBeNull();
	});

	it("formats and parses ocicat_pat_, ocicat_oat_, ocicat_ort_; a string with any other prefix does not parse", () => {
		for (const kind of TOKEN_KINDS) {
			const s = formatToken(kind, prefix, secret);
			expect(s.startsWith(`ocicat_${kind}_`)).toBe(true);
			expect(parseToken(`ocicat_${kind}_${prefix}_${secret}`)).toEqual({
				kind,
				prefix,
				secret,
			});
			for (const head of ["Ocicat", "OCICAT", "ocica", "xocicat", "other", ""])
				expect(parseToken(`${head}_${kind}_${prefix}_${secret}`)).toBeNull();
			expect(parseToken(`ocicat-${kind}_${prefix}_${secret}`)).toBeNull();
		}
	});

	it("formatToken throws on a part outside the alphabet or length", () => {
		expect(() => formatToken("pat", "bad_prefix", secret)).toThrow();
		expect(() => formatToken("pat", prefix, `x-${"a".repeat(30)}`)).toThrow();
		expect(() => formatToken("pat", prefix, "a".repeat(31))).toThrow();
	});

	it("stripToTokenAlphabet drops base64url punctuation", () => {
		expect(stripToTokenAlphabet("a_b-c=D9")).toBe("abcD9");
	});

	it("tokensEqual compares equal-length hashes without short-circuit", () => {
		expect(tokensEqual("abcdef", "abcdef")).toBe(true);
		expect(tokensEqual("abcdef", "abcdeg")).toBe(false);
		expect(tokensEqual("abcdef", "abcde")).toBe(false);
		expect(tokensEqual("", "")).toBe(true);
	});

	it("truncateByCodePoints never splits a surrogate pair", () => {
		const s = "ab\u{1F600}cd";
		expect(truncateByCodePoints(s, 3)).toEqual({
			text: "ab\u{1F600}",
			truncated: true,
			total: 5,
		});
		expect(truncateByCodePoints(s, 2).text).toBe("ab");
		expect(truncateByCodePoints(s, 5)).toEqual({
			text: s,
			truncated: false,
			total: 5,
		});
	});
});
