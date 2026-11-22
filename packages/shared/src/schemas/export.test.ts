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
		expect(csvCell("Hola mundo")).toBe("Hola mundo");
		expect(csvCell("")).toBe("");
		expect(csvCell("2026-11-19")).toBe("2026-11-19");
	});

	it("quotes commas, quotes and line breaks (RFC 4180)", () => {
		expect(csvCell("a,b")).toBe('"a,b"');
		expect(csvCell('dice "hola"')).toBe('"dice ""hola"""');
		expect(csvCell("línea 1\nlínea 2")).toBe('"línea 1\nlínea 2"');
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
	it("is pulso-<name>-<day>.<ext>, safe for a header", () => {
		expect(exportFileName("acme", "2026-11-19", "json")).toBe(
			"pulso-acme-2026-11-19.json",
		);
		expect(exportFileName("PUL", "2026-11-19", "csv")).toBe(
			"pulso-PUL-2026-11-19.csv",
		);
		expect(exportFileName('a"b/c d', "2026-11-19", "csv")).toBe(
			"pulso-a-b-c-d-2026-11-19.csv",
		);
	});

	it("starts with the app's name when an extension renames it", () => {
		expect(exportFileName("acme", "2026-11-19", "json", "Pulso")).toBe(
			"pulso-acme-2026-11-19.json",
		);
		expect(exportFileName("PUL", "2026-11-19", "csv", "Tablero Ñ")).toBe(
			"tablero-PUL-2026-11-19.csv",
		);
		expect(exportFileName("PUL", "2026-11-19", "csv", "Пульс")).toBe(
			"PUL-2026-11-19.csv",
		);
	});
});
