import { describe, expect, it } from "vitest";
import { listenErrorMessage } from "./listenError";

const withCode = (code: string) => Object.assign(new Error("x"), { code });

describe("listenErrorMessage", () => {
	it("explains a port already in use", () => {
		expect(listenErrorMessage(withCode("EADDRINUSE"), 3000)).toBe(
			"Port 3000 is already in use. Change PORT or stop the other program.",
		);
	});

	it("explains missing permission", () => {
		expect(listenErrorMessage(withCode("EACCES"), 80)).toBe(
			"No permission to use port 80.",
		);
	});

	it("returns null for anything else", () => {
		expect(listenErrorMessage(withCode("EOTHER"), 1)).toBeNull();
		expect(listenErrorMessage(new Error("x"), 1)).toBeNull();
		expect(listenErrorMessage("nope", 1)).toBeNull();
	});
});
