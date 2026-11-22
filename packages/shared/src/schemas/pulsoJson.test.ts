import { describe, expect, it } from "vitest";
import { resolveTheme } from "../theme";
import { DEFAULT_PRIORITY_APPEARANCE } from "./appearance";
import { API_VERSION, PULSO_JSON_FORMAT, PulsoJson } from "./pulsoJson";

const { colors, adjusted } = resolveTheme("#1a7f55");
const doc = {
	format: 1,
	name: "Pulso",
	url: "https://pulso.example.com",
	version: "1.0.0",
	api: { version: 1, base: "/api/v1" },
	auth: { password: true, google: false, github: true, methods: [] },
	mcp: {
		url: "https://pulso.example.com/mcp",
		requiresHttps: true,
		oauth: true,
	},
	theme: {
		version: 1,
		workspaceId: null,
		name: "Pulso",
		accent: "#1a7f55",
		colors,
		adjusted,
		logo: { light: null, dark: null },
		favicon: null,
		priorities: DEFAULT_PRIORITY_APPEARANCE,
		weekStartsOn: 1,
	},
};

describe("PulsoJson", () => {
	it("constants", () => {
		expect(API_VERSION).toBe(1);
		expect(PULSO_JSON_FORMAT).toBe(1);
	});
	it("accepts a full example and one with an extra key", () => {
		expect(PulsoJson.safeParse(doc).success).toBe(true);
		expect(
			PulsoJson.safeParse({
				...doc,
				future: { a: 1 },
				api: { ...doc.api, x: 1 },
			}).success,
		).toBe(true);
	});
	it("may name the extension, by id and version only", () => {
		const extension = { id: "sample", version: "1.0.0" };
		expect(
			PulsoJson.parse({ ...doc, extension: { ...extension, web: "/x" } })
				.extension,
		).toEqual(extension);
		expect(PulsoJson.parse(doc).extension).toBeUndefined();
	});
	it("reads an older installation's document, without methods", () => {
		const { methods: _, ...auth } = doc.auth;
		expect(PulsoJson.parse({ ...doc, auth }).auth.methods).toEqual([]);
	});
	it("rejects another format or a workspace theme", () => {
		expect(PulsoJson.safeParse({ ...doc, format: 2 }).success).toBe(false);
		expect(
			PulsoJson.safeParse({ ...doc, theme: { ...doc.theme, workspaceId: "w" } })
				.success,
		).toBe(false);
	});
});
