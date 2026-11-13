import { describe, expect, it } from "vitest";
import { testConfig } from "../testing";
import { createSetupGate, setupTokenFor } from "./setupToken";

describe("setupTokenFor", () => {
	it("makes a long random token for a public URL on a fresh instance", () => {
		const a = setupTokenFor(
			testConfig({ publicUrl: "https://tablero.test" }),
			false,
		);
		const b = setupTokenFor(
			testConfig({ publicUrl: "https://tablero.test" }),
			false,
		);
		expect(a).toMatch(/^[A-Za-z0-9_-]{32,}$/);
		expect(b).not.toBe(a);
	});

	it("needs none once the instance is set up", () => {
		expect(
			setupTokenFor(testConfig({ publicUrl: "https://tablero.test" }), true),
		).toBeNull();
	});

	it("needs none for a localhost public URL", () => {
		for (const publicUrl of [
			"http://localhost:3000",
			"http://127.0.0.1:5199",
			"https://localhost",
		])
			expect(setupTokenFor(testConfig({ publicUrl }), false)).toBeNull();
	});

	it("does not treat a look-alike host as local", () => {
		expect(
			setupTokenFor(
				testConfig({ publicUrl: "https://localhost.evil.test" }),
				false,
			),
		).not.toBeNull();
	});
});

describe("createSetupGate", () => {
	it("is open without a token", () => {
		const gate = createSetupGate(null);
		expect(gate.required()).toBe(false);
	});

	it("accepts only the exact token", () => {
		const gate = createSetupGate("s3cret-token");
		expect(gate.required()).toBe(true);
		expect(gate.verify("s3cret-token")).toBe(true);
		for (const bad of [
			"",
			"s3cret-toke",
			"s3cret-token ",
			"S3CRET-TOKEN",
			undefined,
			null,
			42,
			["s3cret-token"],
		])
			expect(gate.verify(bad)).toBe(false);
	});

	it("is useless once closed", () => {
		const gate = createSetupGate("s3cret-token");
		gate.close();
		expect(gate.required()).toBe(false);
		expect(gate.verify("s3cret-token")).toBe(false);
	});
});
