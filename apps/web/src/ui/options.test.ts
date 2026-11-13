import { COLOR_NAMES, PROJECT_ICONS } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { COLOR_OPTIONS, ICON_OPTIONS } from "./options";

describe("picker options", () => {
	it("match the shared lists, in the same order", () => {
		expect([...COLOR_OPTIONS]).toEqual([...COLOR_NAMES]);
		expect([...ICON_OPTIONS]).toEqual([...PROJECT_ICONS]);
	});
});
