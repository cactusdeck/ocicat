import { describe, expect, it } from "vitest";
import {
	CSV_COLUMNS,
	CSV_COLUMNS_EN,
	CSV_MILESTONE_COLUMN,
	csvCell,
	csvRow,
	exportFileName,
} from "./export";

describe("csvCell", () => {
	it("leaves a plain value alone", () => {
		expect(csvCell("Hello world")).toBe("Hello world");
		expect(csvCell("")).toBe("");
		expect(csvCell("2026-11-19")).toBe("2026-11-19");
	});

	it("quotes commas, quotes and line breaks (RFC 4180)", () => {
		expect(csvCell("a,b")).toBe('"a,b"');
		expect(csvCell('says "hello"')).toBe('"says ""hello"""');
		expect(csvCell("line 1\nline 2")).toBe('"line 1\nline 2"');
		expect(csvCell("a\r\nb")).toBe('"a\r\nb"');
	});

	it("defuses what a spreadsheet would run as a formula", () => {
		expect(csvCell("=1+1")).toBe("'=1+1");
		expect(csvCell("+x")).toBe("'+x");
		expect(csvCell("-x")).toBe("'-x");
		expect(csvCell("@x")).toBe("'@x");
		expect(csvCell("\tx")).toBe("'\tx");
		expect(csvCell("\rx")).toBe('"\'\rx"');
		expect(csvCell('=HYPERLINK("http://x","y")')).toBe(
			`"'=HYPERLINK(""http://x"",""y"")"`,
		);
		// Only at the start.
		expect(csvCell("a=b")).toBe("a=b");
	});

	it("a row joins cells with commas and ends in CRLF", () => {
		expect(csvRow(["a", "b,c", "=d"])).toBe('a,"b,c",\'=d\r\n');
	});
});

describe("CSV columns", () => {
	it("have the same number in both languages, with the milestone column", () => {
		expect(CSV_COLUMNS_EN).toHaveLength(CSV_COLUMNS.length);
		expect(CSV_COLUMNS[CSV_MILESTONE_COLUMN]).toBe("Hito");
		expect(CSV_COLUMNS_EN[CSV_MILESTONE_COLUMN]).toBe("Milestone");
	});
});

describe("exportFileName", () => {
	it("is ocicat-<name>-<day>.<ext>, safe for a header", () => {
		expect(exportFileName("acme", "2026-11-19", "json")).toBe(
			"ocicat-acme-2026-11-19.json",
		);
		expect(exportFileName("PUL", "2026-11-19", "csv")).toBe(
			"ocicat-PUL-2026-11-19.csv",
		);
		expect(exportFileName('a"b/c d', "2026-11-19", "csv")).toBe(
			"ocicat-a-b-c-d-2026-11-19.csv",
		);
	});

	it("starts with the app's name when an extension renames it", () => {
		expect(exportFileName("acme", "2026-11-19", "json", "Ocicat")).toBe(
			"ocicat-acme-2026-11-19.json",
		);
		expect(exportFileName("PUL", "2026-11-19", "csv", "Board Ñ")).toBe(
			"board-PUL-2026-11-19.csv",
		);
		expect(exportFileName("PUL", "2026-11-19", "csv", "Пульс")).toBe(
			"PUL-2026-11-19.csv",
		);
	});
});
