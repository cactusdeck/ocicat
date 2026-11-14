import type { PersonDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import { activeMentionQuery, fromWire, toWire } from "./mentionInput";

const person = (id: string, name: string): PersonDTO => ({
	id,
	name,
	avatarUrl: null,
	kind: "person",
	disabled: false,
	role: "member",
	hasAccess: true,
});
const ana = person("u1", "Ana Pérez");

describe("toWire", () => {
	it("turns an inserted @Name into <@id>", () => {
		expect(toWire("hola @Ana Pérez", new Map([["@Ana Pérez", "u1"]]))).toBe(
			"hola <@u1>",
		);
	});

	it("keeps text whose mention was deleted and mentions it twice if inserted twice", () => {
		const map = new Map([["@Ana Pérez", "u1"]]);
		expect(toWire("sin nadie", map)).toBe("sin nadie");
		expect(toWire("@Ana Pérez y @Ana Pérez", map)).toBe("<@u1> y <@u1>");
	});

	it("prefers the longest name and does not cut a longer word", () => {
		const map = new Map([
			["@Ana", "u1"],
			["@Ana Pérez", "u2"],
		]);
		expect(toWire("@Ana Pérez y @Ana", map)).toBe("<@u2> y <@u1>");
		expect(toWire("@Anabel", map)).toBe("@Anabel");
	});

	it("does not read an @ inside a word (an e-mail) as a mention", () => {
		expect(toWire("a@Ana Pérez", new Map([["@Ana Pérez", "u1"]]))).toBe(
			"a@Ana Pérez",
		);
	});

	it("treats regex characters in names as text and leaves $ patterns alone", () => {
		expect(toWire("hola @A.(b) $&", new Map([["@A.(b)", "u9"]]))).toBe(
			"hola <@u9> $&",
		);
	});
});

describe("fromWire", () => {
	it("writes the names back and remembers the pairs", () => {
		const { text, mentions } = fromWire("<@u1> ok", [ana]);
		expect(text).toBe("@Ana Pérez ok");
		expect(mentions).toEqual(new Map([["@Ana Pérez", "u1"]]));
		expect(toWire(text, mentions)).toBe("<@u1> ok");
	});

	it("keeps the mention of someone unknown as it was", () => {
		const { text, mentions } = fromWire("hola <@zz> y <@u1>", [ana]);
		expect(text).toBe("hola <@zz> y @Ana Pérez");
		expect(toWire(text, mentions)).toBe("hola <@zz> y <@u1>");
	});
});

describe("activeMentionQuery", () => {
	it("finds the word being typed after an @", () => {
		expect(activeMentionQuery("hola @an", 8)).toEqual({
			start: 5,
			query: "an",
		});
		expect(activeMentionQuery("@", 1)).toEqual({ start: 0, query: "" });
		expect(activeMentionQuery("a @an y más", 5)).toEqual({
			start: 2,
			query: "an",
		});
	});

	it("is null once a space follows the mention, or the @ is inside a word", () => {
		expect(activeMentionQuery("hola @Ana Pérez ", 16)).toBeNull();
		expect(activeMentionQuery("hola @Ana ", 10)).toBeNull();
		expect(activeMentionQuery("correo a@b", 10)).toBeNull();
		expect(activeMentionQuery("sin arroba", 10)).toBeNull();
		expect(activeMentionQuery("@a\nb", 4)).toBeNull();
	});
});
