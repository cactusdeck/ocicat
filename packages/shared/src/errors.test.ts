import { describe, expect, it } from "vitest";
import { HTTP_STATUS, PulsoError } from "./errors";

describe("errors", () => {
	it("maps expired to 410", () => {
		expect(HTTP_STATUS.expired).toBe(410);
	});

	it("maps every code to its status", () => {
		expect(HTTP_STATUS).toEqual({
			unauthenticated: 401,
			forbidden: 403,
			not_found: 404,
			conflict: 409,
			validation: 422,
			rate_limited: 429,
			expired: 410,
			setup_token_required: 403,
			storage_full: 507,
		});
	});

	it("carries code, message and details", () => {
		const err = new PulsoError("validation", "bad", { field: "x" });
		expect(err).toBeInstanceOf(Error);
		expect(err.code).toBe("validation");
		expect(err.message).toBe("bad");
		expect(err.details).toEqual({ field: "x" });
	});
});
