import { describe, expect, it } from "vitest";
import { PulsoError } from "./errors";
import {
	readableError,
	thrownMessage,
	thrownStack,
	UNREADABLE,
} from "./thrown";

/** Values whose every read throws: what a broken module may throw. */
const hostile = () => {
	const revoked = Proxy.revocable({}, {});
	revoked.revoke();
	const getter = new Error("x");
	Object.defineProperty(getter, "message", {
		get() {
			throw Object.create(null);
		},
	});
	Object.defineProperty(getter, "stack", {
		get() {
			throw Object.create(null);
		},
	});
	return {
		nullProto: Object.create(null) as unknown,
		revoked: revoked.proxy as unknown,
		getter: getter as unknown,
	};
};

describe("thrownMessage", () => {
	it("reads an Error, a string and anything else", () => {
		expect(thrownMessage(new Error("boom"))).toBe("boom");
		expect(thrownMessage("plain")).toBe("plain");
		expect(thrownMessage(42)).toBe("42");
	});

	it("never throws on a value that throws when read", () => {
		for (const value of Object.values(hostile()))
			expect(thrownMessage(value)).toBe(UNREADABLE);
	});
});

describe("thrownStack", () => {
	it("is the stack of an Error, and empty for what cannot be read", () => {
		expect(thrownStack(new Error("boom"))).toContain("boom");
		expect(thrownStack("plain")).toBe("");
		for (const value of Object.values(hostile()))
			expect(thrownStack(value)).toBe("");
	});
});

describe("readableError", () => {
	it("keeps a PulsoError's code, message and plain details", () => {
		const original = new PulsoError("validation", "The title is missing", {
			field: "title",
		});
		const out = readableError(original);
		expect(out).toBeInstanceOf(PulsoError);
		expect(out).toMatchObject({
			code: "validation",
			message: "The title is missing",
			details: { field: "title" },
		});
	});

	it("keeps both languages of a PulsoError", () => {
		const original = new PulsoError(
			"validation",
			{ es: "Falta el título", en: "The title is missing" },
			{ field: "title" },
		);
		const out = readableError(original) as PulsoError;
		expect(out).toBeInstanceOf(PulsoError);
		expect(out).not.toBe(original);
		expect(out.text).toEqual({
			es: "Falta el título",
			en: "The title is missing",
		});
		expect(out.message).toBe("The title is missing");
	});

	it("falls back to the message when the text is not a Text", () => {
		for (const text of [
			null,
			"plain",
			{ es: "solo" },
			{ es: 1, en: "one" },
			new Proxy(
				{},
				{
					get() {
						throw Object.create(null);
					},
				},
			),
		]) {
			const odd = new PulsoError("conflict", "Already there");
			Object.defineProperty(odd, "text", { value: text });
			const out = readableError(odd) as PulsoError;
			expect(out).toBeInstanceOf(PulsoError);
			expect(out.text).toEqual({
				es: "Already there",
				en: "Already there",
			});
		}
	});

	it("never throws on a PulsoError whose text getter throws", () => {
		const bad = new PulsoError("conflict", "Already there");
		Object.defineProperty(bad, "text", {
			get() {
				throw Object.create(null);
			},
		});
		const out = readableError(bad);
		expect(out).toBeInstanceOf(PulsoError);
		expect(out.message).toBe("Already there");
	});

	it("drops details that cannot be copied, never the code", () => {
		const original = new PulsoError("conflict", "Ya existe", {
			fn: () => 1,
		});
		const out = readableError(original);
		expect(out).toBeInstanceOf(PulsoError);
		expect(out).toMatchObject({ code: "conflict", message: "Ya existe" });
		expect((out as PulsoError).details).toBeUndefined();
	});

	it("turns a PulsoError with an unknown code into a plain Error", () => {
		const odd = new PulsoError("validation", "odd");
		Object.defineProperty(odd, "code", { value: "teapot" });
		const out = readableError(odd);
		expect(out).not.toBeInstanceOf(PulsoError);
		expect(out.message).toBe("odd");
	});

	it("keeps a ZodError's issues so it still answers 422", () => {
		const zod = Object.assign(new Error("bad"), {
			name: "ZodError",
			issues: [{ path: ["title"], message: "Required" }],
		});
		const out = readableError(zod) as Error & { issues: unknown[] };
		expect(out.name).toBe("ZodError");
		expect(out.issues).toEqual([{ path: ["title"], message: "Required" }]);
		expect(out.issues).not.toBe(zod.issues);
	});

	it("gives an Error whose message and stack read safely for anything else", () => {
		const out = readableError(new TypeError("nope"));
		expect(out.message).toBe("nope");
		expect(out.stack).toContain("TypeError: nope");
		for (const value of Object.values(hostile())) {
			const e = readableError(value);
			expect(e).toBeInstanceOf(Error);
			expect(e.message).toBe(UNREADABLE);
			expect(typeof e.stack).toBe("string");
		}
	});

	it("never throws, even on a PulsoError whose fields throw", () => {
		const bad = new PulsoError("validation", "x");
		Object.defineProperty(bad, "code", {
			get() {
				throw Object.create(null);
			},
		});
		const out = readableError(bad);
		expect(out).not.toBeInstanceOf(PulsoError);
	});
});
