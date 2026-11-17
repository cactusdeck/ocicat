import { describe, expect, it } from "vitest";
import es from "../../i18n/es";
import { buildGroups } from "./groups";

const t = ((key: keyof typeof es, vars?: Record<string, string>) =>
	String(es[key]).replace(/\{(\w+)\}/g, (_m, k) => vars?.[k] ?? "")) as never;

const scope = {
	statuses: [],
	people: [],
	labels: [],
	projects: [],
	workspace: { slug: "acme" },
	epics: [
		{ id: "e1", ref: "PUL-1", title: "Primera", statusId: "s" },
		{ id: "e2", ref: "PUL-2", title: "Segunda", statusId: "s" },
	],
} as never;

describe("buildGroups: epic", () => {
	it("names each epic by ref and title, links to it and puts 'Sin épica' last", () => {
		const groups = buildGroups(
			"epic",
			[
				{ key: null, count: 4 },
				{ key: "e2", count: 2 },
				{ key: "e1", count: 1 },
			],
			scope,
			t,
			false,
		);
		expect(groups.map((g) => g.label)).toEqual([
			"PUL-1 Primera",
			"PUL-2 Segunda",
			"Sin épica",
		]);
		expect(groups[0]).toMatchObject({
			to: "/w/acme/t/PUL-1",
			linkLabel: "Abrir la épica PUL-1",
			within: { field: "epic", key: "e1" },
		});
		expect(groups[2]).toMatchObject({ id: "", within: { key: null } });
		expect(groups[2]?.to).toBeUndefined();
	});

	it("an epic outside the loaded ones shows the 'missing' text, not a project", () => {
		const [g] = buildGroups("epic", [{ key: "zz", count: 1 }], scope, t, false);
		expect(g?.label).toBe(es["filter.missing"]);
		expect(g?.to).toBeUndefined();
	});
});
