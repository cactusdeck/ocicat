import { describe, expect, it } from "vitest";
import {
	bodyTimeout,
	emptyBody,
	HTTP_STATUS,
	PulsoError,
	tooLarge,
} from "./errors";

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
			too_large: 413,
			timeout: 408,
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

describe("upload body errors", () => {
	it("names the limit in MB or KB", () => {
		expect(tooLarge(25 * 1024 * 1024)).toMatchObject({
			code: "too_large",
			message: "El archivo supera el máximo de 25 MB",
			details: { field: "file", max: 25 * 1024 * 1024 },
		});
		expect(tooLarge(512 * 1024).message).toBe(
			"El archivo supera el máximo de 512 KB",
		);
	});

	it("words a slow and an empty body", () => {
		expect(bodyTimeout()).toMatchObject({
			code: "timeout",
			message: "La subida tardó demasiado en llegar. Inténtalo de nuevo.",
		});
		expect(emptyBody()).toMatchObject({
			code: "validation",
			message: "El archivo está vacío",
			details: { field: "file" },
		});
	});
});
