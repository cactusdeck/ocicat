import { describe, expect, it } from "vitest";
import { readJsonObject } from "./jsonStream";

/** `text` cut into pieces of `size` characters, as a stream of decoded chunks. */
async function* pieces(text: string, size: number): AsyncIterable<string> {
	for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
}

/** Reads `text` in pieces of every size from 1 to `max` and expects the same result each time. */
async function readAllWays(text: string, max = 40) {
	const results = [];
	for (let size = 1; size <= max; size++) {
		const items: [string, unknown][] = [];
		const { values, arrays } = await readJsonObject(
			pieces(text, size),
			(key, item) => items.push([key, item]),
		);
		results.push({ values, arrays: [...arrays], items });
	}
	for (const r of results) expect(r).toEqual(results[0]);
	return results[0] ?? { values: {}, arrays: [], items: [] };
}

describe("readJsonObject", () => {
	it("hands over each item of the top-level arrays and keeps the other values", async () => {
		const doc = {
			id: "b1",
			name: 'Tablero "con" comillas, {llaves} y [corchetes]',
			closed: false,
			pos: -12.5e3,
			none: null,
			prefs: { color: "blue", nested: [1, { a: "]" }] },
			cards: [
				{ id: "c1", desc: "línea\nsegunda \\ barra é 😀", labels: [] },
				{ id: "c2", desc: "", idMembers: ["m1", "m2"] },
			],
			lists: [],
			numbers: [1, 2.5, true, null, "x"],
		};
		const text = JSON.stringify(doc, null, 2);
		const read = await readAllWays(text);
		expect(read.values).toEqual({
			id: "b1",
			name: doc.name,
			closed: false,
			pos: -12500,
			none: null,
			prefs: doc.prefs,
		});
		expect(read.arrays).toEqual(["cards", "lists", "numbers"]);
		expect(read.items).toEqual([
			["cards", doc.cards[0]],
			["cards", doc.cards[1]],
			["numbers", 1],
			["numbers", 2.5],
			["numbers", true],
			["numbers", null],
			["numbers", "x"],
		]);
	});

	it("reads a compact document and unicode escapes split between pieces", async () => {
		const text = '{"a":"\\u00e9\\"","b":[{"x":"\\\\"}],"c":1}';
		const read = await readAllWays(text, text.length);
		expect(read.values).toEqual({ a: 'é"', c: 1 });
		expect(read.items).toEqual([["b", { x: "\\" }]]);
	});

	it("refuses what is not one JSON object", async () => {
		const bad = [
			"",
			"   ",
			"[1, 2]",
			'"text"',
			"{",
			'{"a": 1',
			'{"a" 1}',
			'{"a": [1, 2}',
			'{"a": {"b": 1}',
			'{"a": 1} extra',
			'{"a": tru}',
			'{"a": [1,,2]}',
			"{a: 1}",
			"Summary,Issue key\nx,y",
		];
		for (const text of bad)
			await expect(
				readJsonObject(pieces(text, 3), () => {}),
				text,
			).rejects.toThrow(SyntaxError);
	});

	it("an empty object and an object of empty arrays", async () => {
		expect(await readAllWays("{}")).toEqual({
			values: {},
			arrays: [],
			items: [],
		});
		expect(await readAllWays('{ "a" : [ ] , "b":[]}')).toEqual({
			values: {},
			arrays: ["a", "b"],
			items: [],
		});
	});
});
