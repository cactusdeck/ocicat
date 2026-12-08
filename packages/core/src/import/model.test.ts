import type { PulsoError } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import {
	assignProjectKeys,
	categoryFromName,
	formatCount,
	ImportWarnings,
	noTasks,
	notFromSource,
	parseDay,
	parseEstimate,
	parseInstant,
	TaskLimit,
	warningText,
	withAttachments,
} from "./model";

describe("categoryFromName", () => {
	it.each([
		["Done", "done"],
		["Hecho", "done"],
		["Closed", "done"],
		["cerrada", "done"],
		["Resolved", "done"],
		["In Progress", "started"],
		["En curso", "started"],
		["In Review", "started"],
		["Doing", "started"],
		["Haciendo", "started"],
		["Canceled", "canceled"],
		["Cancelled", "canceled"],
		["Cancelado", "canceled"],
		["Won't Do", "canceled"],
		["Duplicate", "canceled"],
		["To Do", "unstarted"],
		["Todo", "unstarted"],
		["Por hacer", "unstarted"],
	])("%s → %s", (name, category) => {
		expect(categoryFromName(name)).toBe(category);
	});

	it("puts Backlog with the not-started work (Pulso has no backlog category)", () => {
		expect(categoryFromName("Backlog")).toBe("unstarted");
	});

	it("says nothing about a name it does not know", () => {
		expect(categoryFromName("Revisión de marca")).toBeNull();
		expect(categoryFromName("")).toBeNull();
	});
});

describe("parseInstant", () => {
	it("reads Jira's day/month/year with AM/PM, in English or Spanish", () => {
		expect(parseInstant("01/Feb/24 10:30 AM")).toBe("2024-02-01T10:30:00.000Z");
		expect(parseInstant("01/Feb/24 12:05 AM")).toBe("2024-02-01T00:05:00.000Z");
		expect(parseInstant("20/Jan/24 4:45 PM")).toBe("2024-01-20T16:45:00.000Z");
		expect(parseInstant("20/Jan/2024 12:00 PM")).toBe(
			"2024-01-20T12:00:00.000Z",
		);
		expect(parseInstant("03/ene/24 9:15 AM")).toBe("2024-01-03T09:15:00.000Z");
		expect(parseInstant("15/ago/24")).toBe("2024-08-15T00:00:00.000Z");
	});

	it("reads Jira's day/month/year on a 24-hour clock, with or without seconds", () => {
		expect(parseInstant("15/Jan/24 14:00")).toBe("2024-01-15T14:00:00.000Z");
		expect(parseInstant("15/Jan/24 9:15")).toBe("2024-01-15T09:15:00.000Z");
		expect(parseInstant("01/Feb/24 09:05:30")).toBe("2024-02-01T09:05:30.000Z");
		expect(parseInstant("01/Feb/24 0:00")).toBe("2024-02-01T00:00:00.000Z");
		expect(parseDay("15/Jan/24 14:00")).toBe("2024-01-15");
		expect(parseInstant("15/Jan/24 24:00")).toBeNull();
		expect(parseInstant("15/Jan/24 13:00 PM")).toBeNull();
	});

	it("reads ISO 8601 with or without zone, applying the offset", () => {
		expect(parseInstant("2024-02-01T10:30:45.123Z")).toBe(
			"2024-02-01T10:30:45.123Z",
		);
		expect(parseInstant("2024-02-01 10:30")).toBe("2024-02-01T10:30:00.000Z");
		expect(parseInstant("2024-02-01T10:30:00+02:00")).toBe(
			"2024-02-01T08:30:00.000Z",
		);
		expect(parseInstant("2024-02-01")).toBe("2024-02-01T00:00:00.000Z");
	});

	it("reads JavaScript's Date#toString form", () => {
		expect(
			parseInstant(
				"Thu Feb 01 2024 10:30:00 GMT-0300 (hora estándar de Argentina)",
			),
		).toBe("2024-02-01T13:30:00.000Z");
	});

	it("gives null for empty or impossible dates", () => {
		expect(parseInstant("")).toBeNull();
		expect(parseInstant("mañana")).toBeNull();
		expect(parseInstant("30/Feb/24 10:00 AM")).toBeNull();
		expect(parseInstant("2024-13-01")).toBeNull();
	});
});

describe("parseDay", () => {
	it("keeps the calendar day as written, without moving it by the zone", () => {
		expect(parseDay("15/Mar/24 12:00 AM")).toBe("2024-03-15");
		expect(parseDay("2024-03-01")).toBe("2024-03-01");
		expect(parseDay("2024-02-15T23:00:00.000-05:00")).toBe("2024-02-15");
		expect(parseDay("")).toBeNull();
		expect(parseDay("2024-02-30")).toBeNull();
	});
});

describe("parseEstimate", () => {
	it("reads whole and decimal numbers, with a point or a comma", () => {
		expect(parseEstimate("5")).toBe(5);
		expect(parseEstimate("5.0")).toBe(5);
		expect(parseEstimate("2,5")).toBe(2.5);
		expect(parseEstimate("")).toBeNull();
		expect(parseEstimate("mucho")).toBeNull();
		expect(parseEstimate("-1")).toBeNull();
	});
});

