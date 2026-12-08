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
const ana = person("u1", "Ana Perez");

describe("toWire", () => {
	it("turns an inserted @Name into <@id>", () => {
		expect(toWire("note @Ana Perez", new Map([["@Ana Perez", "u1"]]))).toBe(
			"note <@u1>",
		);
	});

	it("keeps text whose mention was deleted and mentions it twice if inserted twice", () => {
		const map = new Map([["@Ana Perez", "u1"]]);
		expect(toWire("with nobody", map)).toBe("with nobody");
		expect(toWire("@Ana Perez and @Ana Perez", map)).toBe("<@u1> and <@u1>");
	});

	it("prefers the longest name and does not cut a longer word", () => {
		const map = new Map([
			["@Ana", "u1"],
			["@Ana Perez", "u2"],
		]);
		expect(toWire("@Ana Perez and @Ana", map)).toBe("<@u2> and <@u1>");
		expect(toWire("@Anabel", map)).toBe("@Anabel");
	});

	it("does not read an @ inside a word (an e-mail) as a mention", () => {
		expect(toWire("a@Ana Perez", new Map([["@Ana Perez", "u1"]]))).toBe(
			"a@Ana Perez",
		);
	});

	it("treats regex characters in names as text and leaves $ patterns alone", () => {
		expect(toWire("note @A.(b) $&", new Map([["@A.(b)", "u9"]]))).toBe(
			"note <@u9> $&",
		);
	});
});

describe("fromWire", () => {
	it("writes the names back and remembers the pairs", () => {
		const { text, mentions } = fromWire("<@u1> ok", [ana]);
		expect(text).toBe("@Ana Perez ok");
		expect(mentions).toEqual(new Map([["@Ana Perez", "u1"]]));
		expect(toWire(text, mentions)).toBe("<@u1> ok");
	});

	it("keeps the mention of someone unknown as it was", () => {
		const { text, mentions } = fromWire("note <@zz> and <@u1>", [ana]);
		expect(text).toBe("note <@zz> and @Ana Perez");
		expect(toWire(text, mentions)).toBe("note <@zz> and <@u1>");
	});
});

describe("activeMentionQuery", () => {
	it("finds the word being typed after an @", () => {
		expect(activeMentionQuery("note @an", 8)).toEqual({
			start: 5,
			query: "an",
		});
		expect(activeMentionQuery("@", 1)).toEqual({ start: 0, query: "" });
		expect(activeMentionQuery("a @an and more", 5)).toEqual({
			start: 2,
			query: "an",
		});
	});

	it("is null once a space follows the mention, or the @ is inside a word", () => {
		expect(activeMentionQuery("note @Ana Perez ", 16)).toBeNull();
		expect(activeMentionQuery("note @Ana ", 10)).toBeNull();
		expect(activeMentionQuery("mail a@b", 10)).toBeNull();
		expect(activeMentionQuery("without at", 10)).toBeNull();
		expect(activeMentionQuery("@a\nb", 4)).toBeNull();
	});
});

describe("duplicate names", () => {
	const first = person("u1", "Ana Perez");
	const second = person("u3", "Ana Perez");
	const third = person("u2", "Ana Perez");

	it("labels repeated names in order of id, the first keeping the plain one", () => {
		const labels = mentionLabels([second, first, third, person("u9", "Beto")]);
		expect(labels.get("u1")).toBe("@Ana Perez");
		expect(labels.get("u2")).toBe("@Ana Perez (2)");
		expect(labels.get("u3")).toBe("@Ana Perez (3)");
		expect(labels.get("u9")).toBe("@Beto");
	});

	it("round-trips two people of one name to the same two ids", () => {
		const people = [first, second];
		const { text, mentions } = fromWire("<@u1> and <@u3> ok", people);
		expect(text).toBe("@Ana Perez and @Ana Perez (2) ok");
		expect(toWire(text, mentions)).toBe("<@u1> and <@u3> ok");
	});

	it("resolves the longest label first when one is a prefix of another", () => {
		const map = new Map([
			["@Ana Perez", "u1"],
			["@Ana Perez (2)", "u3"],
		]);
		expect(toWire("@Ana Perez (2) @Ana Perez", map)).toBe("<@u3> <@u1>");
	});
});

describe("edge mentions", () => {
	it("keeps the mention of someone outside the people list through toWire", () => {
		const { text, mentions } = fromWire("note <@zz> ok", [ana]);
		expect(text).toBe("note <@zz> ok");
		expect(toWire(text, mentions)).toBe("note <@zz> ok");
	});

	it("keeps a mention glued to other characters (a space is added on that side)", () => {
		for (const body of ["<@u1>s", "a<@u1>", "a<@u1>s"]) {
			const { text, mentions } = fromWire(body, [ana]);
			expect(text).toContain("@Ana Perez");
			expect(toWire(text, mentions).replace(/\s+/g, "")).toBe(body);
			expect(toWire(text, mentions)).toContain("<@u1>");
		}
	});
});

describe("labels are unique whatever the names", () => {
	const lists: [string, string[]][] = [
		[
			"a real name that looks generated",
			["Ana Perez", "Ana Perez (2)", "Ana Perez"],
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
			person("u1", "Ana Perez"),
			person("u2", "Ana Perez (2)"),
			person("u3", "Ana Perez"),
		]);
		expect(labels.get("u2")).toBe("@Ana Perez (2)");
		expect(labels.get("u3")).toBe("@Ana Perez (3)");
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
