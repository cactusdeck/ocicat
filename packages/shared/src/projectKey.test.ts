import { describe, expect, it } from "vitest";
import { suggestProjectKey } from "./projectKey";
import { ProjectKey } from "./schemas/project";

describe("suggestProjectKey", () => {
	it("uses the first three letters of a single word", () => {
		expect(suggestProjectKey("Pulso", [])).toBe("PUL");
	});
	it("uses initials of up to three words", () => {
		expect(suggestProjectKey("Pulso Web App", [])).toBe("PWA");
		expect(suggestProjectKey("Diseño gráfico", [])).toBe("DG");
	});
	it("falls back to PRJ when too little is left", () => {
		expect(suggestProjectKey("3D", [])).toBe("PRJ");
		expect(suggestProjectKey("", [])).toBe("PRJ");
	});
	it("appends a number until free", () => {
		expect(suggestProjectKey("Pulso", ["PUL"])).toBe("PUL2");
		expect(suggestProjectKey("Pulso", ["PUL", "PUL2"])).toBe("PUL3");
	});
});

describe("ProjectKey", () => {
	it("trims and uppercases", () => {
		expect(ProjectKey.parse(" pul ")).toBe("PUL");
	});
	it("rejects bad keys", () => {
		expect(ProjectKey.safeParse("P").success).toBe(false);
		expect(ProjectKey.safeParse("1AB").success).toBe(false);
		expect(ProjectKey.safeParse("PULSOWEBAPP").success).toBe(false);
	});
});
