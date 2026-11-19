import { describe, expect, it } from "vitest";
import { chunked, collect } from "../testing/importFixtures";
import { CsvHeader, parseCsv } from "./csv";

const rows = (text: string, size?: number, delimiter?: "," | ";") =>
	collect(parseCsv(chunked(text, size), delimiter ? { delimiter } : {}));

describe("parseCsv", () => {
	it("splits plain records on commas and LF", async () => {
		expect(await rows("a,b,c\n1,2,3\n")).toEqual([
			["a", "b", "c"],
			["1", "2", "3"],
		]);
	});

	it("keeps quoted commas, doubled quotes and line breaks inside a cell", async () => {
		const text = 'name,note\n"Pérez, Ana","dijo ""hola""\nen dos líneas"\n';
		for (const size of [1, 3, 1000])
			expect(await rows(text, size)).toEqual([
				["name", "note"],
				["Pérez, Ana", 'dijo "hola"\nen dos líneas'],
			]);
	});

	it("reads an empty quoted cell and empty unquoted cells", async () => {
		expect(await rows('a,"",c\n,,\n')).toEqual([
			["a", "", "c"],
			["", "", ""],
		]);
	});

	it("drops a leading BOM and accepts CRLF, a lone CR and no final newline", async () => {
		for (const size of [1, 2, 1000])
			expect(await rows("﻿a,b\r\n1,2\r3,4", size)).toEqual([
				["a", "b"],
				["1", "2"],
				["3", "4"],
			]);
	});

	it("keeps CRLF inside a quoted cell as written", async () => {
		expect(await rows('a\r\n"x\r\ny"\r\n', 1)).toEqual([["a"], ["x\r\ny"]]);
	});

	it("skips blank lines", async () => {
		expect(await rows("a,b\n\n1,2\n\n")).toEqual([
			["a", "b"],
			["1", "2"],
		]);
	});

	it("detects ';' from the header when there are more semicolons than commas", async () => {
		const text = 'Título;Estado;Nota\n"Uno, dos";Hecho;"a;b"\n';
		for (const size of [1, 4, 1000])
			expect(await rows(text, size)).toEqual([
				["Título", "Estado", "Nota"],
				["Uno, dos", "Hecho", "a;b"],
			]);
	});

	it("ignores separators inside a quoted header cell when detecting", async () => {
		expect(await rows('"a;b;c",d\n1,2\n')).toEqual([
			["a;b;c", "d"],
			["1", "2"],
		]);
	});

	it("uses the delimiter it is given", async () => {
		expect(await rows("a;b,c\n", 1000, ",")).toEqual([["a;b", "c"]]);
		expect(await rows("a,b;c\n", 1000, ";")).toEqual([["a,b", "c"]]);
	});

	it("is lenient with a stray quote after a closed quoted cell", async () => {
		expect(await rows('"ab"c,d\n')).toEqual([["abc", "d"]]);
	});

	it("yields nothing for an empty input", async () => {
		expect(await rows("")).toEqual([]);
		expect(await rows("﻿")).toEqual([]);
	});
});

describe("CsvHeader", () => {
	const header = new CsvHeader([
		"Summary",
		"Labels",
		"labels",
		" Issue key ",
		"Comment",
		"Comment",
	]);

	it("matches names without case or surrounding spaces", () => {
		expect(header.has("summary")).toBe(true);
		expect(header.has("ISSUE KEY")).toBe(true);
		expect(header.has("Sprint")).toBe(false);
		expect(header.get(["T", "", "", "ABC-1"], "issue key")).toBe("ABC-1");
	});

	it("gives every non-empty value of a repeated column, in order", () => {
		const row = ["T", "ui", "", "ABC-1", "uno", "dos"];
		expect(header.all(row, "Labels")).toEqual(["ui"]);
		expect(header.all(row, "Comment")).toEqual(["uno", "dos"]);
		expect(header.get(row, "Comment")).toBe("uno");
	});

	it("treats a missing cell or column as empty", () => {
		expect(header.get(["T"], "Comment")).toBe("");
		expect(header.get(["T"], "Nope")).toBe("");
		expect(header.all(["T"], "Nope")).toEqual([]);
	});

	it("takes the first name that exists from a list of alternatives", () => {
		expect(header.get(["T", "", "", "K"], ["Key", "Issue key"])).toBe("K");
	});
});
