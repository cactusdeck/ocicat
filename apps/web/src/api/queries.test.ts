import { describe, expect, it } from "vitest";
import { ApiError } from "./client";
import { shouldRetry } from "./queries";

describe("shouldRetry", () => {
	const err = (status: number) => new ApiError("unknown", "y", status);
	it("never retries 4xx", () => {
		expect(shouldRetry(0, err(401))).toBe(false);
		expect(shouldRetry(0, err(409))).toBe(false);
	});
	it("retries network and 5xx twice", () => {
		expect(shouldRetry(0, err(0))).toBe(true);
		expect(shouldRetry(1, err(503))).toBe(true);
		expect(shouldRetry(2, err(503))).toBe(false);
	});
});
