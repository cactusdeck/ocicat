import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "../../api/client";
import { activateLocale, t } from "../../i18n";
import { describeError } from "./validation";

describe("describeError", () => {
	beforeEach(async () => {
		await activateLocale("es");
	});

	it.each([
		["too_large", 413, "errors.tooLarge"],
		["timeout", 408, "errors.timeout"],
		["storage_full", 507, "errors.storageFull"],
	] as const)("shows %s with its own translated text", (code, status, key) => {
		const err = new ApiError(code, "mensaje del servidor", status);
		expect(describeError(err)).toEqual({ form: t(key) });
		expect(t(key)).not.toBe(key);
	});

	it("translates them in English too", async () => {
		await activateLocale("en");
		expect(describeError(new ApiError("too_large", "x", 413)).form).toMatch(
			/too large/i,
		);
		expect(describeError(new ApiError("timeout", "x", 408)).form).toMatch(
			/too long/i,
		);
	});
});
