import { expect, it } from "vitest";
import { normalizeEmail } from "./email";

it("trims and lowercases", () => {
	expect(normalizeEmail(" Ana@Equipo.COM ")).toBe("ana@equipo.com");
});
