import { describe, expect, it } from "vitest";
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
});
