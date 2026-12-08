import type { TaskSummaryDTO } from "@cactusdeck/pulso-shared";
import { PulsoError } from "@cactusdeck/pulso-shared";
import { describe, expect, it } from "vitest";
import {
	approxTokens,
	clip,
	compactTask,
	errorText,
	MAX_RESPONSE_CHARS,
	MCP_FULL_TEXT_MAX,
	NO_NAMES,
	respond,
} from "./format";

describe("clip (R11)", () => {
	it("keeps a short text as it is", () => {
		expect(clip("hola", "es", { full: false, ask: "x" })).toBe("hola");
	});

	it("cuts at 2000 code points and tells how to read the rest, in the owner's language", () => {
		const text = "a".repeat(2500);
		const es = clip(text, "es", {
			full: false,
			ask: 'get_issue con detail "full"',
		});
		expect(es.startsWith("a".repeat(2000))).toBe(true);
		expect(es).not.toContain("a".repeat(2001));
		expect(es).toContain("2500");
		expect(es).toContain('get_issue con detail "full"');
		expect(es.toLowerCase()).toContain("recortado");
		const en = clip(text, "en", {
			full: false,
			ask: 'get_issue with detail "full"',
		});
		expect(en.toLowerCase()).toContain("truncated");
	});

	it("counts code points: an emoji is never split", () => {
		const text = "😀".repeat(2001);
		const out = clip(text, "en", { full: false, ask: "x" });
		expect(out.startsWith("😀".repeat(2000))).toBe(true);
		expect(out).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
	});

	it("detail full lifts the cut up to the field maximum", () => {
		const text = "b".repeat(5000);
		expect(clip(text, "en", { full: true, ask: "x" })).toBe(text);
		const huge = "c".repeat(MCP_FULL_TEXT_MAX + 50);
		const out = clip(huge, "en", { full: true, ask: "x" });
		expect(out.startsWith("c".repeat(MCP_FULL_TEXT_MAX))).toBe(true);
		expect(out).toContain(String(MCP_FULL_TEXT_MAX + 50));
	});
});

describe("errorText", () => {
	const valid = [
		{ id: "s1", name: "Por hacer", hint: "unstarted" },
		{ id: "s2", name: "Hecho", hint: "done" },
	];
	const err = new PulsoError("validation", "No encontramos el estado «Foo»", {
		field: "status",
		valid,
	});

	it("names the field and lists the valid values in Spanish", () => {
		const t = errorText(err, "es", "Pulso");
		expect(t).toContain("No encontramos el estado «Foo»");
		expect(t).toContain("Campo: status");
		expect(t).toContain("Valores válidos");
		expect(t).toContain("Por hacer (unstarted)");
		expect(t).toContain("Hecho (done)");
	});

	it("uses English labels for an English owner", () => {
		const t = errorText(err, "en", "Pulso");
		expect(t).toContain("Field: status");
		expect(t).toContain("Valid values");
		expect(t).not.toContain("Valores");
	});

	it("tells when to retry on rate limits and where a bulk item failed", () => {
		const slow = new PulsoError("rate_limited", "Demasiadas llamadas", {
			retryAfterSeconds: 42,
		});
		expect(errorText(slow, "es", "Pulso")).toContain("42");
		expect(errorText(slow, "en", "Pulso")).toContain("42");
		const item = new PulsoError("validation", "mal", {
			index: 2,
			task: "OPN-4",
		});
		expect(errorText(item, "en", "Pulso")).toContain("OPN-4");
	});

	it.each([
		["too_large", "Demasiado grande", "Too large"],
		["timeout", "Tiempo agotado", "Timed out"],
	] as const)("has a headline for %s in both languages", (code, es, en) => {
		const e = new PulsoError(code, "El archivo supera el máximo de 25 MB");
		expect(errorText(e, "es", "Pulso")).toMatch(new RegExp(`^${es}: `));
		expect(errorText(e, "en", "Pulso")).toMatch(new RegExp(`^${en}: `));
	});

	it("says a bilingual error's headline and body in the same language", () => {
		const both = new PulsoError("conflict", {
			es: "Ya existe",
			en: "Already there",
		});
		expect(errorText(both, "es", "Pulso")).toBe("Conflicto: Ya existe");
		expect(errorText(both, "en", "Pulso")).toBe("Conflict: Already there");
	});

	it("never leaks the message of an unexpected error", () => {
		const t = errorText(
			new Error("SQLITE_BUSY: secret path /data/x"),
			"en",
			"Pulso",
		);
		expect(t).not.toContain("SQLITE");
		expect(t.toLowerCase()).toContain("unexpected");
	});
});

describe("respond", () => {
	it("writes compact JSON and measures tokens as chars / 4", () => {
		const r = respond({ a: 1, list: ["x"] }, "en");
		expect(r.content[0]?.text).toBe('{"a":1,"list":["x"]}');
		expect(approxTokens("abcdefgh")).toBe(2);
	});

	it("keeps a response within the budget by shortening its list and saying so", () => {
		const items = Array.from({ length: 400 }, (_, i) => ({
			ref: `OPN-${i}`,
			title: "t".repeat(100),
		}));
		const r = respond({ total: 400, items, nextCursor: "abc" }, "en", {
			list: "items",
		});
		const text = r.content[0]?.text ?? "";
		expect(text.length).toBeLessThanOrEqual(MAX_RESPONSE_CHARS);
		const parsed = JSON.parse(text) as {
			items: unknown[];
			notice: string;
			nextCursor?: string;
		};
		// the cursor would skip the items that were cut: it is dropped
		expect(parsed.items.length).toBeLessThan(400);
		expect(parsed.notice).toContain("limit");
		expect(parsed.nextCursor).toBeUndefined();
	});
});

describe("M5: ids that have no name", () => {
	const task = {
		id: "t1",
		ref: "OPN-1",
		number: 1,
		projectId: "p",
		title: "T",
		statusId: "9f1c0d2e-aaaa",
		priority: "none",
		assigneeIds: ["u-123456"],
		primaryAssigneeId: null,
		labelIds: ["l-654321"],
		estimate: null,
		startDate: null,
		dueDate: null,
		parentId: null,
		subtasks: { total: 0, done: 0 },
		rank: "a",
		createdAt: 1,
		updatedAt: 1,
		completedAt: null,
	} as TaskSummaryDTO;

	it("shows a localized placeholder, never the raw id", () => {
		const es = JSON.stringify(compactTask(task, NO_NAMES("es"), false));
		expect(es).toContain("(desconocido)");
		expect(es).not.toMatch(/9f1c0d2e|u-123456|l-654321/);
		expect(JSON.stringify(compactTask(task, NO_NAMES("en"), false))).toContain(
			"(unknown)",
		);
	});
});
