import * as node from "node:crypto";
import { describe, expect, test } from "vitest";
import { Buffer as DemoBuffer } from "./shims/node-buffer";
import * as demo from "./shims/node-crypto";
import { unavailable } from "./shims/node-empty";
import { promisify } from "./shims/node-util";

// What the worker gets instead of Node's modules answers as Node does.
describe("the browser's stand-ins for Node", () => {
	test("Buffer reads and writes base64url like Node", () => {
		const bytes = Uint8Array.from([251, 255, 191, 0, 1, 2, 62, 63]);
		const encoded = Buffer.from(bytes).toString("base64url");
		expect(DemoBuffer.from(bytes).toString("base64url")).toBe(encoded);
		expect([...DemoBuffer.from(encoded, "base64url")]).toEqual([...bytes]);
		expect(DemoBuffer.from("hello").toString("base64")).toBe("aGVsbG8=");
		expect(DemoBuffer.isEncoding("base64url")).toBe(true);
	});

	test("sha256 and its HMAC digest like Node's, in hex and base64url", () => {
		for (const encoding of ["hex", "base64url"] as const) {
			expect(
				demo.createHash("sha256").update("a").update("b").digest(encoding),
			).toBe(node.createHash("sha256").update("ab").digest(encoding));
			expect(
				demo.createHmac("sha256", "key").update("body").digest(encoding),
			).toBe(node.createHmac("sha256", "key").update("body").digest(encoding));
		}
		expect(() => demo.createHash("md5")).toThrow(/not available in the demo/);
	});

	test("random bytes, UUIDs and a constant-time comparison", () => {
		expect(demo.randomBytes(70_000)).toHaveLength(70_000);
		expect(demo.randomUUID()).toMatch(/^[0-9a-f-]{36}$/);
		expect(demo.timingSafeEqual(Uint8Array.of(1, 2), Uint8Array.of(1, 2))).toBe(
			true,
		);
		expect(demo.timingSafeEqual(Uint8Array.of(1, 2), Uint8Array.of(1, 3))).toBe(
			false,
		);
		expect(() =>
			demo.timingSafeEqual(Uint8Array.of(1), Uint8Array.of(1, 2)),
		).toThrow(RangeError);
	});

	test("promisify wraps a callback; anything else throws when called", async () => {
		const add = (
			a: number,
			b: number,
			done: (e: unknown, v?: number) => void,
		) => done(null, a + b);
		expect(await promisify<number>(add as never)(2, 3)).toBe(5);
		const stub = unavailable(
			"node:fs",
			"readFileSync",
		) as unknown as () => void;
		expect(stub).toThrow("node:fs.readFileSync is not available in the demo");
	});
});