describe("assignProjectKeys", () => {
	it("keeps a valid source key and makes every key unique and valid", () => {
		const keys = assignProjectKeys([
			{ name: "Acme Web", preferred: "abc" },
			{ name: "Otro", preferred: "ABC" },
			{ name: "Mobile app", preferred: "1-bad" },
			{ name: "東京", preferred: null },
			{ name: "Mobile apps", preferred: null },
		]);
		expect(keys[0]).toBe("ABC");
		expect(new Set(keys).size).toBe(keys.length);
		for (const key of keys) expect(key).toMatch(/^[A-Z][A-Z0-9]{1,9}$/);
		expect(keys[2]).toBe("MA");
		expect(keys[4]).toBe("MA2");
	});
});

describe("ImportWarnings", () => {
	it("adds up repeated warnings into one line with the count", () => {
		const w = new ImportWarnings();
		w.add("bad_date");
		w.add("bad_date", 2);
		w.add("missing_parent");
		expect(w.list()).toEqual([
			{
				code: "bad_date",
				count: 3,
				text: {
					es: "3 fechas no se pudieron leer y se dejaron vacías.",
					en: "3 dates could not be read and were left empty.",
				},
			},
			{
				code: "missing_parent",
				count: 1,
				text: {
					es: "1 tarea apunta a un padre que no está en el archivo; se importa sin padre.",
					en: "1 task points to a parent that is not in the file; it is imported without a parent.",
				},
			},
		]);
	});
});

describe("warningText", () => {
	it("words one, two and twenty thousand in each language", () => {
		expect(warningText("duplicate_task", 1)).toEqual({
			es: "1 tarea aparece más de una vez; se importa solo la primera.",
			en: "1 task appears more than once; only the first is imported.",
		});
		expect(warningText("duplicate_task", 2)).toEqual({
			es: "2 tareas aparecen más de una vez; se importa solo la primera.",
			en: "2 tasks appear more than once; only the first is imported.",
		});
		expect(warningText("duplicate_task", 20_000)).toEqual({
			es: "20.000 tareas aparecen más de una vez; se importa solo la primera.",
			en: "20,000 tasks appear more than once; only the first is imported.",
		});
	});

	it("has no Spanish word on its English side, for any code", () => {
		for (const code of [
			"duplicate_task",
			"bad_date",
			"missing_parent",
			"orphan_card",
			"extra_assignees",
			"attachments_as_links",
			"sprints_skipped",
			"no_comments",
			"comments_may_be_missing",
		] as const)
			for (const n of [1, 2])
				expect(warningText(code, n).en).not.toMatch(
					/tarea|se importa|archivo|fecha/,
				);
	});
});

describe("formatCount", () => {
	it("groups thousands with a point in Spanish and a comma in English", () => {
		expect(formatCount(7, "es")).toBe("7");
		expect(formatCount(20_000, "es")).toBe("20.000");
		expect(formatCount(20_000, "en")).toBe("20,000");
		expect(formatCount(1_234_567, "en")).toBe("1,234,567");
	});
});

describe("withAttachments", () => {
	it("heads the links in the import's language", () => {
		const files = [{ name: "a.png", url: "https://x.example/a.png" }];
		expect(withAttachments("Hi", files, "en")).toBe(
			"Hi\n\nAttachments:\n- [a.png](https://x.example/a.png)",
		);
		const spanish = withAttachments(null, files, "es")?.split("\n");
		expect(spanish?.[0]).toBe("Adjuntos:");
		expect(spanish?.[1]).toBe("- [a.png](https://x.example/a.png)");
	});
});

describe("errors", () => {
	it("names the source in the not-an-export error", () => {
		const e = notFromSource("jira");
		expect(e.code).toBe("validation");
		expect(e.text.es).toBe("Este archivo no parece una exportación de Jira");
		expect(e.details).toEqual({ field: "file" });
	});

	it("says each error in English too", () => {
		expect(notFromSource("trello").text.en).toBe(
			"This file does not look like a Trello export",
		);
		expect(noTasks().text).toEqual({
			es: "El archivo no tiene tareas que importar",
			en: "The file has no tasks to import",
		});
		const limit = new TaskLimit(20_000);
		for (let i = 0; i < 20_001; i++) limit.take();
		expect(rejectionOf(() => limit.check())?.text).toEqual({
			es: "El archivo tiene 20.001 tareas; el máximo es 20.000.",
			en: "The file has 20,001 tasks; the maximum is 20,000.",
		});
	});

	it("counts past the limit and names both numbers", () => {
		const limit = new TaskLimit(3);
		for (let i = 0; i < 3; i++) expect(limit.take()).toBe(true);
		expect(limit.take()).toBe(false);
		expect(limit.take()).toBe(false);
		const e = (() => {
			try {
				limit.check();
			} catch (err) {
				return err as {
					code: string;
					text: { es: string };
					details: unknown;
				};
			}
			return null;
		})();
		expect(e?.code).toBe("validation");
		expect(e?.text.es).toBe("El archivo tiene 5 tareas; el máximo es 3.");
		expect(e?.details).toEqual({ field: "file", count: 5, max: 3 });
	});

	it("does not throw under the limit", () => {
		const limit = new TaskLimit(3);
		limit.take();
		expect(() => limit.check()).not.toThrow();
	});
});

function rejectionOf(f: () => void): PulsoError | null {
	try {
		f();
	} catch (e) {
		return e as PulsoError;
	}
	return null;
}
