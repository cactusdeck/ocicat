import { describe, expect, it } from "vitest";
import { Slug } from "./schemas/common";
import { slugify } from "./slug";

describe("slugify", () => {
	it("strips accents and lowercases", () => {
		expect(slugify("Mi Espacio Ñandú")).toBe("mi-espacio-nandu");
	});
	it("collapses and trims separators", () => {
		expect(slugify("  --Hello,   World!!  ")).toBe("hello-world");
	});
	it("caps at 40 without a trailing dash", () => {
		const out = slugify(`${"a".repeat(39)} bbbb`);
		expect(out.length).toBeLessThanOrEqual(40);
		expect(out.endsWith("-")).toBe(false);
	});
	it("returns empty for no alphanumerics", () => {
		expect(slugify("¡¡!!")).toBe("");
	});
	it("strips every combining mark written as a decomposed accent", () => {
		expect(slugify("Cafe\u0301 Nin\u0303o")).toBe("cafe-nino");
	});
	it("never returns a UUID-shaped slug", () => {
		expect(slugify("12345678 1234 1234 1234 123456789012")).toBe("");
	});
});

describe("Slug", () => {
	it("accepts ordinary slugs", () => {
		expect(Slug.safeParse("mi-equipo").success).toBe(true);
	});
	it("rejects a UUID-shaped slug", () => {
		expect(Slug.safeParse("0b5a8f0e-3c1d-4e7a-9f2b-6d4c8a1e5f30").success).toBe(
			false,
		);
	});
});
