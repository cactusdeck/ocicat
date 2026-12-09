import { describe, expect, it } from "vitest";
import {
	bodyTimeout,
	DEFAULT_LOCALE,
	emptyBody,
	HTTP_STATUS,
	OcicatError,
	parseStoredText,
	preferredLocale,
	storedText,
	type Text,
	textIn,
	tooLarge,
	unauthenticated,
	withDetails,
} from "./errors";

describe("errors", () => {
	it("maps expired to 410", () => {
		expect(HTTP_STATUS.expired).toBe(410);
	});

	it("maps every code to its status", () => {
		expect(HTTP_STATUS).toEqual({
			unauthenticated: 401,
			forbidden: 403,
			not_found: 404,
			conflict: 409,
			validation: 422,
			rate_limited: 429,
			expired: 410,
			setup_token_required: 403,
			storage_full: 507,
			too_large: 413,
			timeout: 408,
		});
	});

	it("carries code, message and details", () => {
		const err = new OcicatError("validation", "bad", { field: "x" });
		expect(err).toBeInstanceOf(Error);
		expect(err.code).toBe("validation");
		expect(err.message).toBe("bad");
		expect(err.details).toEqual({ field: "x" });
	});
});

describe("upload body errors", () => {
	it("names the limit in MB or KB", () => {
		expect(tooLarge(25 * 1024 * 1024)).toMatchObject({
			code: "too_large",
			text: { es: "El archivo supera el máximo de 25 MB" },
			details: { field: "file", max: 25 * 1024 * 1024 },
		});
		expect(tooLarge(512 * 1024).text.es).toBe(
			"El archivo supera el máximo de 512 KB",
		);
	});

	it("words a slow and an empty body", () => {
		expect(bodyTimeout()).toMatchObject({
			code: "timeout",
			text: { es: "La subida tardó demasiado en llegar. Inténtalo de nuevo." },
		});
		expect(emptyBody()).toMatchObject({
			code: "validation",
			text: { es: "El archivo está vacío" },
			details: { field: "file" },
		});
	});
});

describe("bilingual errors", () => {
	it("keeps both languages, with the English one as message", () => {
		const err = new OcicatError("validation", { es: "Hola", en: "Hello" });
		expect(err.message).toBe("Hello");
		expect(err.text.es).toBe("Hola");
		expect(err.text.en).toBe("Hello");
	});

	it("serves a plain string unchanged in both languages", () => {
		const err = new OcicatError("validation", "x");
		expect(err.text).toEqual({ es: "x", en: "x" });
		expect(err.message).toBe("x");
	});

	it("words the shared errors in both languages", () => {
		expect(unauthenticated().text.en).toBe("Sign in to continue");
		expect(unauthenticated().text.es).toBe("Inicia sesión para continuar");
		expect(tooLarge(10 * 1024 * 1024).text.en).toBe(
			"The file is over the 10 MB limit",
		);
		expect(tooLarge(512 * 1024).text.en).toBe(
			"The file is over the 512 KB limit",
		);
		expect(bodyTimeout().text.en).toBe(
			"The upload took too long to arrive. Try again.",
		);
		expect(emptyBody().text.en).toBe("The file is empty");
	});

	it("picks a side with textIn; a plain string is both", () => {
		expect(textIn("x", "es")).toBe("x");
		expect(textIn("x", "en")).toBe("x");
		expect(textIn({ es: "Hola", en: "Hello" }, "es")).toBe("Hola");
		expect(textIn({ es: "Hola", en: "Hello" }, "en")).toBe("Hello");
	});

	it("defaults to English", () => {
		expect(DEFAULT_LOCALE).toBe("en");
	});

	it("takes the other side for a side that is no text (an untyped module)", () => {
		const onlyEs = new OcicatError("conflict", {
			es: "Ya existe",
		} as unknown as Text);
		expect(onlyEs.code).toBe("conflict");
		expect(onlyEs.message).toBe("Ya existe");
		expect(onlyEs.text).toEqual({ es: "Ya existe", en: "Ya existe" });
		const onlyEn = new OcicatError("conflict", {
			es: 1,
			en: "Already there",
		} as unknown as Text);
		expect(onlyEn.text).toEqual({ es: "Already there", en: "Already there" });
		const neither = new OcicatError("conflict", {} as unknown as Text);
		expect(neither.code).toBe("conflict");
		expect(neither.text).toEqual({ es: "conflict", en: "conflict" });
	});

	it("withDetails adds details and keeps the code and both languages", () => {
		const err = new OcicatError(
			"forbidden",
			{ es: "No se puede", en: "Not possible" },
			{ reason: "paused" },
		);
		const out = withDetails(err, { index: 2 });
		expect(out).toBeInstanceOf(OcicatError);
		expect(out).not.toBe(err);
		expect(out.code).toBe("forbidden");
		expect(out.text).toEqual({ es: "No se puede", en: "Not possible" });
		expect(out.details).toEqual({ reason: "paused", index: 2 });
	});
});

describe("preferredLocale", () => {
	it.each([
		[undefined, "en"],
		[null, "en"],
		["", "en"],
		["es", "es"],
		["en", "en"],
		["es-EC", "es"],
		["ES", "es"],
		["en-US,es;q=0.9", "en"],
		["es;q=0.9,en;q=0.9", "es"],
		["en;q=0.5,es;q=0.8", "es"],
		["fr-FR,es;q=0.1", "es"],
		["fr-FR,de", "en"],
		["*", "en"],
		["es;q=0", "en"],
		["es;q=0.000", "en"],
		["es;q=abc", "en"],
		["es;q=1.5", "en"],
		["es;q=", "en"],
		["es; q=0.8", "es"],
		["es;Q=1", "es"],
		["español", "en"],
	] as const)("reads %j as %s", (header, locale) => {
		expect(preferredLocale(header)).toBe(locale);
	});

	it("reads no more than the first 1 KB", () => {
		expect(preferredLocale("x".repeat(8 * 1024))).toBe("en");
		expect(preferredLocale(`${"x,".repeat(8 * 1024)}es`)).toBe("en");
		// An entry cut at the limit is not read either.
		expect(preferredLocale(`${"x".repeat(1022)},es`)).toBe("en");
		expect(preferredLocale(`${"x".repeat(1000)},es,${"y".repeat(100)}`)).toBe(
			"es",
		);
	});
});

describe("storedText", () => {
	it("reads a Text from stored JSON, a legacy plain string as both, and nothing else", () => {
		expect(storedText({ es: "a", en: "b" })).toEqual({ es: "a", en: "b" });
		expect(storedText("old")).toEqual({ es: "old", en: "old" });
		expect(storedText({ es: "a" })).toBeNull();
		expect(storedText(7)).toBeNull();
		expect(storedText(null)).toBeNull();
	});
});

describe("parseStoredText", () => {
	it("reads a stored Text, a legacy plain string, and nothing", () => {
		expect(parseStoredText('{"es":"a","en":"b"}')).toEqual({
			es: "a",
			en: "b",
		});
		expect(parseStoredText("old")).toEqual({ es: "old", en: "old" });
		expect(parseStoredText(null)).toBeNull();
	});

	it("takes JSON that is no Text as plain text", () => {
		expect(parseStoredText('{"es":1}')).toEqual({
			es: '{"es":1}',
			en: '{"es":1}',
		});
		expect(parseStoredText('"quoted"')).toEqual({
			es: '"quoted"',
			en: '"quoted"',
		});
	});
});
