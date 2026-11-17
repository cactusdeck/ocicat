import { describe, expect, it } from "vitest";
import { checkImageFile } from "./imageFile";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const GIF = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61];
const file = (bytes: number[], size = 64, type = "image/png") => {
	const data = new Uint8Array(size);
	data.set(bytes);
	return new File([data], "x.png", { type });
};
const rules = { maxBytes: 100, types: ["image/png", "image/jpeg"] as const };

describe("checkImageFile", () => {
	it("lets an allowed image within the size through", async () => {
		expect(await checkImageFile(file(PNG, 100), rules)).toBeNull();
	});

	it("refuses one byte over the size before reading it", async () => {
		expect(await checkImageFile(file(PNG, 101), rules)).toBe("tooBig");
	});

	it("goes by the bytes, not by the name or the type the browser claims", async () => {
		const html = Array.from("<html>", (c) => c.charCodeAt(0));
		expect(await checkImageFile(file(html), rules)).toBe("badType");
		expect(await checkImageFile(file(GIF, 64, "image/png"), rules)).toBe(
			"badType",
		);
	});
});
