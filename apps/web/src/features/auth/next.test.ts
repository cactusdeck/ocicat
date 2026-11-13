import { describe, expect, it } from "vitest";
import { safeNext } from "./next";

describe("safeNext", () => {
	it.each([
		"/\t/evil.com",
		"/%09/evil.com",
		"//evil.com",
		"/\\evil.com",
		"/%5Cevil.com",
		"/%2F/evil.com",
		"/a\nb",
		"/\u0000x",
		"/ok\\still-bad",
		"https://evil.com",
		"evil.com",
		"",
	])("rejects %j", (value) => {
		expect(safeNext(value)).toBeNull();
	});

	it.each([
		"/",
		"/w/acme",
		"/w/acme/settings/members?x=1#top",
		"/invite/abc_DEF-123",
	])("keeps %j", (value) => {
		expect(safeNext(value)).toBe(value);
	});

	it("handles missing values", () => {
		expect(safeNext(null)).toBeNull();
		expect(safeNext(undefined)).toBeNull();
	});
});
