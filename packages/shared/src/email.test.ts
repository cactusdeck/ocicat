import { expect, it } from "vitest";
import { normalizeEmail } from "./email";

it("trims and lowercases", () => {
	expect(normalizeEmail(" Ana@Team.COM ")).toBe("ana@team.com");
});
