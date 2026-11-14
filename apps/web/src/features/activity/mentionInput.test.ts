import type { PersonDTO } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import {
	activeMentionQuery,
	fromWire,
	mentionLabels,
	toWire,
} from "./mentionInput";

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

describe("duplicate names", () => {
	const first = person("u1", "Ana Pérez");
	const second = person("u3", "Ana Pérez");
	const third = person("u2", "Ana Pérez");

	it("labels repeated names in order of id, the first keeping the plain one", () => {
		const labels = mentionLabels([second, first, third, person("u9", "Beto")]);
		expect(labels.get("u1")).toBe("@Ana Pérez");
		expect(labels.get("u2")).toBe("@Ana Pérez (2)");
		expect(labels.get("u3")).toBe("@Ana Pérez (3)");
		expect(labels.get("u9")).toBe("@Beto");
	});

	it("round-trips two people of one name to the same two ids", () => {
		const people = [first, second];
		const { text, mentions } = fromWire("<@u1> y <@u3> ok", people);
		expect(text).toBe("@Ana Pérez y @Ana Pérez (2) ok");
		expect(toWire(text, mentions)).toBe("<@u1> y <@u3> ok");
	});

	it("resolves the longest label first when one is a prefix of another", () => {
		const map = new Map([
			["@Ana Pérez", "u1"],
			["@Ana Pérez (2)", "u3"],
		]);
		expect(toWire("@Ana Pérez (2) @Ana Pérez", map)).toBe("<@u3> <@u1>");
	});
});

describe("edge mentions", () => {
	it("keeps the mention of someone outside the people list through toWire", () => {
		const { text, mentions } = fromWire("hola <@zz> ok", [ana]);
		expect(text).toBe("hola <@zz> ok");
		expect(toWire(text, mentions)).toBe("hola <@zz> ok");
	});

	it("keeps a mention glued to other characters (a space is added on that side)", () => {
		for (const body of ["<@u1>s", "a<@u1>", "a<@u1>s"]) {
			const { text, mentions } = fromWire(body, [ana]);
			expect(text).toContain("@Ana Pérez");
			expect(toWire(text, mentions).replace(/\s+/g, "")).toBe(body);
			expect(toWire(text, mentions)).toContain("<@u1>");
		}
	});
});

describe("labels are unique whatever the names", () => {
	const lists: [string, string[]][] = [
		[
			"a real name that looks generated",
			["Ana Pérez", "Ana Pérez (2)", "Ana Pérez"],
		],
		["several with generated-looking names", ["A", "A (2)", "A (2)", "A (3)"]],
		["all the same", ["Ana", "Ana", "Ana", "Ana"]],
		["no repeats", ["Ana", "Beto"]],
	];
	for (const [what, names] of lists) {
		it(`${what}: pairwise distinct and a stored body round-trips`, () => {
			const people = names.map((name, i) => person(`u${i + 1}`, name));
			const labels = mentionLabels(people);
			expect(new Set(labels.values()).size).toBe(people.length);
			const wire = people.map((p) => `<@${p.id}>`).join(" y ");
			const { text, mentions } = fromWire(wire, people);
			expect(toWire(text, mentions)).toBe(wire);
			// Any order of the list gives the same labels.
			expect(mentionLabels([...people].reverse())).toEqual(labels);
		});
	}

	it("keeps a plain real name for its owner and skips taken labels", () => {
		const labels = mentionLabels([
			person("u1", "Ana Pérez"),
			person("u2", "Ana Pérez (2)"),
			person("u3", "Ana Pérez"),
		]);
		expect(labels.get("u2")).toBe("@Ana Pérez (2)");
		expect(labels.get("u3")).toBe("@Ana Pérez (3)");
	});

	it("never moves an existing label when the list changes", () => {
		const before = mentionLabels([person("u2", "Ana"), person("u3", "Ana")]);
		const after = mentionLabels(
			[person("u1", "Ana"), person("u2", "Ana"), person("u3", "Ana")],
			before,
		);
		expect(after.get("u2")).toBe("@Ana");
		expect(after.get("u3")).toBe("@Ana (2)");
		expect(after.get("u1")).toBe("@Ana (3)");
	});
});
