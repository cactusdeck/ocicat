import { describe, expect, it } from "vitest";
import { suggestProjectKey } from "./projectKey";
import { ProjectKey } from "./schemas/project";

describe("suggestProjectKey", () => {
	it("uses the first three letters of a single word", () => {
		expect(suggestProjectKey("Ocicat", [])).toBe("OCI");
	});
	it("uses initials of up to three words", () => {
		expect(suggestProjectKey("Ocicat Web App", [])).toBe("OWA");
		expect(suggestProjectKey("Diseño gráfico", [])).toBe("DG");
	});
	it("falls back to PRJ when too little is left", () => {
		expect(suggestProjectKey("3D", [])).toBe("PRJ");
		expect(suggestProjectKey("", [])).toBe("PRJ");
	});
	it("appends a number until free", () => {
		expect(suggestProjectKey("Ocicat", ["OCI"])).toBe("OCI2");
		expect(suggestProjectKey("Ocicat", ["OCI", "OCI2"])).toBe("OCI3");
	});
});

describe("ProjectKey", () => {
	it("trims and uppercases", () => {
		expect(ProjectKey.parse(" pul ")).toBe("PUL");
	});
	it("rejects bad keys", () => {
		expect(ProjectKey.safeParse("P").success).toBe(false);
		expect(ProjectKey.safeParse("1AB").success).toBe(false);
		expect(ProjectKey.safeParse("OCICATWEBAPP").success).toBe(false);
	});
});
